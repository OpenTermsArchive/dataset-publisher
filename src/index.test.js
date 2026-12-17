import fs from 'fs/promises';

import { expect } from 'chai';
import sinon from 'sinon';

import { DATASET } from '../test/fixtures.js';

import logger from './logger.js';
import { CONFLICTING, PUBLISHED, UNPUBLISHED } from './publicationStates.js';

import Publisher from './index.js';

const NEXT_DATASET = { ...DATASET, filename: 'sandbox-2026-01-12.zip', sha256: '1111111111111111111111111111111111111111111111111111111111111111' };

function createPlatform(name, state) {
  return {
    name,
    getPublicationState: sinon.stub().resolves(state),
    publish: sinon.stub().resolves(`https://${name}.example.test/release`),
  };
}

describe('Publisher', () => {
  let collectionApi;
  let github;
  let datagouv;
  let publisher;
  let isPublished;

  beforeEach(() => {
    collectionApi = {
      getLatestDataset: sinon.stub().resolves(DATASET),
      downloadDataset: sinon.stub().callsFake((dataset, archivePath) => fs.writeFile(archivePath, 'archive content')),
    };
    github = createPlatform('GitHub', UNPUBLISHED);
    datagouv = createPlatform('data.gouv.fr', UNPUBLISHED);
    publisher = new Publisher({ collectionApi, platforms: [ github, datagouv ] });
    sinon.stub(logger, 'info');
    sinon.stub(logger, 'error');
    sinon.stub(logger, 'warn');
  });

  afterEach(() => sinon.restore());

  describe('#publish', () => {
    context('when no dataset is served yet', () => {
      beforeEach(async () => {
        collectionApi.getLatestDataset.resolves(null);
        isPublished = await publisher.publish();
      });

      it('has nothing left to publish', () => {
        expect(isPublished).to.be.true;
      });

      it('does not read the platforms', () => {
        expect(github.getPublicationState).to.not.have.been.called;
      });
    });

    context('when the dataset is published on every platform', () => {
      beforeEach(async () => {
        github.getPublicationState.resolves(PUBLISHED);
        datagouv.getPublicationState.resolves(PUBLISHED);
        isPublished = await publisher.publish();
      });

      it('resolves to true', () => {
        expect(isPublished).to.be.true;
      });

      it('does not download the dataset', () => {
        expect(collectionApi.downloadDataset).to.not.have.been.called;
      });

      it('does not publish anything', () => {
        expect(github.publish).to.not.have.been.called;
        expect(datagouv.publish).to.not.have.been.called;
      });
    });

    context('when the dataset is missing from some platforms', () => {
      let archivePath;

      beforeEach(async () => {
        github.getPublicationState.resolves(PUBLISHED);
        datagouv.publish.callsFake(async options => {
          ({ archivePath } = options);
          expect(await fs.readFile(archivePath, 'utf8')).to.equal('archive content');
        });
        isPublished = await publisher.publish();
      });

      it('resolves to true', () => {
        expect(isPublished).to.be.true;
      });

      it('downloads the dataset once', () => {
        expect(collectionApi.downloadDataset).to.have.been.calledOnceWith(DATASET);
      });

      it('publishes the downloaded archive to the platforms missing it only', () => {
        expect(github.publish).to.not.have.been.called;
        expect(datagouv.publish).to.have.been.calledOnceWith({ archivePath, dataset: DATASET });
      });

      it('removes the downloaded archive', async () => {
        await expect(fs.access(archivePath)).to.be.rejected;
      });

      context('and the next check finds the same dataset', () => {
        beforeEach(async () => {
          isPublished = await publisher.publish();
        });

        it('still resolves to true', () => {
          expect(isPublished).to.be.true;
        });

        it('does not read the platforms again', () => {
          expect(github.getPublicationState).to.have.been.calledOnce;
          expect(datagouv.getPublicationState).to.have.been.calledOnce;
        });
      });

      context('and the next check finds a new dataset', () => {
        beforeEach(async () => {
          collectionApi.getLatestDataset.resolves(NEXT_DATASET);
          github.getPublicationState.resolves(UNPUBLISHED);
          await publisher.publish();
        });

        it('publishes the new dataset', () => {
          expect(github.publish).to.have.been.calledOnceWith(sinon.match({ dataset: NEXT_DATASET }));
          expect(datagouv.publish.secondCall).to.have.been.calledWith(sinon.match({ dataset: NEXT_DATASET }));
        });
      });
    });

    context('when a platform fails to publish', () => {
      beforeEach(async () => {
        github.publish.rejects(new Error('Bad credentials'));
        isPublished = await publisher.publish();
      });

      it('resolves to false', () => {
        expect(isPublished).to.be.false;
      });

      it('still publishes to the other platforms', () => {
        expect(datagouv.publish).to.have.been.calledOnce;
      });

      it('reports an error', () => {
        expect(logger.error).to.have.been.calledOnceWith(sinon.match('Bad credentials'));
      });

      context('and fails again at the next check', () => {
        beforeEach(async () => {
          datagouv.getPublicationState.resolves(PUBLISHED);
          await publisher.publish();
        });

        it('retries the failed platform', () => {
          expect(github.publish).to.have.been.calledTwice;
        });

        it('does not report the same error twice', () => {
          expect(logger.error).to.have.been.calledOnce;
          expect(logger.warn).to.have.been.calledOnceWith(sinon.match('Bad credentials'));
        });
      });
    });

    context('when the state of a platform cannot be read', () => {
      beforeEach(async () => {
        github.getPublicationState.rejects(new Error('Service Unavailable'));
        await publisher.publish();
        isPublished = await publisher.publish();
      });

      it('resolves to false', () => {
        expect(isPublished).to.be.false;
      });

      it('still publishes to the other platforms', () => {
        expect(datagouv.publish).to.have.been.called;
      });

      it('reads the failed platform again at the next check', () => {
        expect(github.getPublicationState).to.have.been.calledTwice;
      });
    });

    context('when a platform holds another archive under the same name', () => {
      beforeEach(async () => {
        github.getPublicationState.resolves(CONFLICTING);
        datagouv.getPublicationState.resolves(PUBLISHED);
        await publisher.publish();
        isPublished = await publisher.publish();
      });

      it('resolves to false at every check', () => {
        expect(isPublished).to.be.false;
      });

      it('does not announce the dataset as published', () => {
        expect(logger.info).to.not.have.been.calledWith(sinon.match('already published'));
      });

      it('does not publish to that platform', () => {
        expect(github.publish).to.not.have.been.called;
      });

      it('reports an error once', () => {
        expect(logger.error).to.have.been.calledOnceWith(sinon.match('another archive under the same name'));
      });

      it('does not read the platforms again', () => {
        expect(github.getPublicationState).to.have.been.calledOnce;
      });
    });

    context('when the download fails', () => {
      beforeEach(async () => {
        collectionApi.downloadDataset.rejects(new Error('The downloaded archive does not match the metadata'));
        await publisher.publish();
        isPublished = await publisher.publish();
      });

      it('resolves to false', () => {
        expect(isPublished).to.be.false;
      });

      it('does not publish anything', () => {
        expect(github.publish).to.not.have.been.called;
        expect(datagouv.publish).to.not.have.been.called;
      });

      it('reports an error once', () => {
        expect(logger.error).to.have.been.calledOnceWith(sinon.match('does not match the metadata'));
        expect(logger.warn).to.have.been.calledOnceWith(sinon.match('does not match the metadata'));
      });

      it('downloads the dataset again at the next check', () => {
        expect(collectionApi.downloadDataset).to.have.been.calledTwice;
      });
    });

    context('when the Collection API does not answer', () => {
      beforeEach(async () => {
        collectionApi.getLatestDataset.rejects(new Error('connect ECONNREFUSED 127.0.0.1:3000'));
        await publisher.publish();
        isPublished = await publisher.publish();
      });

      it('resolves to false', () => {
        expect(isPublished).to.be.false;
      });

      it('does not read the platforms', () => {
        expect(github.getPublicationState).to.not.have.been.called;
      });

      it('reports an error once', () => {
        expect(logger.error).to.have.been.calledOnceWith(sinon.match('ECONNREFUSED'));
        expect(logger.warn).to.have.been.calledOnceWith(sinon.match('ECONNREFUSED'));
      });

      context('and fails again after having answered', () => {
        beforeEach(async () => {
          collectionApi.getLatestDataset.resolves(null);
          await publisher.publish();
          collectionApi.getLatestDataset.rejects(new Error('connect ECONNREFUSED 127.0.0.1:3000'));
          await publisher.publish();
        });

        it('reports the new outage as an error', () => {
          expect(logger.error).to.have.been.calledTwice;
        });
      });
    });
  });
});
