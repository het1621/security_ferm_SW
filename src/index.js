require('dotenv').config();
const { runStartupSecurityCheck } = require('./utils/startupSecurityCheck');
const startupOk = runStartupSecurityCheck();
if (!startupOk) {
  process.exit(1);
}
const express = require('express');
const logger = require('./utils/logger');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createLogger } = require('./utils/secureLogger');
const cookieParser = require('cookie-parser');
const fs = require('fs');
const path = require('path');
const { getPublicAssetsRoot, ensureDir } = require('./utils/fileStorage');

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const isProduction = process.env.NODE_ENV === 'production';

// Trust first reverse proxy (Nginx/Caddy/ALB) so secure cookies & rate limits see real client IP
if (isProduction || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}

// Explicit origin allowlist from env; dev allows local frontend/API origins only
function getAllowedOrigins() {
  const configured = (process.env.ALLOWED_ORIGINS || process.env.FRONTEND_URL || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (configured.length > 0) {
    return new Set(configured);
  }
  if (!isProduction) {
    return new Set([
      `http://localhost:${PORT}`,
      `http://127.0.0.1:${PORT}`,
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ]);
  }
  return new Set();
}

const allowedOrigins = getAllowedOrigins();

// Security middleware with Content Security Policy
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", ...Array.from(allowedOrigins)],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: isProduction ? [] : null,
      },
    },
  })
);

app.use(cors({
  origin: function (origin, callback) {
    if (!origin) return callback(null, true); // Same-origin or non-browser client
    const normalized = origin.replace(/\/+$/, '');
    if (allowedOrigins.has(normalized)) return callback(null, true);
    logger.warn(`CORS blocked origin: ${origin}`);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'Idempotency-Key', 'X-Request-Id'],
  maxAge: 86400
}));
app.use(cookieParser());

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500
});

// Stricter limits for sensitive operations
const strictLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15
});

app.use('/api/payroll', strictLimiter);
app.use('/api/invoices', strictLimiter);
app.use('/api/bank-reconciliation', strictLimiter);
app.use('/api/', limiter);

// Explicit 404 for legacy /uploads path so it never falls through to the SPA index.html
app.use('/uploads', (req, res) => {
  res.status(404).json({ success: false, message: 'Not found' });
});

// Only non-sensitive public branding assets (e.g., company logos) are served statically.
// Private documents (employee files, expense receipts, imports) live outside the web root
// and are served solely through authenticated, audited download endpoints.
const publicAssetsDir = ensureDir(getPublicAssetsRoot());
app.use('/public-assets', express.static(publicAssetsDir, {
  dotfiles: 'deny',
  index: false,
  setHeaders: (res) => {
    res.set('X-Content-Type-Options', 'nosniff');
  }
}));

// Body parsing (preserve raw bytes for HMAC webhook signature verification)
app.use(express.json({
  limit: '10mb',
  verify: (req, res, buf) => {
    if (req.originalUrl && req.originalUrl.startsWith('/api/billing/webhook')) {
      req.rawBody = buf;
    }
  },
}));
app.use(express.urlencoded({ extended: true }));

// Global Request Timeout (15 seconds)
const timeout = require('connect-timeout');
app.use(timeout('15s'));

// Middleware to halt on timeout
function haltOnTimedout(req, res, next) {
  if (!req.timedout) next();
}
app.use(haltOnTimedout);

// Middleware to disable timeout for heavy routes
function extendTimeout(req, res, next) {
  if (req.clearTimeout) req.clearTimeout();
  next();
}

// Logging — secure logger assigns request ID and redacts sensitive fields
app.use(createLogger());

// Tenant resolution — resolves subdomain or verified custom domain in SaaS mode
const { tenantResolverMiddleware } = require('./middleware/tenantResolver');
app.use(tenantResolverMiddleware);

// Double-submit CSRF validation for cookie-authenticated mutating requests
const { csrfMiddleware } = require('./middleware/csrf');
app.use(csrfMiddleware);

// Routes
const authRoutes = require('./routes/auth');
const employeesRoutes = require('./routes/employees');
const clientsRoutes = require('./routes/clients');
const attendanceRoutes = require('./routes/attendance');
const payrollRoutes = require('./routes/payroll');
const invoicesRoutes = require('./routes/invoices');
const expensesRoutes = require('./routes/expenses');
const settingsRoutes = require('./routes/settings');
const reportsRoutes = require('./routes/reports');
const dashboardRoutes = require('./routes/dashboard');
const ledgerRoutes = require('./routes/ledger');
const vendorsRoutes = require('./routes/vendors');
const { startBackupJob } = require('./utils/backupJob');
const { initCronJobs } = require('./services/cronService');

// Mount Routes
app.use('/api/saas', require('./routes/signup'));
app.use('/api/billing', require('./routes/billing'));
app.use('/api/auth', authRoutes);
app.use('/api/employees', employeesRoutes);
app.use('/api/clients', clientsRoutes);
app.use('/api/attendance', attendanceRoutes);
// Payroll and Invoices can be heavy, extend timeout
app.use('/api/payroll', extendTimeout, payrollRoutes);
app.use('/api/invoices', extendTimeout, invoicesRoutes);
app.use('/api/reports', extendTimeout, reportsRoutes);
app.use('/api/expenses', expensesRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/ledger', ledgerRoutes);
app.use('/api/vendors', vendorsRoutes);
app.use('/api/recurring-expenses', require('./routes/recurring_expenses'));
app.use('/api/errors', require('./routes/errors'));
app.use('/api/statements', require('./routes/statements'));
app.use('/api/pl-account', require('./routes/pl-account'));
app.use('/api/vouchers', require('./routes/vouchers'));
app.use('/api/bank-accounts', require('./routes/bank-accounts'));
app.use('/api/balance-sheet', require('./routes/balance-sheet'));
app.use('/api/bank-reconciliation', require('./routes/bank-reconciliation'));
app.use('/api/recurring-invoices', require('./routes/recurring-invoices'));
app.use('/api/salary-structures', require('./routes/salary-structures'));
app.use('/api/salary-slips', require('./routes/salary-slips'));
app.use('/api/tax', require('./routes/tax'));
app.use('/api/pf-gratuity', require('./routes/pf-gratuity'));
app.use('/api/gst', require('./routes/gst-compliance'));
app.use('/api/financial-reports', require('./routes/financial-reports'));
app.use('/api/workflows', require('./routes/workflows'));
app.use('/api/backups', require('./routes/backups'));
app.use('/api/dpdp', require('./routes/dpdp'));
app.use('/api/audit-logs', require('./routes/audit-logs'));
app.use('/api/budgets', require('./routes/budgets'));

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), version: '1.0.0' });
});

const { startScheduledJobs } = require('./utils/scheduledJobs');

// Global error handler — never leak stack traces in production
const globalErrorHandler = require('./middleware/globalErrorHandler');
app.use(globalErrorHandler);

// Serve React frontend
app.use(express.static(path.join(__dirname, '..', 'frontend-dist')));

// Catch-all route for React SPA, except API routes
app.use((req, res) => {
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(404).json({ success: false, message: 'Route not found' });
  }
  res.sendFile(path.join(__dirname, '..', 'frontend-dist', 'index.html'));
});

let server;

// Initialize scheduled cron jobs and HTTP server only when not in test environment
if (process.env.NODE_ENV !== 'test') {
  const { isMultiTenantEnabled } = require('./tenancy/tenantContext');

  const startServer = async () => {
    if (isMultiTenantEnabled()) {
      const { initMasterDB } = require('./database/masterConnection');
      await initMasterDB();
      logger.info(`Multi-tenant SaaS mode active (master DB: ${process.env.MASTER_DB_NAME || 'saas_master'})`);
    } else {
      const { initDB } = require('./database/connection');
      await initDB();
      logger.info(`Single-tenant mode active (DB: ${process.env.DB_HOST}:${process.env.DB_PORT || 3306}/${process.env.DB_NAME})`);
    }

    startScheduledJobs();
    startBackupJob();
    initCronJobs();

    server = app.listen(PORT, HOST, () => {
      logger.info(`Security Firm Server listening on http://${HOST}:${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
  };

  startServer().catch((err) => {
    logger.error('❌ Failed to start server — database connection error:', err.message);
    logger.error('   Check your MySQL credentials in .env or the app settings.');
    process.exit(1);
  });
}

// Graceful Shutdown
const gracefulShutdown = async (signal) => {
  logger.info(`\n${signal} signal received: closing HTTP server`);
  if (server) {
    server.close(async () => {
      logger.info('HTTP server closed.');
      try {
        const { pool } = require('./database/connection');
        if (pool) {
          await pool.end();
          logger.info('MySQL pool closed.');
        }
        const { closeAllPools } = require('./tenancy/tenantPoolManager');
        await closeAllPools();
        const { closeMasterPool } = require('./database/masterConnection');
        await closeMasterPool();
      } catch (err) {
        logger.error('Error closing MySQL pool:', err.message);
      }
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

module.exports = app;
