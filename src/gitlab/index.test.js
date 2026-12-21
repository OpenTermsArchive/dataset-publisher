import { expect } from 'chai';
import config from 'config';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import nock from 'nock';

import { DATASET, TAG_NAME, writeArchive } from '../../test/fixtures.js';
import { captureLogs } from '../../test/logs.js';
import { CONFLICTING, PUBLISHED, UNPUBLISHED } from '../publicationStates.js';

import publish, { baseOptionsHttpReq, getPublicationState } from './index.js';

const { origin: API_ORIGIN, pathname: API_PATH } = new URL(config.get('@opentermsarchive/dataset-publisher.gitlab.apiBaseURL'));
const PROJECT_PATH = 'OpenTermsArchive/sandbox-versions';
const PROJECT_ID = 1;
const ARCHIVE_FILENAME = DATASET.filename;
const DIRECT_ASSET_URL = 'https://gitlab.example.test/download/42';
const TOKEN = 'token';
const AUTHENTICATED = { reqheaders: { authorization: `Bearer ${TOKEN}` } };
const RELEASE = { tag_name: TAG_NAME, assets: { links: [] } };
const PACKAGE_ID = 7;
const PACKAGE_FILE = { id: 42, file_name: ARCHIVE_FILENAME, file_sha256: DATASET.sha256 };
const OTHER_SHA256 = '0000000000000000000000000000000000000000000000000000000000000000';

describe('GitLab dataset publisher', () => {
  let previousToken;

  before(() => {
    previousToken = process.env.OTA_DATASET_PUBLISHER_GITLAB_TOKEN;
    process.env.OTA_DATASET_PUBLISHER_GITLAB_TOKEN = TOKEN;
  });

  after(() => {
    if (previousToken === undefined) {
      delete process.env.OTA_DATASET_PUBLISHER_GITLAB_TOKEN;
    } else {
      process.env.OTA_DATASET_PUBLISHER_GITLAB_TOKEN = previousToken;
    }
  });

  afterEach(nock.cleanAll);

  function mockProject() {
    nock(API_ORIGIN, AUTHENTICATED)
      .get(`${API_PATH}/projects/${encodeURIComponent(PROJECT_PATH)}`)
      .reply(200, { id: PROJECT_ID });
  }

  function mockRelease(release) {
    const scope = nock(API_ORIGIN, AUTHENTICATED).get(`${API_PATH}/projects/${PROJECT_ID}/releases/${TAG_NAME}`);

    return release ? scope.reply(200, release) : scope.reply(404, { message: '404 Not Found' });
  }

  function mockPackageFiles(packageFiles) { // Without files, the package does not exist
    nock(API_ORIGIN, AUTHENTICATED)
      .get(`${API_PATH}/projects/${PROJECT_ID}/packages`)
      .query({ package_type: 'generic', package_name: 'sandbox', package_version: TAG_NAME })
      .reply(200, packageFiles.length ? [{ id: 99, name: 'sandbox-other', version: TAG_NAME }, { id: PACKAGE_ID, name: 'sandbox', version: TAG_NAME }] : []); // GitLab matches the package name partially

    if (packageFiles.length) {
      nock(API_ORIGIN, AUTHENTICATED)
        .get(`${API_PATH}/projects/${PROJECT_ID}/packages/${PACKAGE_ID}/package_files`)
        .query({ per_page: '100' })
        .reply(200, [{ id: 41, file_name: 'other.zip', file_sha256: OTHER_SHA256 }, ...packageFiles ]);
    }
  }

  function mockReleaseCreation(status = 201, body = { commit: { id: 'sha' } }) {
    return nock(API_ORIGIN, AUTHENTICATED)
      .post(`${API_PATH}/projects/${PROJECT_ID}/releases`)
      .reply(status, body);
  }

  function mockPackageUpload(status = 201, body = { id: 42 }) {
    return nock(API_ORIGIN, AUTHENTICATED)
      .put(`${API_PATH}/projects/${PROJECT_ID}/packages/generic/sandbox/${TAG_NAME}/${ARCHIVE_FILENAME}`)
      .query({ status: 'default', select: 'package_file' })
      .reply(status, body);
  }

  function mockAssetLink(status = 201, body = { direct_asset_url: DIRECT_ASSET_URL }) {
    return nock(API_ORIGIN, AUTHENTICATED)
      .post(`${API_PATH}/projects/${PROJECT_ID}/releases/${TAG_NAME}/assets/links`, requestBody => requestBody.includes(`name="name"\r\n\r\n${ARCHIVE_FILENAME}\r\n`))
      .reply(status, body);
  }

  describe('#getPublicationState', () => {
    context('when the project cannot be read', () => {
      beforeEach(() => {
        nock(API_ORIGIN, AUTHENTICATED)
          .get(`${API_PATH}/projects/${encodeURIComponent(PROJECT_PATH)}`)
          .reply(401, { message: '401 Unauthorized' });
      });

      it('rejects instead of reporting the dataset as unpublished', async () => {
        await expect(getPublicationState(DATASET)).to.be.rejectedWith('401');
      });
    });

    context('when the project can be read', () => {
      beforeEach(mockProject);

      context('when the release does not exist', () => {
        beforeEach(() => mockRelease(null));

        it('returns unpublished', async () => {
          expect(await getPublicationState(DATASET)).to.equal(UNPUBLISHED);
        });
      });

      context('when the release exists without the archive', () => {
        beforeEach(() => mockRelease(RELEASE));

        it('returns unpublished', async () => {
          expect(await getPublicationState(DATASET)).to.equal(UNPUBLISHED);
        });
      });

      context('when the release links the archive', () => {
        beforeEach(() => mockRelease({ ...RELEASE, assets: { links: [{ name: ARCHIVE_FILENAME, direct_asset_url: DIRECT_ASSET_URL }] } }));

        context('and its package holds the archive', () => {
          beforeEach(() => mockPackageFiles([PACKAGE_FILE]));

          it('returns published', async () => {
            expect(await getPublicationState(DATASET)).to.equal(PUBLISHED);
          });
        });

        context('and its package holds only another archive under the same name, such as one generated earlier the same day', () => {
          beforeEach(() => mockPackageFiles([{ ...PACKAGE_FILE, file_sha256: OTHER_SHA256 }]));

          it('returns conflicting', async () => {
            expect(await getPublicationState(DATASET)).to.equal(CONFLICTING);
          });
        });

        context('and its package is not found', () => {
          beforeEach(() => mockPackageFiles([]));

          it('returns published, trusting the name of the link', async () => {
            expect(await getPublicationState(DATASET)).to.equal(PUBLISHED);
          });
        });
      });
    });
  });

  describe('#publish', () => {
    let archive;
    let logs;
    let releaseCreationScope;
    let packageUploadScope;
    let assetLinkScope;
    let result;

    beforeEach(async () => {
      logs = captureLogs();
      archive = await writeArchive();

      mockProject();

      releaseCreationScope = mockReleaseCreation();
      packageUploadScope = mockPackageUpload();
      assetLinkScope = mockAssetLink();
    });

    afterEach(() => archive.remove());
    afterEach(() => logs.stop());

    context('when the release does not exist', () => {
      beforeEach(async () => {
        mockRelease(null);
        mockPackageFiles([]);
        result = await publish({ archivePath: archive.archivePath, dataset: DATASET });
      });

      it('creates the release', () => {
        expect(releaseCreationScope.isDone()).to.be.true;
      });

      it('uploads the package under the archive file name', () => {
        expect(packageUploadScope.isDone()).to.be.true;
      });

      it('links the release asset under the archive file name', () => {
        expect(assetLinkScope.isDone()).to.be.true;
      });

      it('returns the direct asset URL', () => {
        expect(result).to.equal(DIRECT_ASSET_URL);
      });

      it('prefixes every log line with the platform name', () => {
        expect(logs.lines).to.not.be.empty;
        expect(logs.lines.filter(line => !line.includes(' [GitLab] '))).to.be.empty;
      });
    });

    context('when the release exists without the archive', () => {
      beforeEach(async () => {
        mockRelease(RELEASE);
        mockPackageFiles([]);
        result = await publish({ archivePath: archive.archivePath, dataset: DATASET });
      });

      it('does not create the release again', () => {
        expect(releaseCreationScope.isDone()).to.be.false;
      });

      it('links the release asset under the archive file name', () => {
        expect(assetLinkScope.isDone()).to.be.true;
      });
    });

    context('when a previous publication uploaded the package but could not link it to the release', () => {
      let reusedLinkScope;

      beforeEach(async () => {
        nock.removeInterceptor(assetLinkScope.interceptors[0]);
        reusedLinkScope = nock(API_ORIGIN, AUTHENTICATED)
          .post(`${API_PATH}/projects/${PROJECT_ID}/releases/${TAG_NAME}/assets/links`, requestBody => requestBody.includes(`/-/package_files/${PACKAGE_FILE.id}/download`))
          .reply(201, { direct_asset_url: DIRECT_ASSET_URL });
        mockRelease(RELEASE);
        mockPackageFiles([{ ...PACKAGE_FILE, file_sha256: OTHER_SHA256 }, PACKAGE_FILE ]);
        result = await publish({ archivePath: archive.archivePath, dataset: DATASET });
      });

      it('does not upload the package again', () => {
        expect(packageUploadScope.isDone()).to.be.false;
      });

      it('links the package file already uploaded', () => {
        expect(reusedLinkScope.isDone()).to.be.true;
      });
    });
  });

  describe('#publish when GitLab refuses a request', () => {
    let archive;

    beforeEach(async () => {
      archive = await writeArchive();
      mockProject();
      mockRelease(null);
    });

    afterEach(() => archive.remove());

    context('when the release cannot be created', () => {
      beforeEach(() => mockReleaseCreation(403, { message: '403 Forbidden' }));

      it('rejects with the response status', async () => {
        await expect(publish({ archivePath: archive.archivePath, dataset: DATASET })).to.be.rejectedWith('403');
      });
    });

    context('when the package cannot be uploaded', () => {
      let assetLinkScope;

      beforeEach(() => {
        mockReleaseCreation();
        mockPackageFiles([]);
        mockPackageUpload(403, { message: '403 Forbidden' });
        assetLinkScope = mockAssetLink();
      });

      it('rejects with the response status', async () => {
        await expect(publish({ archivePath: archive.archivePath, dataset: DATASET })).to.be.rejectedWith('403');
      });

      it('does not link a missing package to the release', async () => {
        await publish({ archivePath: archive.archivePath, dataset: DATASET }).catch(() => {});

        expect(assetLinkScope.isDone()).to.be.false;
      });
    });

    context('when the release asset cannot be linked', () => {
      beforeEach(() => {
        mockReleaseCreation();
        mockPackageFiles([]);
        mockPackageUpload();
        mockAssetLink(400, { message: 'Bad request' });
      });

      it('rejects with the response status', async () => {
        await expect(publish({ archivePath: archive.archivePath, dataset: DATASET })).to.be.rejectedWith('400');
      });
    });
  });

  describe('#baseOptionsHttpReq', () => {
    const PROXY_VARIABLES = [ 'HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy' ];
    const PROXY_URL = 'http://proxy.example.test:8080';
    let previousValues;

    beforeEach(() => {
      previousValues = Object.fromEntries(PROXY_VARIABLES.map(name => [ name, process.env[name] ]));
      PROXY_VARIABLES.forEach(name => delete process.env[name]);
    });

    afterEach(() => {
      PROXY_VARIABLES.forEach(name => {
        if (previousValues[name] === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = previousValues[name];
        }
      });
    });

    context('without any proxy', () => {
      it('does not set any agent', () => {
        expect(baseOptionsHttpReq('https://gitlab.example.test/api/v4').agent).to.be.undefined;
      });
    });

    context('with a lowercase HTTPS proxy', () => {
      it('reaches an HTTPS API through it', () => {
        process.env.https_proxy = PROXY_URL;

        expect(baseOptionsHttpReq('https://gitlab.example.test/api/v4').agent).to.be.an.instanceof(HttpsProxyAgent);
      });
    });

    context('with an HTTP proxy only', () => {
      it('reaches an HTTPS API by tunnelling through it', () => {
        process.env.HTTP_PROXY = PROXY_URL;

        expect(baseOptionsHttpReq('https://gitlab.example.test/api/v4').agent).to.be.an.instanceof(HttpsProxyAgent);
      });

      it('reaches an HTTP API through it', () => {
        process.env.HTTP_PROXY = PROXY_URL;

        expect(baseOptionsHttpReq('http://gitlab.example.test/api/v4').agent).to.be.an.instanceof(HttpProxyAgent);
      });
    });
  });
});
