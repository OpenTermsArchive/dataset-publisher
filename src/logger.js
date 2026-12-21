import os from 'os';

import config from 'config';
import winston from 'winston';
import 'winston-mail';

const { combine, timestamp, printf, colorize } = winston.format;

export function formatMessage({ message, platform }) {
  return platform ? `[${platform}] ${message}` : message;
}

const logger = winston.createLogger({
  format: combine(
    colorize(),
    timestamp({ format: 'YYYY-MM-DDTHH:mm:ssZ' }),
    printf(({ level, message, platform, timestamp }) => {
      const timestampPrefix = config.get('@opentermsarchive/dataset-publisher.logger.timestampPrefix') ? `${timestamp} ` : '';

      return `${timestampPrefix}${level.padEnd(15)} ${formatMessage({ message, platform })}`;
    }),
  ),
  transports: [new winston.transports.Console({ silent: process.env.NODE_ENV === 'test', handleRejections: true })],
  exitOnError: false,
});

if (config.get('@opentermsarchive/dataset-publisher.logger.sendMailOnError')) {
  if (process.env.OTA_DATASET_PUBLISHER_SMTP_PASSWORD === undefined) {
    logger.warn('Environment variable "OTA_DATASET_PUBLISHER_SMTP_PASSWORD" was not found; log emails cannot be sent');
  } else {
    logger.add(new winston.transports.Mail({
      to: config.get('@opentermsarchive/dataset-publisher.logger.sendMailOnError.to'),
      from: config.get('@opentermsarchive/dataset-publisher.logger.sendMailOnError.from'),
      host: config.get('@opentermsarchive/dataset-publisher.logger.smtp.host'),
      port: config.get('@opentermsarchive/dataset-publisher.logger.smtp.port'),
      username: config.get('@opentermsarchive/dataset-publisher.logger.smtp.username'),
      password: process.env.OTA_DATASET_PUBLISHER_SMTP_PASSWORD,
      tls: true,
      timeout: 30 * 1000,
      level: 'error',
      subject: `[OTA] [Dataset Publisher] Error — ${os.hostname()}`,
      formatter: formatMessage, // The subject is shared by all errors, so the body names the platform that failed
      handleRejections: true,
    }));
    logger.on('error', error => logger.warn(`An error email could not be sent: ${error.message}`)); // Without a listener, the failure of the mail transport would crash the publisher; logged as a warning, which is not sent by email
  }
}

export function createPlatformLogger(platform) {
  return logger.child({ platform }); // Lines written by this logger carry the platform name, which the formats put before the message
}

export default logger;
