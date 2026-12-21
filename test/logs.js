import winston from 'winston';

import logger from '../src/logger.js';

const MESSAGE = Symbol.for('message'); // Key under which winston stores the line built by the logger format

export function captureLogs() {
  const lines = [];
  const transport = new winston.Transport({
    log(info, callback) {
      lines.push(info[MESSAGE]);
      callback();
    },
  });
  const { level } = logger;

  logger.level = 'debug'; // Debug lines are captured too, as they are written on the console in development
  logger.add(transport);

  return {
    lines,
    stop() {
      logger.remove(transport);
      logger.level = level;
    },
  };
}
