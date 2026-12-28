const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');

describe('Re-audit Follow-up Security & SaaS Fixes', () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    jest.resetModules();
  });

  test('csrfMiddleware enforces double-submit token for cookie-authenticated mutations only', () => {
    const { csrfMiddleware } = require('../../src/middleware/csrf');
    const makeRes = () => ({
      statusCode: 200,
      body: null,
      cookies: {},
      cookie(name, val) { this.cookies[name] = val; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    });

    // Safe GET with auth cookie lazily issues csrfToken cookie
    const getRes = makeRes();
    const getNext = jest.fn();
    csrfMiddleware({ method: 'GET', cookies: { token: 'jwt' }, originalUrl: '/api/employees', get: () => undefined }, getRes, getNext);
    expect(getNext).toHaveBeenCalled();
    expect(getRes.cookies.csrfToken).toMatch(/^[0-9a-f]{64}$/);

    // Mutation without auth cookie passes (e.g., webhook / Bearer API test)
    const noCookieNext = jest.fn();
    csrfMiddleware({ method: 'POST', cookies: {}, originalUrl: '/api/employees', get: () => undefined }, makeRes(), noCookieNext);
    expect(noCookieNext).toHaveBeenCalled();

    // Mutation with auth cookie and missing X-CSRF-Token -> 403
    const badRes = makeRes();
    const badNext = jest.fn();
    csrfMiddleware({ method: 'POST', cookies: { token: 'jwt', csrfToken: 'abc123' }, originalUrl: '/api/employees', get: () => undefined }, badRes, badNext);
    expect(badRes.statusCode).toBe(403);
    expect(badRes.body.errorCode).toBe('CSRF_TOKEN_INVALID');
    expect(badNext).not.toHaveBeenCalled();

    // Mutation with auth cookie and matching X-CSRF-Token -> allowed
    const goodNext = jest.fn();
    csrfMiddleware({ method: 'POST', cookies: { token: 'jwt', csrfToken: 'abc123' }, originalUrl: '/api/employees', get: (h) => (h.toLowerCase() === 'x-csrf-token' ? 'abc123' : undefined) }, makeRes(), goodNext);
    expect(goodNext).toHaveBeenCalled();

    // Public webhook / login exempted even if stale cookie exists
    const hookNext = jest.fn();
    csrfMiddleware({ method: 'POST', cookies: { token: 'jwt' }, originalUrl: '/api/billing/webhook', get: () => undefined }, makeRes(), hookNext);
    expect(hookNext).toHaveBeenCalled();
  });

  test('startupSecurityCheck validates effective MASTER_DB, TENANT_DB, and PROVISIONER_DB credentials in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.MULTI_TENANT = 'true';
    process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.BASE_DOMAIN = 'app.example.in';
    process.env.MASTER_DB_NAME = 'saas_master';
    process.env.DB_NAME = 'unused_default';
    process.env.DB_USER = 'security_app';
    process.env.DB_PASSWORD = 'StrongDefaultPassword!';
    process.env.ALLOWED_ORIGINS = 'https://app.example.in';
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

    // Overriding TENANT_DB_USER to root must fail closed even though DB_USER is safe
    process.env.TENANT_DB_USER = 'root';
    process.env.TENANT_DB_PASSWORD = 'TenantPassword!';
    let { runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck');
    expect(runStartupSecurityCheck()).toBe(false);

    // Empty MASTER_DB_PASSWORD override must fail closed
    jest.resetModules();
    process.env.TENANT_DB_USER = 'saas_tenant_app';
    process.env.MASTER_DB_USER = 'saas_master_app';
    process.env.MASTER_DB_PASSWORD = '';
    ({ runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck'));
    expect(runStartupSecurityCheck()).toBe(false);

    // Root PROVISIONER_DB_USER must fail closed
    jest.resetModules();
    process.env.MASTER_DB_PASSWORD = 'StrongMasterPassword!';
    process.env.PROVISIONER_DB_USER = 'root';
    process.env.PROVISIONER_DB_PASSWORD = 'StrongProvPassword!';
    ({ runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck'));
    expect(runStartupSecurityCheck()).toBe(false);

    // Three distinct least-privilege accounts with passwords pass
    jest.resetModules();
    process.env.PROVISIONER_DB_USER = 'saas_provisioner';
    ({ runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck'));
    expect(runStartupSecurityCheck()).toBe(true);
  });

  test('getProvisionerDbCredentials never falls back to TENANT_DB_USER', () => {
    process.env.TENANT_DB_USER = 'tenant_dml_only';
    process.env.TENANT_DB_PASSWORD = 'tenant_password';
    process.env.DB_USER = 'fallback_prov';
    process.env.DB_PASSWORD = 'fallback_password';
    delete process.env.PROVISIONER_DB_USER;
    delete process.env.PROVISIONER_DB_PASSWORD;

    const { getProvisionerDbCredentials } = require('../../src/database/multiTenantMigrator');
    const creds = getProvisionerDbCredentials();
    expect(creds.user).toBe('fallback_prov');
    expect(creds.password).toBe('fallback_password');
  });

  test('pending_verification is excluded from SERVABLE_STATUSES and rejected by buildTenantContext', async () => {
    const { SERVABLE_STATUSES, buildTenantContext } = require('../../src/tenancy/tenantPoolManager');
    expect(SERVABLE_STATUSES.has('pending_verification')).toBe(false);
    await expect(
      buildTenantContext({
        id: 99,
        slug: 'unverified-co',
        name: 'Unverified Co',
        db_name: 'sf_t_99_unverified',
        status: 'pending_verification',
        plan_id: 'trial',
      })
    ).rejects.toMatchObject({ statusCode: 403, errorCode: 'TENANT_UNAVAILABLE' });
  });

  test('decryptEnvelopeBackupToFile streams cleanly and deletes temp SQL file on GCM tamper failure', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-reaudit-bak-'));
    const encPath = path.join(tmpDir, 'backup.enc');
    const outPath = path.join(tmpDir, 'out.sql');
    const badOutPath = path.join(tmpDir, 'tampered.sql');
    const key = crypto.randomBytes(32);
    const sql = 'CREATE TABLE t (id INT PRIMARY KEY);\nINSERT INTO t VALUES (42);\n';

    try {
      const {
        writeEnvelopeEncryptedFile,
        decryptEnvelopeBackupToFile,
      } = require('../../src/services/backupService');

      await writeEnvelopeEncryptedFile(Readable.from([sql]), encPath, { database: 'demo_db' }, key);
      const { header } = await decryptEnvelopeBackupToFile(encPath, outPath, key);
      expect(header.database).toBe('demo_db');
      expect(fs.readFileSync(outPath, 'utf8')).toBe(sql);

      // Tamper final byte and ensure temp file is deleted
      const buf = fs.readFileSync(encPath);
      buf[buf.length - 1] ^= 0x0f;
      fs.writeFileSync(encPath, buf);
      await expect(decryptEnvelopeBackupToFile(encPath, badOutPath, key)).rejects.toThrow();
      expect(fs.existsSync(badOutPath)).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('projectEmployeePii masks encrypted PII by default and decrypts only when reveal=true', () => {
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    const { encryptField, projectEmployeePii } = require('../../src/utils/fieldEncryption');

    const row = {
      id: 1,
      aadhar_number: encryptField('123456789012'),
      pan_number: encryptField('ABCDE1234F'),
      bank_account_number: encryptField('999888777666'),
      aadhar_hash: 'secret_hash',
    };

    const masked = projectEmployeePii(row, { reveal: false });
    expect(masked.aadhar_number).toBe('XXXX-XXXX-9012');
    expect(masked.pan_number).toBe('XXXXX234F');
    expect(masked.bank_account_number).toBe('XXXXX7666');
    expect(masked.aadhar_hash).toBeUndefined();

    const revealed = projectEmployeePii(row, { reveal: true });
    expect(revealed.aadhar_number).toBe('123456789012');
    expect(revealed.pan_number).toBe('ABCDE1234F');
    expect(revealed.bank_account_number).toBe('999888777666');
  });

  test('recurringInvoiceService._calculateBillingEnd avoids UTC timezone off-by-one shifts', () => {
    const recurring = require('../../src/services/invoicing/recurringInvoices');
    expect(recurring._calculateBillingEnd('2025-01-01', 'monthly')).toBe('2025-01-31');
    expect(recurring._calculateBillingEnd('2024-02-01', 'monthly')).toBe('2024-02-29');
    expect(recurring._calculateBillingEnd('2025-02-01', 'monthly')).toBe('2025-02-28');
    expect(recurring._calculateBillingEnd('2025-04-01', 'quarterly')).toBe('2025-06-30');
    expect(recurring._calculateBillingEnd('2025-01-01', 'weekly')).toBe('2025-01-07');
  });

  test('startupSecurityCheck rejects .env.example JWT placeholder and malformed/repeating encryption keys in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.DB_NAME = 'prod_db';
    process.env.DB_USER = 'security_app';
    process.env.DB_PASSWORD = 'StrongRealPassword987!';
    process.env.ALLOWED_ORIGINS = 'https://app.example.in';
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

    // Exact .env.example JWT placeholder must fail closed
    process.env.JWT_SECRET = 'your-secret-key-here-change-in-production';
    let { runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck');
    expect(runStartupSecurityCheck()).toBe(false);

    // Valid JWT but malformed DATA_ENCRYPTION_KEY must fail closed
    jest.resetModules();
    process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.DATA_ENCRYPTION_KEY = 'replace-with-64-hex-chars';
    ({ runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck'));
    expect(runStartupSecurityCheck()).toBe(false);

    // Wrong-length encryption key must fail closed
    jest.resetModules();
    process.env.DATA_ENCRYPTION_KEY = 'abcd1234';
    ({ runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck'));
    expect(runStartupSecurityCheck()).toBe(false);

    // Repeating low-entropy key must fail closed
    jest.resetModules();
    process.env.DATA_ENCRYPTION_KEY = 'aa'.repeat(32);
    ({ runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck'));
    expect(runStartupSecurityCheck()).toBe(false);

    // Valid random 32-byte hex keys + random JWT pass
    jest.resetModules();
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    ({ runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck'));
    expect(runStartupSecurityCheck()).toBe(true);
  });

  test('tenantResolverMiddleware exempts /api/saas/verify-email/ from pending-tenant 403 block', async () => {
    process.env.MULTI_TENANT = 'true';
    process.env.BASE_DOMAIN = 'app.example.in';
    const { tenantResolverMiddleware } = require('../../src/middleware/tenantResolver');
    const next = jest.fn();
    const res = { status: jest.fn(() => res), json: jest.fn() };
    await tenantResolverMiddleware(
      { path: '/api/saas/verify-email/abcdef1234567890', hostname: 'pending.app.example.in', headers: {} },
      res,
      next
    );
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('getNextMonthBillingPeriod computes exact UTC upcoming calendar month boundaries', () => {
    const { getNextMonthBillingPeriod } = require('../../src/utils/scheduledJobs');
    expect(getNextMonthBillingPeriod(new Date('2026-01-01T00:01:00Z'))).toEqual({
      invoiceDate: '2026-01-01',
      dueDate: '2026-01-16',
      billingStart: '2026-02-01',
      billingEnd: '2026-02-28',
    });
    expect(getNextMonthBillingPeriod(new Date('2024-01-01T00:01:00Z'))).toEqual({
      invoiceDate: '2024-01-01',
      dueDate: '2024-01-16',
      billingStart: '2024-02-01',
      billingEnd: '2024-02-29',
    });
  });
});
