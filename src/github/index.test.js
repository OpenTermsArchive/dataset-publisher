import { expect } from 'chai';
import nock from 'nock';

import { DATASET, TAG_NAME, writeArchive } from '../../test/fixtures.js';
import { captureLogs } from '../../test/logs.js';
import { CONFLICTING, PUBLISHED, UNPUBLISHED } from '../publicationStates.js';

import publish, { getPublicationState } from './index.js';

const API_URL = 'https://api.github.com';
const UPLOADS_URL = 'https://uploads.github.com';
const REPOSITORY_PATH = '/repos/OpenTermsArchive/sandbox-versions';
const RELEASE_ID = 1;
const RELEASE_URL = `https://github.com/OpenTermsArchive/sandbox-versions/releases/tag/${TAG_NAME}`;
const RELEASE = {
  id: RELEASE_ID,
  html_url: RELEASE_URL,
  upload_url: `${UPLOADS_URL}${REPOSITORY_PATH}/releases/${RELEASE_ID}/assets{?name,label}`,
  assets: [],
};
const UPLOADED_ASSET = { id: 10, name: DATASET.filename, state: 'uploaded', digest: `sha256:${DATASET.sha256}` };

function mockRelease(release) {
  const scope = nock(API_URL).get(`${REPOSITORY_PATH}/releases/tags/${TAG_NAME}`);

  return release ? scope.reply(200, release) : scope.reply(404, { message: 'Not Found' });
}

describe('GitHub dataset publisher', () => {
  afterEach(nock.cleanAll);

  describe('#getPublicationState', () => {
    context('when the release does not exist', () => {
      before(() => mockRelease(null));

      it('returns unpublished', async () => {
        expect(await getPublicationState(DATASET)).to.equal(UNPUBLISHED);
      });
    });

    context('when the release exists without the archive', () => {
      before(() => mockRelease(RELEASE));

      it('returns unpublished', async () => {
        expect(await getPublicationState(DATASET)).to.equal(UNPUBLISHED);
      });
    });

    context('when the upload of the archive was interrupted', () => {
      before(() => mockRelease({ ...RELEASE, assets: [{ ...UPLOADED_ASSET, state: 'starter', digest: null }] }));

      it('returns unpublished', async () => {
        expect(await getPublicationState(DATASET)).to.equal(UNPUBLISHED);
      });
    });

    context('when the release holds the archive', () => {
      before(() => mockRelease({ ...RELEASE, assets: [UPLOADED_ASSET] }));

      it('returns published', async () => {
        expect(await getPublicationState(DATASET)).to.equal(PUBLISHED);
      });
    });

    context('when the release holds another archive under the same name', () => {
      before(() => mockRelease({ ...RELEASE, assets: [{ ...UPLOADED_ASSET, digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000' }] }));

      it('returns conflicting', async () => {
        expect(await getPublicationState(DATASET)).to.equal(CONFLICTING);
      });
    });

    context('when the release holds an archive without digest', () => {
      before(() => mockRelease({ ...RELEASE, assets: [{ ...UPLOADED_ASSET, digest: null }] }));

      it('returns published', async () => {
        expect(await getPublicationState(DATASET)).to.equal(PUBLISHED);
      });
    });
  });

  describe('#publish', function () {
    this.timeout(10000); // Octokit spaces its write requests by one second to respect the secondary rate limits of GitHub

    let archive;
    let logs;
    let uploadScope;
    let result;

    beforeEach(async () => {
      logs = captureLogs();
      archive = await writeArchive();
      uploadScope = nock(UPLOADS_URL)
        .post(`${REPOSITORY_PATH}/releases/${RELEASE_ID}/assets`)
        .query({ name: DATASET.filename })
        .reply(201, UPLOADED_ASSET);
    });

    afterEach(() => archive.remove());
    afterEach(() => logs.stop());

    context('when the release does not exist', () => {
      let createScope;

      beforeEach(async () => {
        mockRelease(null);
        createScope = nock(API_URL)
          .post(`${REPOSITORY_PATH}/releases`, body => body.tag_name == TAG_NAME && body.name == 'sandbox — January 5, 2026' && body.body.includes('2 service providers'))
          .reply(201, RELEASE);
        result = await publish({ archivePath: archive.archivePath, dataset: DATASET });
      });

      it('creates the release', () => {
        expect(createScope.isDone()).to.be.true;
      });

      it('uploads the archive', () => {
        expect(uploadScope.isDone()).to.be.true;
      });

      it('returns the release URL', () => {
        expect(result).to.equal(RELEASE_URL);
      });

      it('prefixes every log line with the platform name', () => {
        expect(logs.lines).to.not.be.empty;
        expect(logs.lines.filter(line => !line.includes(' [GitHub] '))).to.be.empty;
      });
    });

    context('when the release exists without the archive', () => {
      beforeEach(async () => {
        mockRelease(RELEASE);
        result = await publish({ archivePath: archive.archivePath, dataset: DATASET });
      });

      it('uploads the archive to the existing release', () => {
        expect(uploadScope.isDone()).to.be.true;
      });

      it('returns the release URL', () => {
        expect(result).to.equal(RELEASE_URL);
      });
    });

    context('when the upload of the archive was interrupted', () => {
      let deleteScope;

      beforeEach(async () => {
        mockRelease({ ...RELEASE, assets: [{ ...UPLOADED_ASSET, state: 'starter', digest: null }] });
        deleteScope = nock(API_URL).delete(`${REPOSITORY_PATH}/releases/assets/${UPLOADED_ASSET.id}`).reply(204);
        await publish({ archivePath: archive.archivePath, dataset: DATASET });
      });

      it('deletes the incomplete archive', () => {
        expect(deleteScope.isDone()).to.be.true;
      });

      it('uploads the archive again', () => {
        expect(uploadScope.isDone()).to.be.true;
      });
    });

    context('when GitHub fails to receive the archive', () => {
      beforeEach(() => {
        nock.cleanAll();
        mockRelease(RELEASE);
        nock(UPLOADS_URL).post(`${REPOSITORY_PATH}/releases/${RELEASE_ID}/assets`).query({ name: DATASET.filename }).reply(502, { message: 'Bad Gateway' });
      });

      it('rejects with the response of GitHub', async () => { // Rather than retrying with the archive stream already read, which fails with an error that hides the response
        await expect(publish({ archivePath: archive.archivePath, dataset: DATASET })).to.be.rejectedWith('Bad Gateway');
      });
    });

    context('when another publication uploaded the archive in the meantime', () => {
      let deleteScope;

      beforeEach(async () => {
        mockRelease({ ...RELEASE, assets: [UPLOADED_ASSET] });
        deleteScope = nock(API_URL).delete(`${REPOSITORY_PATH}/releases/assets/${UPLOADED_ASSET.id}`).reply(204);
        result = await publish({ archivePath: archive.archivePath, dataset: DATASET });
      });

      it('keeps the archive', () => {
        expect(deleteScope.isDone()).to.be.false;
      });

      it('does not upload the archive again', () => {
        expect(uploadScope.isDone()).to.be.false;
      });

      it('returns the release URL', () => {
        expect(result).to.equal(RELEASE_URL);
      });
    });

    context('when another publication uploaded another archive under the same name in the meantime', () => {
      let deleteScope;

      beforeEach(() => {
        mockRelease({ ...RELEASE, assets: [{ ...UPLOADED_ASSET, digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000' }] });
        deleteScope = nock(API_URL).delete(`${REPOSITORY_PATH}/releases/assets/${UPLOADED_ASSET.id}`).reply(204);
      });

      it('rejects', async () => {
        await expect(publish({ archivePath: archive.archivePath, dataset: DATASET })).to.be.rejectedWith('another archive');
      });

      it('keeps the archive', async () => {
        await publish({ archivePath: archive.archivePath, dataset: DATASET }).catch(() => {});

        expect(deleteScope.isDone()).to.be.false;
      });
    });
  });
});
