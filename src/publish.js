import config from 'config';
import { Cron } from 'croner';
import cronstrue from 'cronstrue';

import CollectionApi, { MINIMUM_ENGINE_VERSION } from './collection-api/index.js';
import publishDataGouv, { getPublicationState as getDataGouvPublicationState, loadConfiguration as loadDataGouvConfiguration } from './datagouv/index.js';
import publishGitHub, { getPublicationState as getGitHubPublicationState, loadConfiguration as loadGitHubConfiguration } from './github/index.js';
import publishGitLab, { getPublicationState as getGitLabPublicationState, loadConfiguration as loadGitLabConfiguration } from './gitlab/index.js';
import logger from './logger.js';

import Publisher from './index.js';

export const STARTUP_ATTEMPTS = 6; // The Collection API starts alongside the publisher on a deployment, so it may not answer yet
export const STARTUP_RETRY_DELAY = 10 * 1000;

export class IncompletePublicationError extends Error {}

export default async function publish({ schedule } = {}) {
  const platforms = createPlatforms();
  const collectionApi = new CollectionApi(config.get('@opentermsarchive/dataset-publisher.collectionApi.url'));
  const publisher = new Publisher({ collectionApi, platforms });

  logger.info(`Datasets will be published to: ${platforms.map(({ name }) => name).join(', ')}`);

  const engineVersion = await retry(() => collectionApi.getEngineVersion(), { attempts: schedule ? STARTUP_ATTEMPTS : 1, delay: STARTUP_RETRY_DELAY });

  if (!servesDatasets(engineVersion)) {
    throw new Error(`The Collection API of engine ${engineVersion} does not serve datasets; version ${MINIMUM_ENGINE_VERSION} or later is required`);
  }

  if (!schedule) {
    if (!await publisher.publish()) { // The failures are already logged platform by platform; rejecting makes the command exit with an error, for the script or scheduler that runs it
      throw new IncompletePublicationError('The latest dataset could not be published to every platform');
    }

    return;
  }

  const publishSchedule = config.get('@opentermsarchive/dataset-publisher.schedule');

  logger.info(`The latest dataset will be checked ${cronstrue.toString(publishSchedule).toLowerCase()} in the timezone of this machine`);

  const publishSafely = async () => {
    try {
      await publisher.publish();
    } catch (error) {
      logger.error(`Publication failed, it will be retried at the next check: ${error.stack}`);
    }
  };

  await publishSafely(); // Right away, so that a deployment does not leave a dataset unpublished until the next check

  return new Cron(
    publishSchedule,
    { protect: job => logger.warn(`Publication scheduled at ${new Date().toISOString()} was skipped because the one started at ${job.currentRun().toISOString()} is still running`) },
    publishSafely,
  );
}

export function createPlatforms(environment = process.env) { // Checked at startup rather than when a dataset is published, so that a misconfiguration is noticed on deployment
  const platforms = [];

  // If both GitHub and GitLab tokens are defined, GitHub takes precedence
  if (environment.OTA_DATASET_PUBLISHER_GITHUB_TOKEN) {
    loadGitHubConfiguration();
    platforms.push({ name: 'GitHub', getPublicationState: getGitHubPublicationState, publish: publishGitHub });
  } else if (environment.OTA_DATASET_PUBLISHER_GITLAB_TOKEN) {
    loadGitLabConfiguration();
    platforms.push({ name: 'GitLab', getPublicationState: getGitLabPublicationState, publish: publishGitLab });
  }

  if (environment.OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY) {
    loadDataGouvConfiguration();
    platforms.push({ name: 'data.gouv.fr', getPublicationState: getDataGouvPublicationState, publish: publishDataGouv });
  }

  if (!platforms.length) {
    throw new Error('No publishing platform configured. Please configure at least one of: GitHub (OTA_DATASET_PUBLISHER_GITHUB_TOKEN), GitLab (OTA_DATASET_PUBLISHER_GITLAB_TOKEN), or data.gouv.fr (OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY + datasetId or organizationIdOrSlug in config).');
  }

  return platforms;
}

function servesDatasets(engineVersion) {
  const major = version => Number(String(version).split('.')[0]);

  return major(engineVersion) >= major(MINIMUM_ENGINE_VERSION); // The dataset routes came with a major version, so comparing it is enough
}

async function retry(operation, { attempts, delay }) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation(); // eslint-disable-line no-return-await
    } catch (error) {
      if (attempt >= attempts) {
        throw error;
      }

      logger.warn(`${error.message}; retrying in ${delay / 1000} seconds (attempt ${attempt} of ${attempts})`);
      await new Promise(resolve => { setTimeout(resolve, delay); });
    }
  }
}
