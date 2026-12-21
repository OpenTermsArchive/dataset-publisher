import fsApi from 'fs';
import path from 'path';

import config from 'config';
import FormData from 'form-data';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';

import fetch, { TRANSFER_TIMEOUT } from '../fetch.js';
import { createPlatformLogger } from '../logger.js';
import { CONFLICTING, PUBLISHED, UNPUBLISHED } from '../publicationStates.js';
import * as releaseNotes from '../releaseNotes.js';
import * as versionsRepository from '../versionsRepository.js';

const logger = createPlatformLogger('GitLab');

const API_URL_CONFIG_KEY = '@opentermsarchive/dataset-publisher.gitlab.apiBaseURL';

export function loadConfiguration() {
  const apiBaseURL = config.has(API_URL_CONFIG_KEY) && config.get(API_URL_CONFIG_KEY);

  if (!apiBaseURL) {
    throw new Error('"gitlab.apiBaseURL" is required in config at @opentermsarchive/dataset-publisher');
  }

  if (!URL.canParse(apiBaseURL)) {
    throw new Error(`"gitlab.apiBaseURL" must be a URL, such as https://gitlab.com/api/v4, in config at @opentermsarchive/dataset-publisher; it is "${apiBaseURL}"`);
  }

  return { apiBaseURL, versionsRepository: versionsRepository.load() };
}

export async function getPublicationState(dataset) {
  const { apiBaseURL: gitlabAPIUrl } = loadConfiguration();
  const projectId = await getProjectId(gitlabAPIUrl);
  const tagName = path.basename(dataset.filename, path.extname(dataset.filename));
  const release = await findRelease(gitlabAPIUrl, projectId, tagName);

  if (!release?.assets?.links?.some(({ name }) => name === dataset.filename)) {
    return UNPUBLISHED;
  }

  const packageFiles = await findPackageFiles(gitlabAPIUrl, projectId, dataset);

  if (packageFiles.length && !packageFiles.some(({ file_sha256: sha256 }) => sha256 === dataset.sha256)) { // A dataset generated again the same day bears the same name; a package that is not found, such as one uploaded elsewhere, is trusted by the name of the link as before
    return CONFLICTING;
  }

  return PUBLISHED;
}

export default async function publish({
  archivePath,
  dataset,
}) {
  const { apiBaseURL: gitlabAPIUrl, versionsRepository: { url: versionsRepositoryURL } } = loadConfiguration();
  const projectId = await getProjectId(gitlabAPIUrl);

  const archiveFilename = path.basename(archivePath);
  const tagName = path.basename(archiveFilename, path.extname(archiveFilename)); // use archive filename as Git tag

  let options;

  if (!await findRelease(gitlabAPIUrl, projectId, tagName)) { // A release left without its archive by an interrupted publication is completed rather than created again
    options = baseOptionsHttpReq(gitlabAPIUrl);
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json', ...options.headers };
    options.body = JSON.stringify({
      ref: 'main',
      tag_name: tagName,
      name: releaseNotes.title(dataset),
      description: releaseNotes.body(dataset),
    });

    await request(`${gitlabAPIUrl}/projects/${projectId}/releases`, options);

    logger.info(`Created release with tag: ${tagName}`);
  }

  const uploadedPackageFile = (await findPackageFiles(gitlabAPIUrl, projectId, dataset)).find(({ file_sha256: sha256 }) => sha256 === dataset.sha256);
  const packageFileId = uploadedPackageFile ? uploadedPackageFile.id : await uploadPackageFile(gitlabAPIUrl, projectId, { archivePath, dataset });

  if (uploadedPackageFile) { // Left by a publication that could not link it to the release, so that every retry does not add another copy of the archive to the package
    logger.info(`Reusing the package file ${packageFileId} already uploaded for ${dataset.filename}`);
  }

  logger.debug(`package file id: ${packageFileId}`);

  // use the package id to build the download url for the release
  const publishedPackageUrl = `${versionsRepositoryURL}/-/package_files/${packageFileId}/download`;

  // Link the package to the release
  const formData = new FormData();

  formData.append('name', archiveFilename);
  formData.append('url', publishedPackageUrl);
  formData.append('file', fsApi.createReadStream(archivePath), { filename: archiveFilename });

  options = baseOptionsHttpReq(gitlabAPIUrl);
  options.method = 'POST';
  options.timeout = TRANSFER_TIMEOUT; // The archive is sent along with the link
  options.headers = {
    ...formData.getHeaders(),
    ...options.headers,
  };
  options.body = formData;

  const { direct_asset_url: releaseUrl } = await request(`${gitlabAPIUrl}/projects/${projectId}/releases/${tagName}/assets/links`, options);

  return releaseUrl;
}

async function uploadPackageFile(gitlabAPIUrl, projectId, { archivePath, dataset }) {
  const options = baseOptionsHttpReq(gitlabAPIUrl);

  options.method = 'PUT';
  options.timeout = TRANSFER_TIMEOUT;
  options.body = fsApi.createReadStream(archivePath);

  const { packageName, packageVersion, packageFileName } = packageCoordinates(dataset); // restrict characters to the ones allowed by GitLab APIs

  logger.debug(`packageName: ${packageName}, packageVersion: ${packageVersion} packageFileName: ${packageFileName}`);

  const { id: packageFileId } = await request(
    `${gitlabAPIUrl}/projects/${projectId}/packages/generic/${packageName}/${packageVersion}/${packageFileName}?status=default&select=package_file`,
    options,
  );

  if (!packageFileId) { // The release would otherwise link a download URL that leads nowhere, and be considered published
    throw new Error(`GitLab API returned no package file identifier for ${packageFileName}`);
  }

  return packageFileId;
}

function packageCoordinates(dataset) {
  const tagName = path.basename(dataset.filename, path.extname(dataset.filename));
  const sanitize = value => value.replace(/[^a-zA-Z0-9.\-_]/g, '-');

  return { packageName: sanitize(dataset.title), packageVersion: sanitize(tagName), packageFileName: sanitize(dataset.filename) };
}

async function findPackageFiles(gitlabAPIUrl, projectId, dataset) { // The files uploaded under the name of the archive, which GitLab keeps however many times it is uploaded
  const { packageName, packageVersion, packageFileName } = packageCoordinates(dataset);
  const packages = await request(`${gitlabAPIUrl}/projects/${projectId}/packages?package_type=generic&package_name=${encodeURIComponent(packageName)}&package_version=${encodeURIComponent(packageVersion)}`, baseOptionsHttpReq(gitlabAPIUrl));
  const genericPackage = packages.find(({ name, version }) => name === packageName && version === packageVersion); // GitLab matches the package name partially

  if (!genericPackage) {
    return [];
  }

  const packageFiles = await request(`${gitlabAPIUrl}/projects/${projectId}/packages/${genericPackage.id}/package_files?per_page=100`, baseOptionsHttpReq(gitlabAPIUrl));

  return packageFiles.filter(({ file_name: fileName }) => fileName === packageFileName);
}

async function getProjectId(gitlabAPIUrl) {
  const { owner, repo } = versionsRepository.load();
  const { id } = await request(`${gitlabAPIUrl}/projects/${encodeURIComponent(`${owner}/${repo}`)}`, baseOptionsHttpReq(gitlabAPIUrl));

  if (!id) {
    throw new Error(`GitLab API returned no identifier for project ${owner}/${repo}`);
  }

  return id;
}

async function request(url, options) { // node-fetch resolves on error statuses, which would otherwise be read as successful publications
  const response = await fetch(url, options);

  if (!response.ok) {
    throw new Error(`GitLab API responded with status ${response.status} to ${options.method || 'GET'} ${url}: ${await response.text()}`);
  }

  return response.json();
}

async function findRelease(gitlabAPIUrl, projectId, tagName) {
  const response = await fetch(`${gitlabAPIUrl}/projects/${projectId}/releases/${tagName}`, baseOptionsHttpReq(gitlabAPIUrl));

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
