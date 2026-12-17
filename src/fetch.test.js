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

  context('when the request fails for another reason', () => {
    it('rejects with the original error', async () => {
      nock(ORIGIN).get('/resource').replyWithError('socket hang up');

      await expect(fetch(`${ORIGIN}/resource`, { timeout: 1000 })).to.be.rejectedWith('socket hang up');
    });
  });
});
