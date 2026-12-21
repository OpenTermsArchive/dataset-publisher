import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import logger from './logger.js';
import { CONFLICTING, UNPUBLISHED } from './publicationStates.js';

const COLLECTION_API_OUTAGE = 'Collection API outage';

export default class Publisher {
  constructor({ collectionApi, platforms }) {
    this.collectionApi = collectionApi;
    this.platforms = platforms;
    this.settledDataset = null; // The last dataset that needs no further check, with whether every platform holds it
    this.reportedProblems = new Set();
  }

  async publish() { // Resolves to whether every platform holds the latest dataset
    let dataset;

    try {
      dataset = await this.collectionApi.getLatestDataset();
      this.reportedProblems.delete(COLLECTION_API_OUTAGE); // So that a later outage is reported as an error again
    } catch (error) {
      this.reportOnce(COLLECTION_API_OUTAGE, `The latest dataset could not be read from the Collection API, it will be retried at the next check: ${error.message}`);

      return false;
    }

    if (!dataset) {
      logger.info('No dataset is served by the Collection API yet');

      return true;
    }

    if (dataset.sha256 === this.settledDataset?.sha256) {
      if (this.settledDataset.isPublished) {
        logger.info(`Dataset ${dataset.filename} is already published`);
      }

      return this.settledDataset.isPublished;
    }

    const unpublishedPlatforms = [];
    let hasConflict = false;
    let hasFailure = false;

    for (const platform of this.platforms) {
      try {
        const state = await platform.getPublicationState(dataset);

        if (state === UNPUBLISHED) {
          unpublishedPlatforms.push(platform);
        } else if (state === CONFLICTING) { // Left untouched, as the engine did by failing on the duplicate tag
          hasConflict = true;
          this.reportOnce(`${platform.name} conflict ${dataset.sha256}`, `Dataset ${dataset.filename} cannot be published to ${platform.name}, which already holds another archive under the same name; it is left untouched`);
        }
      } catch (error) {
        hasFailure = true;
        this.reportFailure(platform, dataset, error);
      }
    }

    if (unpublishedPlatforms.length) {
      hasFailure = !await this.publishTo(unpublishedPlatforms, dataset) || hasFailure;
    } else if (!hasFailure && !hasConflict) {
      logger.info(`Dataset ${dataset.filename} is already published`);
    }

    if (hasFailure) { // Not settled, so that the failed platform is retried at the next check
      return false;
    }

    this.settledDataset = { sha256: dataset.sha256, isPublished: !hasConflict }; // A conflict is settled too, as checking it again would not resolve it

    return !hasConflict;
  }

  async publishTo(platforms, dataset) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ota-dataset-publisher-'));
    const archivePath = path.join(directory, dataset.filename);
    let isComplete = true;

    try {
      try {
        logger.info(`Downloading dataset ${dataset.filename}…`);
        await this.collectionApi.downloadDataset(dataset, archivePath);
      } catch (error) {
        this.reportOnce(`download failure ${dataset.sha256}`, `Downloading dataset ${dataset.filename} failed, it will be retried at the next check: ${error.message}`);

        return false;
      }

      for (const platform of platforms) { // Sequentially to avoid memory issues with large file uploads
        try {
          const url = await platform.publish({ archivePath, dataset });

          logger.info(`Dataset ${dataset.filename} published to ${platform.name}: ${url}`);
        } catch (error) {
          isComplete = false;
          this.reportFailure(platform, dataset, error);
        }
      }
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }

    return isComplete;
  }

  reportFailure(platform, dataset, error) {
    this.reportOnce(`${platform.name} failure ${dataset.sha256}`, `Publishing dataset ${dataset.filename} to ${platform.name} failed, it will be retried at the next check: ${error.message}`);
  }

  reportOnce(key, message) { // Reported as an error once, then as a warning, so that a lasting problem such as an expired token or a stopped Collection API does not send an email at every check
    if (this.reportedProblems.has(key)) {
      logger.warn(message);

      return;
    }

    this.reportedProblems.add(key);
    logger.error(message);
  }
}
