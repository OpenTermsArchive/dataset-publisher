import fsApi from 'fs';
import path from 'path';

import { Octokit } from 'octokit'; // eslint-disable-line import/no-unresolved

import { REQUEST_TIMEOUT, TRANSFER_TIMEOUT } from '../fetch.js';
import { createPlatformLogger } from '../logger.js';
import { CONFLICTING, PUBLISHED, UNPUBLISHED } from '../publicationStates.js';
import * as releaseNotes from '../releaseNotes.js';
import * as versionsRepository from '../versionsRepository.js';

const logger = createPlatformLogger('GitHub');

export async function getPublicationState(dataset) {
  const { octokit, owner, repo, tagName } = context(dataset, REQUEST_TIMEOUT);
  const release = await findRelease(octokit, { owner, repo, tagName });

  return assetState(findAsset(release, dataset), dataset);
}

export function loadConfiguration() {
  return versionsRepository.load();
}

export default async function publish({ archivePath, dataset }) {
  const { octokit, owner, repo, tagName } = context(dataset, TRANSFER_TIMEOUT);

  let release = await findRelease(octokit, { owner, repo, tagName });

  if (!release) {
    logger.info(`Creating release for ${owner}/${repo}…`);

    ({ data: release } = await octokit.rest.repos.createRelease({
      owner,
      repo,
      tag_name: tagName,
      name: releaseNotes.title(dataset),
      body: releaseNotes.body(dataset),
    }));

    logger.info(`Release created successfully with tag: ${tagName}`);
  }

  const asset = findAsset(release, dataset);
  const state = assetState(asset, dataset);

  if (state === PUBLISHED) { // Another publication, such as an engine still run with --publish, uploaded it since the publication state was read
    logger.info(`Release asset ${dataset.filename} was uploaded in the meantime by another publication`);

    return release.html_url;
  }

  if (state === CONFLICTING) {
    throw new Error(`The release already holds another archive named ${dataset.filename}, uploaded in the meantime by another publication; it is left untouched`);
  }

  if (asset) { // Left incomplete by an interrupted upload; GitHub refuses a second asset under the same name
    logger.info(`Deleting incomplete release asset: ${dataset.filename}`);
    await octokit.rest.repos.deleteReleaseAsset({ owner, repo, asset_id: asset.id });
  }

  logger.info('Uploading release asset…');

  await octokit.rest.repos.uploadReleaseAsset({
    data: fsApi.createReadStream(archivePath),
    headers: {
      'content-type': 'application/zip',
      'content-length': fsApi.statSync(archivePath).size,
    },
    name: dataset.filename,
    url: release.upload_url,
    request: { retries: 0 }, // A retry would send the archive stream already read, and fail with an error that hides the response of GitHub; the next check publishes it again
  });

  logger.info(`Release asset uploaded successfully: ${dataset.filename}`);

  return release.html_url;
}

function context(dataset, timeout) {
  const { owner, repo } = loadConfiguration();

  return {
    octokit: new Octokit({ auth: process.env.OTA_DATASET_PUBLISHER_GITHUB_TOKEN, request: { signal: AbortSignal.timeout(timeout) } }), // Octokit has no timeout of its own; the signal bounds all the requests of this client together
    owner,
    repo,
    tagName: path.basename(dataset.filename, path.extname(dataset.filename)), // use archive filename as Git tag
  };
}

function findAsset(release, dataset) {
  return release?.assets?.find(({ name }) => name === dataset.filename);
}

function assetState(asset, dataset) {
  if (!asset || asset.state !== 'uploaded') { // An interrupted upload leaves an asset in another state, which the next publication replaces
    return UNPUBLISHED;
  }

  if (asset.digest && asset.digest !== `sha256:${dataset.sha256}`) { // Assets uploaded before GitHub computed digests have none, and are trusted by their name as before
    return CONFLICTING;
  }

  return PUBLISHED;
}

async function findRelease(octokit, { owner, repo, tagName }) {
  try {
    const { data } = await octokit.rest.repos.getReleaseByTag({ owner, repo, tag: tagName });

    return data;
  } catch (error) {
    if (error.status === 404) {
      return null;
    }

    throw error;
  }
}
