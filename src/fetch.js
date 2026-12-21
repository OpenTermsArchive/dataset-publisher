import nodeFetch from 'node-fetch';

export const REQUEST_TIMEOUT = 60 * 1000;
export const TRANSFER_TIMEOUT = 2 * 60 * 60 * 1000; // For the requests that carry the archive, which may weigh gigabytes

const BODY_READERS = [ 'arrayBuffer', 'blob', 'formData', 'json', 'text' ];

export default async function fetch(url, { timeout = REQUEST_TIMEOUT, ...options } = {}) { // node-fetch has no timeout of its own, so a connection left hanging would block the publication, and every following check with it
  const timeoutMessage = `${options.method || 'GET'} ${url} did not complete within ${timeout / 1000} seconds`;
  let response;

  try {
    response = await nodeFetch(url, { ...options, signal: AbortSignal.timeout(timeout) }); // The signal also interrupts the reading of the response body
  } catch (error) {
    throw describeTimeout(error, timeoutMessage);
  }

  BODY_READERS.forEach(reader => { // An interrupted reading of the body rejects with an abort error naming neither the request nor the delay
    const read = response[reader].bind(response);

    response[reader] = async () => {
      try {
        return await read();
      } catch (error) {
        throw describeTimeout(error, timeoutMessage);
      }
    };
  });

  response.body?.on('error', error => { // The consumers of the body stream, such as the download of the archive, receive this same error object
    if (error.name === 'AbortError') {
      error.message = timeoutMessage;
    }
  });

  return response;
}

function describeTimeout(error, timeoutMessage) {
  return error.name === 'AbortError' ? new Error(timeoutMessage) : error;
}
