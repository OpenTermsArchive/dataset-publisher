#! /usr/bin/env node
import './env.js';

import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import { program } from 'commander';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { default: publish, IncompletePublicationError } = await import(pathToFileURL(path.resolve(__dirname, '../src/publish.js'))); // load asynchronously to ensure env.js is loaded before
const { default: logger } = await import(pathToFileURL(path.resolve(__dirname, '../src/logger.js')));

program
  .name('ota-dataset-publisher publish')
  .description('Publish the latest dataset served by the Collection API to GitHub, GitLab and data.gouv.fr')
  .option('--schedule', 'publish automatically at a regular interval');

try {
  await publish(program.parse(process.argv).opts());
} catch (error) {
  if (error instanceof IncompletePublicationError) {
    logger.warn(error.message); // The failures are already reported as errors, platform by platform
  } else {
    logger.error(error.stack); // Through the logger, so that a refusal to start is sent by email too
  }

  process.exitCode = 1; // Rather than exiting right away, which would interrupt the sending of the error emails
}
