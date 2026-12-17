import { createHash } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

export const ARCHIVE_CONTENT = 'archive content'; // Plain text keeps the multipart bodies inspectable: nock hands binary bodies to matchers as hex strings

export const DATASET = {
  filename: 'sandbox-2026-01-05.zip',
  title: 'sandbox',
  license: 'ODbL-1.0',
  releaseDate: new Date('2026-01-05T08:30:12Z'),
  firstVersionDate: new Date('2021-01-01T11:27:00Z'),
  lastVersionDate: new Date('2022-01-06T11:32:47Z'),
  servicesCount: 2,
  termsCount: 3,
  versionsCount: 4,
  size: Buffer.byteLength(ARCHIVE_CONTENT),
  sha256: createHash('sha256').update(ARCHIVE_CONTENT).digest('hex'),
  downloadURL: 'http://127.0.0.1:3000/collection-api/v1/dataset/latest/download',
};

export const TAG_NAME = 'sandbox-2026-01-05';

export async function writeArchive() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dataset-publisher-test-'));
  const archivePath = path.join(directory, DATASET.filename);

  await fs.writeFile(archivePath, ARCHIVE_CONTENT);

  return { archivePath, remove: () => fs.rm(directory, { recursive: true, force: true }) };
}
