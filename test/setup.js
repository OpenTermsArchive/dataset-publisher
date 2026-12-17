import { use } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import nock from 'nock';
import sinonChai from 'sinon-chai';

use(chaiAsPromised);
use(sinonChai);

nock.disableNetConnect(); // Every exchange with the publishing platforms and the Collection API is mocked, so a request reaching the network is a test error

process.env.OTA_DATASET_PUBLISHER_GITHUB_TOKEN ??= 'github-token'; // The platforms authenticate their requests with these tokens
process.env.OTA_DATASET_PUBLISHER_GITLAB_TOKEN ??= 'gitlab-token';
process.env.OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY ??= 'datagouv-api-key';
