import { createHash } from 'crypto';
import fs from 'fs';
import { pipeline } from 'stream/promises';

import fetch, { TRANSFER_TIMEOUT } from '../fetch.js';

export const MINIMUM_ENGINE_VERSION = '16.0.0'; // The first engine version whose Collection API serves the dataset

export default class CollectionApi {
  constructor(baseURL) {
    this.baseURL = baseURL.replace(/\/+$/, '');
  }

  async getEngineVersion() { // Tells a Collection API that serves no dataset yet from a wrong URL or an older engine, which all answer 404 to the dataset route
    const url = `${this.baseURL}/metadata`;
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`The Collection API responded with status ${response.status} to GET ${url}; check the "collectionApi.url" entry of the configuration`);
    }

    return (await response.json()).engineVersion;
  }

  async getLatestDataset() { // Resolves to null until a first dataset is generated
    const url = `${this.baseURL}/dataset/latest`;
    const response = await fetch(url);

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(`The Collection API responded with status ${response.status} to GET ${url}`);
    }

    const dataset = await response.json();

    return {
      ...dataset,
      releaseDate: new Date(dataset.releaseDate),
      firstVersionDate: new Date(dataset.firstVersionDate),
      lastVersionDate: new Date(dataset.lastVersionDate),
    };
  }

  async downloadDataset(dataset, destinationPath) { // eslint-disable-line class-methods-use-this -- The archive is checked against its metadata, as a new dataset may replace it between the metadata lookup and the end of the download
    const response = await fetch(dataset.downloadURL, { timeout: TRANSFER_TIMEOUT });

    if (!response.ok) {
      throw new Error(`The Collection API responded with status ${response.status} to GET ${dataset.downloadURL}`);
    }

    const hash = createHash('sha256');
    let size = 0;

    await pipeline(
      response.body,
      async function* measure(chunks) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          size += chunk.length;
          yield chunk;
        }
      },
      fs.createWriteStream(destinationPath),
    );

    const sha256 = hash.digest('hex');

    if (size !== dataset.size || sha256 !== dataset.sha256) {
      throw new Error(`The downloaded archive does not match the metadata of the dataset ${dataset.filename} (${size} bytes with SHA-256 ${sha256} instead of ${dataset.size} bytes with SHA-256 ${dataset.sha256}); a new dataset may have replaced it during the download`);
    }
  }
}
