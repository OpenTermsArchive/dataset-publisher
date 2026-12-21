import { expect } from 'chai';
import sinon from 'sinon';

import { runCommand, startCollectionApi, startSmtpServer } from '../test/command.js';

import CollectionApi from './collection-api/index.js';
import logger from './logger.js';
import publish, { createPlatforms, STARTUP_ATTEMPTS, STARTUP_RETRY_DELAY } from './publish.js';

import Publisher from './index.js';

const UNREACHABLE_COLLECTION_API = { url: 'http://127.0.0.1:9' }; // Keeps a startup that would wrongly go on from publishing anything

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

          const { code, stdout } = await runCommand({ environment: { OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY: 'key' }, configuration: { collectionApi: UNREACHABLE_COLLECTION_API, datagouv: { frequency: null } } });

          expect(code).to.equal(1);
          expect(stdout).to.include('"frequency" is required');
        });
      });
    });

    context('when the configuration of a platform is incomplete', () => {
      async function start(environment, configuration) {
        const { stdout } = await runCommand({ environment, configuration: { collectionApi: UNREACHABLE_COLLECTION_API, ...configuration } });

        return stdout;
      }

      it('refuses to start for GitHub without the versions repository URL', async function () {
        this.timeout(10000);

        expect(await start({ OTA_DATASET_PUBLISHER_GITHUB_TOKEN: 'token' }, { versionsRepositoryURL: null })).to.include('"versionsRepositoryURL" is required');
      });

      it('refuses to start for GitHub with a versions repository URL that names no repository', async function () {
        this.timeout(10000);

        expect(await start({ OTA_DATASET_PUBLISHER_GITHUB_TOKEN: 'token' }, { versionsRepositoryURL: 'https://github.com/OpenTermsArchive' })).to.include('"versionsRepositoryURL" must be the URL of a repository');
      });

      it('refuses to start for data.gouv.fr without the versions repository URL, which its description links to', async function () {
        this.timeout(10000);

        expect(await start({ OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY: 'key' }, { versionsRepositoryURL: null })).to.include('"versionsRepositoryURL" is required');
      });

      it('refuses to start for GitLab without the API URL', async function () {
        this.timeout(10000);

        expect(await start({ OTA_DATASET_PUBLISHER_GITLAB_TOKEN: 'token' }, { gitlab: { apiBaseURL: null } })).to.include('"gitlab.apiBaseURL" is required');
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

  describe('command', function () {
    this.timeout(15000);

    const MAIL_ENVIRONMENT = { OTA_DATASET_PUBLISHER_GITHUB_TOKEN: 'token', OTA_DATASET_PUBLISHER_SMTP_PASSWORD: 'password' };

    let collectionApi;
    let smtp;
    let result;

    afterEach(() => Promise.all([ collectionApi.close(), smtp.close() ]));

    async function run({ engineVersion, args }) {
      collectionApi = await startCollectionApi({ engineVersion });
      smtp = await startSmtpServer();
      result = await runCommand({ args, environment: MAIL_ENVIRONMENT, configuration: { collectionApi: { url: collectionApi.url }, logger: smtp.configuration } });
    }

    context('when the dataset cannot be published, without the --schedule option', () => {
      beforeEach(() => run({ engineVersion: '16.0.0' }));

      it('exits with an error', () => {
        expect(result.code).to.equal(1);
      });

      it('sends the error by mail', () => {
        expect(smtp.connections).to.be.above(0);
      });

      it('logs that the email was refused, instead of crashing', () => { // The fake SMTP server turns every email down
        expect(result.stdout).to.include('An error email could not be sent');
        expect(result.stderr).to.be.empty;
      });
    });

    [[], ['--schedule']].forEach(args => {
      context(`when it refuses to start${args.length ? ', with the --schedule option' : ''}`, () => {
        beforeEach(() => run({ engineVersion: '15.4.1', args }));

        it('exits with an error', () => {
          expect(result.code).to.equal(1);
        });

        it('logs the reason', () => {
          expect(result.stdout).to.include('engine 15.4.1 does not serve datasets');
        });

        it('sends the reason by mail', () => {
          expect(smtp.connections).to.be.above(0);
        });
      });
    });
  });
});
