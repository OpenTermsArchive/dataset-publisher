#! /usr/bin/env node
import './env.js';

import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import { program } from 'commander';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const publish = (await import(pathToFileURL(path.resolve(__dirname, '../src/publish.js')))).default; // load asynchronously to ensure env.js is loaded before

program
  .name('ota-dataset-publisher publish')
  .description('Publish the latest dataset served by the Collection API to GitHub, GitLab and data.gouv.fr')
  .option('--schedule', 'publish automatically at a regular interval');

try {
  await publish(program.parse(process.argv).opts());
} catch (error) {
  console.error(error.stack);
  process.exit(1);
}
