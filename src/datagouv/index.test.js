import { expect } from 'chai';
import nock from 'nock';

import { DATASET, writeArchive } from '../../test/fixtures.js';
import { captureLogs } from '../../test/logs.js';
import { PUBLISHED, UNPUBLISHED } from '../publicationStates.js';

import publish, { getPublicationState } from './index.js';

const API_URL = 'https://demo.data.gouv.fr';
const API_PATH = '/api/1';
const ORGANIZATION_SLUG = 'open-terms-archive';
const ORGANIZATION_ID = 'organization-id';
const DATASET_ID = 'dataset-id';
const RESOURCE_ID = 'resource-id';
const DATASET_PAGE = 'https://demo.data.gouv.fr/datasets/sandbox/';
const AUTHENTICATED = { reqheaders: { 'x-api-key': process.env.OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY } };
const PUBLISHED_RESOURCE = { id: RESOURCE_ID, title: DATASET.filename, filesize: DATASET.size };
const DATAGOUV_DATASET = { id: DATASET_ID, title: DATASET.title, page: DATASET_PAGE, resources: [] };

function mockOrganizationDatasets(datasets) {
  nock(API_URL, AUTHENTICATED).get(`${API_PATH}/organizations/${ORGANIZATION_SLUG}/`).reply(200, { id: ORGANIZATION_ID, name: 'Open Terms Archive' });
  nock(API_URL, AUTHENTICATED).get(`${API_PATH}/organizations/${ORGANIZATION_ID}/datasets/`).query({ page_size: '100' }).reply(200, { data: datasets });
}

describe('data.gouv.fr dataset publisher', () => {
  afterEach(nock.cleanAll);

  describe('#getPublicationState', () => {
    context('when the dataset does not exist on data.gouv.fr', () => {
      beforeEach(() => mockOrganizationDatasets([]));

      it('returns unpublished', async () => {
        expect(await getPublicationState(DATASET)).to.equal(UNPUBLISHED);
      });
    });

    context('when the resource holds another archive', () => {
      beforeEach(() => mockOrganizationDatasets([{ ...DATAGOUV_DATASET, resources: [{ ...PUBLISHED_RESOURCE, title: 'sandbox-2025-12-29.zip' }] }]));

      it('returns unpublished', async () => {
        expect(await getPublicationState(DATASET)).to.equal(UNPUBLISHED);
      });
    });

    context('when the resource holds an archive of the same name and another size', () => {
      beforeEach(() => mockOrganizationDatasets([{ ...DATAGOUV_DATASET, resources: [{ ...PUBLISHED_RESOURCE, filesize: DATASET.size + 1 }] }]));

      it('returns unpublished', async () => {
        expect(await getPublicationState(DATASET)).to.equal(UNPUBLISHED);
      });
    });

    context('when the resource holds the archive', () => {
      beforeEach(() => mockOrganizationDatasets([{ ...DATAGOUV_DATASET, resources: [PUBLISHED_RESOURCE] }]));

      it('returns published', async () => {
        expect(await getPublicationState(DATASET)).to.equal(PUBLISHED);
      });
    });
  });

  describe('#publish', () => {
    let archive;
    let logs;
    let metadataScope;
    let resourceMetadataScope;
    let result;

    beforeEach(async () => {
      logs = captureLogs();
      archive = await writeArchive();

      metadataScope = nock(API_URL, AUTHENTICATED)
        .put(`${API_PATH}/datasets/${DATASET_ID}/`, body => body.title == DATASET.title
          && body.license == 'odc-odbl'
          && body.frequency == 'weekly'
          && body.description.includes('2 service providers')
          && body.temporal_coverage.start == DATASET.firstVersionDate.toISOString()
          && body.temporal_coverage.end == DATASET.lastVersionDate.toISOString())
        .reply(200, {});

      resourceMetadataScope = nock(API_URL, AUTHENTICATED)
        .put(`${API_PATH}/datasets/${DATASET_ID}/resources/${RESOURCE_ID}/`, body => body.title == DATASET.filename)
        .reply(200, {});
    });

    afterEach(() => archive.remove());
    afterEach(() => logs.stop());

    context('when the dataset does not exist on data.gouv.fr', () => {
      let creationScope;
      let uploadScope;

      beforeEach(async () => {
        mockOrganizationDatasets([]);
        creationScope = nock(API_URL, AUTHENTICATED).post(`${API_PATH}/datasets/`, body => body.title == DATASET.title && body.organization == ORGANIZATION_ID).reply(201, DATAGOUV_DATASET);
        uploadScope = nock(API_URL, AUTHENTICATED).post(`${API_PATH}/datasets/${DATASET_ID}/upload/`).reply(201, { id: RESOURCE_ID });
        result = await publish({ archivePath: archive.archivePath, dataset: DATASET });
      });

      it('creates the dataset', () => {
        expect(creationScope.isDone()).to.be.true;
      });

      it('updates the dataset metadata', () => {
        expect(metadataScope.isDone()).to.be.true;
      });

      it('uploads the archive as a new resource', () => {
        expect(uploadScope.isDone()).to.be.true;
      });

      it('names the resource after the archive', () => {
        expect(resourceMetadataScope.isDone()).to.be.true;
      });

      it('returns the dataset page', () => {
        expect(result).to.equal(DATASET_PAGE);
      });

      it('prefixes every log line with the platform name', () => {
        expect(logs.lines).to.not.be.empty;
        expect(logs.lines.filter(line => !line.includes(' [data.gouv.fr] '))).to.be.empty;
      });
    });

    context('when the dataset already holds a previous archive', () => {
      let replacementScope;

      beforeEach(async () => {
        mockOrganizationDatasets([{ ...DATAGOUV_DATASET, resources: [{ ...PUBLISHED_RESOURCE, title: 'sandbox-2025-12-29.zip' }] }]);
        replacementScope = nock(API_URL, AUTHENTICATED).post(`${API_PATH}/datasets/${DATASET_ID}/resources/${RESOURCE_ID}/upload/`).reply(200, { id: RESOURCE_ID });
        await publish({ archivePath: archive.archivePath, dataset: DATASET });
      });

      it('replaces the file of the existing resource', () => {
        expect(replacementScope.isDone()).to.be.true;
      });

      it('names the resource after the new archive', () => {
        expect(resourceMetadataScope.isDone()).to.be.true;
      });
    });

    context('when the dataset license has no data.gouv.fr identifier', () => {
      it('rejects', async () => {
        await expect(publish({ archivePath: archive.archivePath, dataset: { ...DATASET, license: 'CC-BY-4.0' } })).to.be.rejectedWith('CC-BY-4.0');
      });
    });
  });
});
