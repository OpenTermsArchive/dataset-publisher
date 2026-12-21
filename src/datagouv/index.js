import config from 'config';

import * as license from '../license.js';
import { createPlatformLogger } from '../logger.js';
import { PUBLISHED, UNPUBLISHED } from '../publicationStates.js';
import * as releaseNotes from '../releaseNotes.js';
import * as versionsRepository from '../versionsRepository.js';

import { updateDatasetMetadata, uploadResource, replaceResourceFile, updateResourceMetadata, getDataset, getOrganization, findDatasetByTitle, createDataset } from './dataset.js';

const logger = createPlatformLogger('data.gouv.fr');

const PRODUCTION_API_BASE_URL = 'https://www.data.gouv.fr/api/1';
const DEMO_API_BASE_URL = 'https://demo.data.gouv.fr/api/1';

export async function getPublicationState(metadata) {
  const { datasetId, organizationIdOrSlug, apiBaseUrl, headers } = loadConfiguration();

  const dataset = datasetId
    ? await getDataset({ apiBaseUrl, headers, datasetId })
    : await findDataset({ apiBaseUrl, headers, organizationIdOrSlug, datasetTitle: metadata.title });
  const resource = dataset?.resources?.[0];

  return resource?.title === metadata.filename && resource.filesize === metadata.size ? PUBLISHED : UNPUBLISHED; // data.gouv.fr names the resource after the file and records its size once the upload is complete; the checksum it computes is a SHA-1, which cannot be compared with the SHA-256 served by the Collection API
}

export default async function publish({ archivePath, dataset: metadata }) {
  if (metadata.license !== license.SPDX_ID) {
    throw new Error(`The dataset license "${metadata.license}" has no known data.gouv.fr identifier; only "${license.SPDX_ID}" is supported`);
  }

  const { datasetId, organizationIdOrSlug, apiBaseUrl, headers, frequency } = loadConfiguration();
  const datasetTitle = metadata.title;
  const description = releaseNotes.body(metadata);

  const dataset = datasetId
    ? await getDataset({ apiBaseUrl, headers, datasetId })
    : await ensureDatasetExists({ apiBaseUrl, headers, organizationIdOrSlug, datasetTitle, description, frequency });

  await updateDatasetMetadata({ apiBaseUrl, headers, datasetId: dataset.id, title: datasetTitle, description, license: license.DATAGOUV_ID, stats: metadata, frequency });

  const { resourceId, fileName } = await handleResourceUpload({ apiBaseUrl, headers, datasetId: dataset.id, dataset, archivePath });

  await updateResourceMetadata({ apiBaseUrl, headers, datasetId: dataset.id, resourceId, fileName });

  logger.info(`Dataset published successfully: ${dataset.page}`);

  return dataset.page;
}

export function loadConfiguration() {
  const apiKey = process.env.OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY;

  if (!apiKey) {
    throw new Error('OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY environment variable is required for data.gouv.fr publishing');
  }

  const datasetId = config.has('@opentermsarchive/dataset-publisher.datagouv.datasetId') && config.get('@opentermsarchive/dataset-publisher.datagouv.datasetId');
  const organizationIdOrSlug = config.has('@opentermsarchive/dataset-publisher.datagouv.organizationIdOrSlug') && config.get('@opentermsarchive/dataset-publisher.datagouv.organizationIdOrSlug');

  if (!datasetId && !organizationIdOrSlug) {
    throw new Error('Either "datasetId" or "organizationIdOrSlug" is required in config at @opentermsarchive/dataset-publisher.datagouv');
  }

  const frequency = config.has('@opentermsarchive/dataset-publisher.datagouv.frequency') && config.get('@opentermsarchive/dataset-publisher.datagouv.frequency');

  if (!frequency) {
    throw new Error('"frequency" is required in config at @opentermsarchive/dataset-publisher.datagouv');
  }

  versionsRepository.load(); // The description of the dataset links to the versions repository

  const useDemo = config.has('@opentermsarchive/dataset-publisher.datagouv.useDemo') && config.get('@opentermsarchive/dataset-publisher.datagouv.useDemo');
  const apiBaseUrl = useDemo ? DEMO_API_BASE_URL : PRODUCTION_API_BASE_URL;

  if (useDemo) {
    logger.warn('Using demo.data.gouv.fr environment for testing');
  }

  const headers = { 'X-API-KEY': apiKey };

  return { datasetId, organizationIdOrSlug, apiBaseUrl, headers, frequency };
}

async function findDataset({ apiBaseUrl, headers, organizationIdOrSlug, datasetTitle }) {
  const organization = await getOrganization({ apiBaseUrl, headers, organizationIdOrSlug });

  return findDatasetByTitle({ apiBaseUrl, headers, organizationId: organization.id, title: datasetTitle });
}

async function ensureDatasetExists({ apiBaseUrl, headers, organizationIdOrSlug, datasetTitle, description, frequency }) {
  const organization = await getOrganization({ apiBaseUrl, headers, organizationIdOrSlug });
  let dataset = await findDatasetByTitle({ apiBaseUrl, headers, organizationId: organization.id, title: datasetTitle });

  if (!dataset) {
    dataset = await createDataset({ apiBaseUrl, headers, organizationId: organization.id, title: datasetTitle, description, license: license.DATAGOUV_ID, frequency });
  }

  return dataset;
}

function handleResourceUpload({ apiBaseUrl, headers, datasetId, dataset, archivePath }) {
  if (dataset?.resources?.length > 0) {
    const existingResource = dataset.resources[0];

    logger.info(`Found existing resource: ${existingResource.title} (ID: ${existingResource.id})`);

    return replaceResourceFile({ apiBaseUrl, headers, datasetId, resourceId: existingResource.id, archivePath });
  }

  return uploadResource({ apiBaseUrl, headers, datasetId, archivePath });
}
