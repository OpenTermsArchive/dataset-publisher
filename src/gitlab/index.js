import fsApi from 'fs';
import path from 'path';

import config from 'config';
import dotenv from 'dotenv';
import FormData from 'form-data';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import nodeFetch from 'node-fetch';

import logger from '../logger.js';
import { PUBLISHED, UNPUBLISHED } from '../publicationStates.js';
import * as releaseNotes from '../releaseNotes.js';

dotenv.config({ quiet: true });

export async function getPublicationState(dataset) {
  const gitlabAPIUrl = config.get('@opentermsarchive/dataset-publisher.gitlab.apiBaseURL');
  const projectId = await getProjectId(gitlabAPIUrl);
  const tagName = path.basename(dataset.filename, path.extname(dataset.filename));
  const release = await findRelease(gitlabAPIUrl, projectId, tagName);

  return release?.assets?.links?.some(({ name }) => name === dataset.filename) ? PUBLISHED : UNPUBLISHED;
}

export default async function publish({
  archivePath,
  dataset,
}) {
  const gitlabAPIUrl = config.get('@opentermsarchive/dataset-publisher.gitlab.apiBaseURL');
  const projectId = await getProjectId(gitlabAPIUrl);

  const archiveFilename = path.basename(archivePath);
  const tagName = path.basename(archiveFilename, path.extname(archiveFilename)); // use archive filename as Git tag

  try {
    let options;

    if (!await findRelease(gitlabAPIUrl, projectId, tagName)) { // A release left without its archive by an interrupted publication is completed rather than created again
      options = baseOptionsHttpReq(gitlabAPIUrl);

      options.method = 'POST';
      options.body = {
        ref: 'main',
        tag_name: tagName,
        name: releaseNotes.title(dataset),
        description: releaseNotes.body(dataset),
      };
      options.headers = {
        'Content-Type': 'application/json',
        ...options.headers,
      };

      options.body = JSON.stringify(options.body);

      const releaseResponse = await nodeFetch(
        `${gitlabAPIUrl}/projects/${projectId}/releases`,
        options,
      );
      const releaseRes = await releaseResponse.json();

      const releaseId = releaseRes.commit.id;

      logger.info(`Created release with releaseId: ${releaseId}`);
    }

    // Upload the package
    options = baseOptionsHttpReq(gitlabAPIUrl);
    options.method = 'PUT';
    options.body = fsApi.createReadStream(archivePath);

    // restrict characters to the ones allowed by GitLab APIs
    const packageName = dataset.title.replace(/[^a-zA-Z0-9.\-_]/g, '-');
    const packageVersion = tagName.replace(/[^a-zA-Z0-9.\-_]/g, '-');
    const packageFileName = archiveFilename.replace(/[^a-zA-Z0-9.\-_]/g, '-');

    logger.debug(`packageName: ${packageName}, packageVersion: ${packageVersion} packageFileName: ${packageFileName}`);

    const packageResponse = await nodeFetch(
      `${gitlabAPIUrl}/projects/${projectId}/packages/generic/${packageName}/${packageVersion}/${packageFileName}?status=default&select=package_file`,
      options,
    );
    const packageRes = await packageResponse.json();

    const packageFilesId = packageRes.id;

    logger.debug(`package file id: ${packageFilesId}`);

    // use the package id to build the download url for the release
    const publishedPackageUrl = `${config.get('@opentermsarchive/dataset-publisher.versionsRepositoryURL')}/-/package_files/${packageFilesId}/download`;

    // Create the release and link the package
    const formData = new FormData();

    formData.append('name', archiveFilename);
    formData.append('url', publishedPackageUrl);
    formData.append('file', fsApi.createReadStream(archivePath), { filename: archiveFilename });

    options = baseOptionsHttpReq(gitlabAPIUrl);
    options.method = 'POST';
    options.headers = {
      ...formData.getHeaders(),
      ...options.headers,
    };
    options.body = formData;

    const uploadResponse = await nodeFetch(
      `${gitlabAPIUrl}/projects/${projectId}/releases/${tagName}/assets/links`,
      options,
    );
    const uploadRes = await uploadResponse.json();
    const releaseUrl = uploadRes.direct_asset_url;

    return releaseUrl;
  } catch (error) {
    logger.error('Failed to create release or upload ZIP file:', error);
    throw error;
  }
}

async function getProjectId(gitlabAPIUrl) {
  let projectId = null;

  const [ owner, repo ] = new URL(config.get('@opentermsarchive/dataset-publisher.versionsRepositoryURL'))
    .pathname
    .split('/')
    .filter(Boolean);
  const commonParams = { owner, repo };

  try {
    const repositoryPath = `${commonParams.owner}/${commonParams.repo}`;

    const options = baseOptionsHttpReq(gitlabAPIUrl);

    options.method = 'GET';
    options.headers = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    const response = await nodeFetch(
      `${gitlabAPIUrl}/projects/${encodeURIComponent(repositoryPath)}`,
      options,
    );
    const res = await response.json();

    projectId = res.id;
  } catch (error) {
    logger.error(`Error while obtaining projectId: ${error}`);
    projectId = null;
  }

  return projectId;
}

async function findRelease(gitlabAPIUrl, projectId, tagName) {
  const response = await nodeFetch(`${gitlabAPIUrl}/projects/${projectId}/releases/${tagName}`, baseOptionsHttpReq(gitlabAPIUrl));

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    throw new Error(`GitLab API responded with status ${response.status} to GET release ${tagName}`);
  }

  return response.json();
}

export function baseOptionsHttpReq(apiURL) { // Authenticated request options honouring the proxy environment variables, as the GitLab API is reached through node-fetch
  const options = { headers: { Authorization: `Bearer ${process.env.OTA_DATASET_PUBLISHER_GITLAB_TOKEN}` } };
  const { httpProxy, httpsProxy } = resolveProxyConfiguration();

  if (apiURL.startsWith('https:') && httpsProxy) {
    options.agent = new HttpsProxyAgent(httpsProxy);
  } else if (apiURL.startsWith('http:') && httpProxy) {
    options.agent = new HttpProxyAgent(httpProxy);
  }

  return options;
}

function resolveProxyConfiguration() { // Same resolution as the fetcher of the engine, which reads the lowercase variables first and tunnels HTTPS requests through the HTTP proxy when no HTTPS one is defined
  const httpProxy = process.env.http_proxy || process.env.HTTP_PROXY;
  const httpsProxy = process.env.https_proxy || process.env.HTTPS_PROXY || httpProxy;

  return {
    httpProxy,
    httpsProxy,
  };
}
