import http from 'http';
import { Writable } from 'stream';
import { pipeline } from 'stream/promises';

import { expect } from 'chai';
import nock from 'nock';

import fetch from './fetch.js';

const ORIGIN = 'https://platform.example.test';

describe('fetch', () => {
  afterEach(nock.cleanAll);

  context('when the server answers in time', () => {
    it('resolves to the response, whatever its status', async () => {
      nock(ORIGIN).get('/resource').reply(404, { message: 'Not Found' });

      const response = await fetch(`${ORIGIN}/resource`, { timeout: 1000 });

      expect(response.status).to.equal(404);
    });
  });

  context('when the server does not answer in time', () => {
    it('rejects with the request and the delay', async () => {
      nock(ORIGIN).put('/resource').delay(1000).reply(200, {});

      await expect(fetch(`${ORIGIN}/resource`, { method: 'PUT', timeout: 50 })).to.be.rejectedWith(`PUT ${ORIGIN}/resource did not complete within 0.05 seconds`);
    });
  });

  context('when the server does not send the whole response in time', () => {
    let server;
    let url;

    before(async () => { // nock delays the headers along with the body, so a server sends them first
      server = http.createServer((request, response) => {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.flushHeaders();
        setTimeout(() => response.end('{}'), 1000);
      });
      await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
      url = `http://127.0.0.1:${server.address().port}/resource`;
      nock.enableNetConnect('127.0.0.1');
    });

    after(() => {
      nock.disableNetConnect();
      server.closeAllConnections();
      server.close();
    });

    it('rejects with the request and the delay', async () => {
      const response = await fetch(url, { timeout: 200 });

      await expect(response.json()).to.be.rejectedWith(`GET ${url} did not complete within 0.2 seconds`);
    });

    it('rejects the reading of the body stream with the request and the delay', async () => {
      const response = await fetch(url, { timeout: 200 });

      await expect(pipeline(response.body, new Writable({ write: (chunk, encoding, callback) => callback() }))).to.be.rejectedWith(`GET ${url} did not complete within 0.2 seconds`);
    });
  });

  context('when the request fails for another reason', () => {
    it('rejects with the original error', async () => {
      nock(ORIGIN).get('/resource').replyWithError('socket hang up');

      await expect(fetch(`${ORIGIN}/resource`, { timeout: 1000 })).to.be.rejectedWith('socket hang up');
    });
  });
});
