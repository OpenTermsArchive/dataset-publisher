import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { promisify } from 'util';

import { expect } from 'chai';
import sinon from 'sinon';

import CollectionApi from './collection-api/index.js';
import logger from './logger.js';
import publish, { createPlatforms, STARTUP_ATTEMPTS, STARTUP_RETRY_DELAY } from './publish.js';

import Publisher from './index.js';

const execFileAsync = promisify(execFile);
const COMMAND_PATH = fileURLToPath(new URL('../bin/ota-dataset-publisher-publish.js', import.meta.url));

describe('Publish command', () => {
  afterEach(() => sinon.restore());

  describe('#createPlatforms', () => {
    context('when no token is defined', () => {
      it('throws at startup', () => {
        expect(() => createPlatforms({})).to.throw('No publishing platform configured');
      });
    });

    context('when both GitHub and GitLab tokens are defined', () => {
      it('publishes to GitHub only', () => {
        expect(createPlatforms({ OTA_DATASET_PUBLISHER_GITHUB_TOKEN: 'token', OTA_DATASET_PUBLISHER_GITLAB_TOKEN: 'token' }).map(({ name }) => name)).to.deep.equal(['GitHub']);
      });
    });

    context('when the GitLab token is defined alone', () => {
      it('publishes to GitLab', () => {
        expect(createPlatforms({ OTA_DATASET_PUBLISHER_GITLAB_TOKEN: 'token' }).map(({ name }) => name)).to.deep.equal(['GitLab']);
      });
    });

    context('when the data.gouv.fr API key is defined', () => {
      it('publishes to data.gouv.fr in addition', () => {
        expect(createPlatforms({ OTA_DATASET_PUBLISHER_GITHUB_TOKEN: 'token', OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY: 'key' }).map(({ name }) => name)).to.deep.equal([ 'GitHub', 'data.gouv.fr' ]);
      });

      context('and its configuration is incomplete', () => {
        it('refuses to start', async function () {
          this.timeout(10000);

          const { OTA_DATASET_PUBLISHER_GITHUB_TOKEN, OTA_DATASET_PUBLISHER_GITLAB_TOKEN, ...environment } = process.env; // eslint-disable-line no-unused-vars

          const startup = execFileAsync(process.execPath, [COMMAND_PATH], { // The configuration is frozen once read, so an incomplete one is given to a separate process
            env: { ...environment, NODE_ENV: 'test', NODE_CONFIG: JSON.stringify({ '@opentermsarchive/dataset-publisher': { datagouv: { frequency: null } } }) },
          });

          await expect(startup).to.be.rejected.and.eventually.include({ code: 1 }).and.have.property('stderr').that.includes('"frequency" is required');
        });
      });
    });

    context('when the configuration of a platform is incomplete', () => {
      const UNREACHABLE_COLLECTION_API = { url: 'http://127.0.0.1:9' }; // Keeps a startup that would wrongly go on from publishing anything

      function start(environment, configuration) { // The configuration is frozen once read, so an incomplete one is given to a separate process
        const { OTA_DATASET_PUBLISHER_GITHUB_TOKEN, OTA_DATASET_PUBLISHER_GITLAB_TOKEN, OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY, ...inherited } = process.env; // eslint-disable-line no-unused-vars

        return execFileAsync(process.execPath, [COMMAND_PATH], { env: { ...inherited, ...environment, NODE_ENV: 'test', NODE_CONFIG: JSON.stringify({ '@opentermsarchive/dataset-publisher': { collectionApi: UNREACHABLE_COLLECTION_API, ...configuration } }) } });
      }

      it('refuses to start for GitHub without the versions repository URL', async function () {
        this.timeout(10000);

        await expect(start({ OTA_DATASET_PUBLISHER_GITHUB_TOKEN: 'token' }, { versionsRepositoryURL: null })).to.be.rejected.and.eventually.have.property('stderr').that.includes('"versionsRepositoryURL" is required');
      });

      it('refuses to start for GitHub with a versions repository URL that names no repository', async function () {
        this.timeout(10000);

        await expect(start({ OTA_DATASET_PUBLISHER_GITHUB_TOKEN: 'token' }, { versionsRepositoryURL: 'https://github.com/OpenTermsArchive' })).to.be.rejected.and.eventually.have.property('stderr').that.includes('"versionsRepositoryURL" must be the URL of a repository');
      });

      it('refuses to start for data.gouv.fr without the versions repository URL, which its description links to', async function () {
        this.timeout(10000);

        await expect(start({ OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY: 'key' }, { versionsRepositoryURL: null })).to.be.rejected.and.eventually.have.property('stderr').that.includes('"versionsRepositoryURL" is required');
      });

      it('refuses to start for GitLab without the API URL', async function () {
        this.timeout(10000);

        await expect(start({ OTA_DATASET_PUBLISHER_GITLAB_TOKEN: 'token' }, { gitlab: { apiBaseURL: null } })).to.be.rejected.and.eventually.have.property('stderr').that.includes('"gitlab.apiBaseURL" is required');
      });
    });
  });

  describe('#publish', () => {
    let clock;
    let job;

    beforeEach(() => {
      clock = sinon.useFakeTimers({ toFake: ['setTimeout'] }); // Skips the delays between attempts and keeps the scheduled checks from running
      sinon.stub(logger, 'warn');
      sinon.stub(Publisher.prototype, 'publish').resolves(true);
    });

    afterEach(() => {
      job?.stop();
      job = null;
      clock.restore();
    });

    context('when scheduled and the Collection API does not answer yet', () => {
      beforeEach(async () => {
        sinon.stub(CollectionApi.prototype, 'getEngineVersion').onFirstCall().rejects(new Error('connect ECONNREFUSED 127.0.0.1:3000'));
        CollectionApi.prototype.getEngineVersion.resolves('17.0.2');

        const started = publish({ schedule: true });

        await clock.tickAsync(STARTUP_RETRY_DELAY);
        job = await started;
      });

      it('waits for it', () => {
        expect(CollectionApi.prototype.getEngineVersion).to.have.been.calledTwice;
      });

      it('publishes right away', () => {
        expect(Publisher.prototype.publish).to.have.been.calledOnce;
      });

      it('schedules the next checks', () => {
        expect(job.nextRun()).to.be.an.instanceof(Date);
      });
    });

    context('when scheduled and the Collection API never answers', () => {
      it('gives up after a few attempts', async () => {
        sinon.stub(CollectionApi.prototype, 'getEngineVersion').rejects(new Error('connect ECONNREFUSED 127.0.0.1:3000'));

        const started = publish({ schedule: true });
        const outcome = expect(started).to.be.rejectedWith('ECONNREFUSED');

        await clock.tickAsync(STARTUP_ATTEMPTS * STARTUP_RETRY_DELAY);
        await outcome;

        expect(CollectionApi.prototype.getEngineVersion).to.have.callCount(STARTUP_ATTEMPTS);
      });
    });

    context('when the engine is too old to serve datasets', () => {
      beforeEach(() => {
        sinon.stub(CollectionApi.prototype, 'getEngineVersion').resolves('15.4.1');
      });

      it('refuses to start', async () => {
        await expect(publish()).to.be.rejectedWith('engine 15.4.1 does not serve datasets');
      });

      it('does not publish anything', async () => {
        await publish().catch(() => {});

        expect(Publisher.prototype.publish).to.not.have.been.called;
      });
    });

    context('when not scheduled', () => {
      beforeEach(async () => {
        sinon.stub(CollectionApi.prototype, 'getEngineVersion').resolves('16.0.0');
        job = await publish();
      });

      it('publishes once', () => {
        expect(Publisher.prototype.publish).to.have.been.calledOnce;
      });

      it('does not schedule anything', () => {
        expect(job).to.be.undefined;
      });
    });

    context('when not scheduled and the dataset cannot be published to every platform', () => {
      beforeEach(() => {
        sinon.stub(CollectionApi.prototype, 'getEngineVersion').resolves('16.0.0');
        Publisher.prototype.publish.resolves(false);
      });

      it('rejects, so that the command exits with an error', async () => {
        await expect(publish()).to.be.rejectedWith('could not be published to every platform');
      });
    });
  });
});
