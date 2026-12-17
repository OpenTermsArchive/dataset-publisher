import nodeFetch from 'node-fetch';

export const REQUEST_TIMEOUT = 60 * 1000;
export const TRANSFER_TIMEOUT = 2 * 60 * 60 * 1000; // For the requests that carry the archive, which may weigh gigabytes

export default async function fetch(url, { timeout = REQUEST_TIMEOUT, ...options } = {}) { // node-fetch has no timeout of its own, so a connection left hanging would block the publication, and every following check with it
  try {
    return await nodeFetch(url, { ...options, signal: AbortSignal.timeout(timeout) }); // The signal also interrupts the reading of the response body
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error(`${options.method || 'GET'} ${url} did not complete within ${timeout / 1000} seconds`);
    }

    throw error;
  }
}
