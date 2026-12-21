import { createHash } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { expect } from 'chai';
import nock from 'nock';

import CollectionApi from './index.js';

const BASE_URL = 'http://127.0.0.1:3000/collection-api/v1';
const ARCHIVE_CONTENT = 'archive content';
const METADATA = {
  filename: 'sandbox-2026-01-05.zip',
  title: 'sandbox',
  license: 'ODbL-1.0',
  releaseDate: '2026-01-05T08:30:12Z',
  firstVersionDate: '2021-01-01T11:27:00Z',
  lastVersionDate: '2022-01-06T11:32:47Z',
  servicesCount: 2,
  termsCount: 3,
  versionsCount: 4,
  size: Buffer.byteLength(ARCHIVE_CONTENT),
  sha256: createHash('sha256').update(ARCHIVE_CONTENT).digest('hex'),
  downloadURL: `${BASE_URL}/dataset/latest/download`,
};

describe('CollectionApi', () => {
  const collectionApi = new CollectionApi(`${BASE_URL}/`);

  afterEach(nock.cleanAll);

  describe('#getEngineVersion', () => {
    context('when the Collection API answers', () => {
      before(() => {
        nock(BASE_URL).get('/metadata').reply(200, { id: 'sandbox', engineVersion: '17.0.2' });
      });

      it('returns the version of the engine', async () => {
        expect(await collectionApi.getEngineVersion()).to.equal('17.0.2');
      });
    });

    context('when no Collection API answers at this URL', () => {
      before(() => {
        nock(BASE_URL).get('/metadata').reply(404);
      });

      it('rejects with the URL to check', async () => {
        await expect(collectionApi.getEngineVersion()).to.be.rejectedWith(`status 404 to GET ${BASE_URL}/metadata`);
      });
    });
  });

  describe('#getLatestDataset', () => {
    context('when a dataset is served', () => {
      let dataset;

      before(async () => {
        nock(BASE_URL).get('/dataset/latest').reply(200, METADATA);
        dataset = await collectionApi.getLatestDataset();
      });

      it('returns its metadata', () => {
        expect(dataset).to.include({ filename: METADATA.filename, title: METADATA.title, sha256: METADATA.sha256, size: METADATA.size, downloadURL: METADATA.downloadURL });
      });

      it('returns its dates as dates', () => {
        expect(dataset.releaseDate).to.deep.equal(new Date(METADATA.releaseDate));
        expect(dataset.firstVersionDate).to.deep.equal(new Date(METADATA.firstVersionDate));
        expect(dataset.lastVersionDate).to.deep.equal(new Date(METADATA.lastVersionDate));
      });
    });

    context('when no dataset has been generated yet', () => {
      before(() => {
        nock(BASE_URL).get('/dataset/latest').reply(404, { error: 'No dataset has been generated yet' });
      });

      it('returns null', async () => {
        expect(await collectionApi.getLatestDataset()).to.be.null;
      });
    });

    context('when the Collection API fails', () => {
      before(() => {
        nock(BASE_URL).get('/dataset/latest').reply(500, { error: 'Internal Server Error' });
      });

      it('rejects with the response status', async () => {
        await expect(collectionApi.getLatestDataset()).to.be.rejectedWith('status 500');
      });
    });
  });

  describe('#downloadDataset', () => {
    let directory;
    let destinationPath;

    beforeEach(async () => {
      directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dataset-publisher-test-'));
      destinationPath = path.join(directory, METADATA.filename);
    });

    afterEach(() => fs.rm(directory, { recursive: true, force: true }));

    context('when the archive matches its metadata', () => {
      beforeEach(async () => {
        nock(BASE_URL).get('/dataset/latest/download').reply(200, ARCHIVE_CONTENT);
        await collectionApi.downloadDataset(METADATA, destinationPath);
      });

      it('writes the archive to the given path', async () => {
        expect(await fs.readFile(destinationPath, 'utf8')).to.equal(ARCHIVE_CONTENT);
      });
    });

    context('when the archive does not match its checksum', () => {
      beforeEach(() => {
        nock(BASE_URL).get('/dataset/latest/download').reply(200, 'other content'); // Same size, other content
      });

      it('rejects', async () => {
        await expect(collectionApi.downloadDataset(METADATA, destinationPath)).to.be.rejectedWith('does not match the metadata');
      });
    });

    context('when the archive does not match its size', () => {
      beforeEach(() => {
        nock(BASE_URL).get('/dataset/latest/download').reply(200, `${ARCHIVE_CONTENT} and more`);
      });

      it('rejects', async () => {
        await expect(collectionApi.downloadDataset(METADATA, destinationPath)).to.be.rejectedWith('does not match the metadata');
      });
    });

    context('when the Collection API fails', () => {
      beforeEach(() => {
        nock(BASE_URL).get('/dataset/latest/download').reply(404, { error: 'No dataset has been generated yet' });
      });

      it('rejects with the response status', async () => {
        await expect(collectionApi.downloadDataset(METADATA, destinationPath)).to.be.rejectedWith('status 404');
      });
    });
  });
});
