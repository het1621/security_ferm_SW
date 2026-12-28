const winston = require('winston');
const path = require('path');
const fs = require('fs');
const { getCurrentCompanyId, getCurrentCompanySlug, getRequestId } = require('../tenancy/tenantContext');

const tenantContextFormat = winston.format((info) => {
  const companyId = getCurrentCompanyId();
  const companySlug = getCurrentCompanySlug();
  const requestId = getRequestId();
  if (companyId !== null && info.company_id === undefined) {
    info.company_id = companyId;
  }
  if (companySlug && info.company_slug === undefined) {
    info.company_slug = companySlug;
  }
  if (requestId && info.request_id === undefined) {
    info.request_id = requestId;
  }
  return info;
});

const isDev = process.env.NODE_ENV !== 'production';
const logDir = process.env.LOG_DIR || path.join(process.cwd(), 'logs');

// Ensure log directory exists
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

const DailyRotateFile = require('winston-daily-rotate-file');

const errorTransport = new DailyRotateFile({
  filename: path.join(logDir, 'error-%DATE%.log'),
  datePattern: 'YYYY-MM-DD',
  zippedArchive: true,
  maxSize: '20m',
  maxFiles: '14d',
  level: 'error'
});

const combinedTransport = new DailyRotateFile({
  filename: path.join(logDir, 'combined-%DATE%.log'),
  datePattern: 'YYYY-MM-DD',
  zippedArchive: true,
  maxSize: '20m',
  maxFiles: '14d'
});

const logger = winston.createLogger({
  level: isDev ? 'debug' : 'info',
  format: winston.format.combine(
    tenantContextFormat(),
    winston.format.timestamp({
      format: 'YYYY-MM-DD HH:mm:ss'
    }),
    winston.format.errors({ stack: true }),
    winston.format.splat(),
    winston.format.json()
  ),
  defaultMeta: { service: 'security-firm-api' },
  transports: [
    errorTransport,
    combinedTransport
  ],
});

// In development, log to the console with colorized output
if (isDev) {
  logger.add(new winston.transports.Console({
    format: winston.format.combine(
      winston.format.colorize(),
      winston.format.printf(({ level, message, timestamp, stack, company_id, request_id }) => {
        const tags = [];
        if (company_id !== undefined) tags.push(`cid=${company_id}`);
        if (request_id) tags.push(`rid=${request_id}`);
        const prefix = tags.length > 0 ? `[${tags.join(' ')}] ` : '';
        if (stack) {
          return `${timestamp} ${level}: ${prefix}${message}\n${stack}`;
        }
        return `${timestamp} ${level}: ${prefix}${message}`;
      })
    )
  }));
}

module.exports = logger;
