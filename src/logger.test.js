import { expect } from 'chai';

import { captureLogs } from '../test/logs.js';

import { createPlatformLogger, formatMessage } from './logger.js';

describe('Logger', () => {
  describe('#formatMessage', () => {
    context('when the message comes from a platform', () => {
      it('prefixes the message with the platform name', () => {
        expect(formatMessage({ message: 'Uploading release asset…', platform: 'GitHub' })).to.equal('[GitHub] Uploading release asset…');
      });
    });

    context('when the message comes from no platform', () => {
      it('returns the message unchanged', () => {
        expect(formatMessage({ message: 'Downloading dataset…' })).to.equal('Downloading dataset…');
      });
    });
  });

  describe('#createPlatformLogger', () => {
    const platformLogger = createPlatformLogger('data.gouv.fr');
    let logs;

    beforeEach(() => {
      logs = captureLogs();
    });

    afterEach(() => logs.stop());

    [ 'debug', 'info', 'warn', 'error' ].forEach(level => {
      it(`prefixes ${level} lines with the platform name`, () => {
        platformLogger[level]('Dataset metadata updated successfully');

        expect(logs.lines).to.have.lengthOf(1);
        expect(logs.lines[0]).to.match(/ \[data\.gouv\.fr\] Dataset metadata updated successfully$/);
      });
    });

    it('keeps the details given after the message', () => {
      platformLogger.error('Failed to create release:', new Error('Bad credentials'));

      expect(logs.lines[0]).to.include('[data.gouv.fr] Failed to create release: Bad credentials');
    });
  });
});
