import { execFile } from 'child_process';
import http from 'http';
import net from 'net';
import { fileURLToPath } from 'url';

const COMMAND_PATH = fileURLToPath(new URL('../bin/ota-dataset-publisher-publish.js', import.meta.url));
const PLATFORM_VARIABLES = [ 'OTA_DATASET_PUBLISHER_GITHUB_TOKEN', 'OTA_DATASET_PUBLISHER_GITLAB_TOKEN', 'OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY' ];

export function runCommand({ args = [], environment = {}, configuration = {} } = {}) { // The configuration is frozen once read, so each one is given to a separate process
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !PLATFORM_VARIABLES.includes(name)));

  return new Promise(resolve => {
    execFile(process.execPath, [ COMMAND_PATH, ...args ], {
      env: {
        ...inherited,
        ...environment,
        NODE_ENV: 'production', // The console of the logger is silent in the test environment
        NODE_CONFIG_ENV: 'test', // Reads the test configuration nonetheless
        NODE_CONFIG: JSON.stringify({ '@opentermsarchive/dataset-publisher': configuration }),
      },
      timeout: 10000,
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

export async function startCollectionApi({ engineVersion }) { // Answers with the given engine version, and fails to serve the latest dataset
  const server = http.createServer((request, response) => {
    if (request.url.endsWith('/metadata')) {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ engineVersion }));

      return;
    }

    response.writeHead(500).end();
  });

  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });

  return { url: `http://127.0.0.1:${server.address().port}/collection-api/v1`, close: () => new Promise(resolve => { server.close(resolve); }) };
}

export async function startSmtpServer() { // Counts the connections of the mail transport, then turns them down, as reading the mail would take a TLS certificate
  const server = net.createServer(socket => {
    smtp.connections++;
    socket.write('220 smtp.example.test ESMTP\r\n');
    socket.once('data', () => socket.end('421 Service not available\r\n'));
  });
  const smtp = { connections: 0 };

  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });

  return Object.assign(smtp, {
    configuration: {
      sendMailOnError: { to: 'admin@example.test', from: 'publisher@example.test' },
      smtp: { host: '127.0.0.1', port: server.address().port, username: 'publisher' },
    },
    close: () => new Promise(resolve => { server.close(resolve); }),
  });
}
