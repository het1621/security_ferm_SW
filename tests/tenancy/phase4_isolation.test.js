const path = require('path');
const jwt = require('jsonwebtoken');

describe('Phase 4 Multi-Tenancy Isolation', () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    jest.resetModules();
  });

  test('assertValidDbName rejects SQL injection and malformed identifiers', () => {
    const { assertValidDbName } = require('../../src/tenancy/tenantContext');
    expect(assertValidDbName('tenant_acme_db')).toBe('tenant_acme_db');
    expect(() => assertValidDbName('acme; DROP TABLE users;--')).toThrow(/Invalid tenant database name/);
    expect(() => assertValidDbName('123bad')).toThrow(/Invalid tenant database name/);
    expect(() => assertValidDbName('UPPERCASE_DB')).toThrow(/Invalid tenant database name/);
    expect(() => assertValidDbName('ab')).toThrow(/Invalid tenant database name/);
    expect(() => assertValidDbName('../etc/passwd')).toThrow(/Invalid tenant database name/);
  });

  test('extractSubdomain resolves valid tenant subdomains and rejects reserved/nested hosts', () => {
    const { extractSubdomain } = require('../../src/middleware/tenantResolver');
    expect(extractSubdomain('acme.saas.example.com', 'saas.example.com')).toBe('acme');
    expect(extractSubdomain('shield-sec.saas.example.com:443', 'saas.example.com')).toBe('shield-sec');
    expect(extractSubdomain('www.saas.example.com', 'saas.example.com')).toBeNull();
    expect(extractSubdomain('api.saas.example.com', 'saas.example.com')).toBeNull();
    expect(extractSubdomain('a.b.saas.example.com', 'saas.example.com')).toBeNull();
    expect(extractSubdomain('saas.example.com', 'saas.example.com')).toBeNull();
    expect(extractSubdomain('acme.evil.example.com', 'saas.example.com')).toBeNull();
  });

  test('connection.js fails closed in multi-tenant mode when outside tenant context', async () => {
    process.env.MULTI_TENANT = 'true';
    const { query, withTransaction } = require('../../src/database/connection');
    await expect(query('SELECT 1')).rejects.toThrow(/Tenant database context is required/i);
    await expect(withTransaction(async () => {})).rejects.toThrow(/Tenant database context is required/i);
  });

  test('fileStorage scopes private and public directories strictly per company_id', () => {
    process.env.MULTI_TENANT = 'true';
    process.env.PRIVATE_UPLOAD_DIR = path.join(process.cwd(), 'tmp-test-private');
    process.env.PUBLIC_ASSETS_DIR = path.join(process.cwd(), 'tmp-test-public');
    const { runWithTenant } = require('../../src/tenancy/tenantContext');
    const { getTenantPrivateDir, getTenantPublicDir } = require('../../src/utils/fileStorage');

    expect(() => getTenantPrivateDir('employee-docs')).toThrow(/Tenant context is required/i);

    const fakePool = { query: jest.fn() };
    const dirA = runWithTenant({ companyId: 101, companySlug: 'alpha', dbName: 'tenant_alpha', pool: fakePool }, () =>
      getTenantPrivateDir('employee-docs')
    );
    const dirB = runWithTenant({ companyId: 202, companySlug: 'beta', dbName: 'tenant_beta', pool: fakePool }, () =>
      getTenantPrivateDir('employee-docs')
    );
    const logoA = runWithTenant({ companyId: 101, companySlug: 'alpha', dbName: 'tenant_alpha', pool: fakePool }, () =>
      getTenantPublicDir('logos')
    );

    expect(dirA).toContain(`company_101${path.sep}employee-docs`);
    expect(dirB).toContain(`company_202${path.sep}employee-docs`);
    expect(dirA).not.toBe(dirB);
    expect(logoA).toContain(`company_101${path.sep}logos`);
  });

  test('backupService isolates backup folders per tenant and refuses unscoped access in SaaS mode', () => {
    process.env.MULTI_TENANT = 'true';
    process.env.BACKUPS_DIR = path.join(process.cwd(), 'tmp-test-backups');
    const { runWithTenant } = require('../../src/tenancy/tenantContext');
    const { getBackupsDir } = require('../../src/services/backupService');
    const fs = require('fs');

    try {
      expect(() => getBackupsDir()).toThrow(/Tenant context is required/i);
      const fakePool = { query: jest.fn() };
      const bA = runWithTenant({ companyId: 11, companySlug: 't11', dbName: 'tenant_eleven', pool: fakePool }, () =>
        getBackupsDir()
      );
      const bB = runWithTenant({ companyId: 22, companySlug: 't22', dbName: 'tenant_twentytwo', pool: fakePool }, () =>
        getBackupsDir()
      );
      expect(bA).toContain('company_11');
      expect(bB).toContain('company_22');
      expect(bA).not.toBe(bB);
    } finally {
      fs.rmSync(process.env.BACKUPS_DIR, { recursive: true, force: true });
    }
  });

  test('authMiddleware rejects tokens missing companyId and rejects cross-tenant token mismatches', async () => {
    process.env.MULTI_TENANT = 'true';
    process.env.JWT_SECRET = 'unit-test-secret-must-be-at-least-32-chars-long';
    const { authMiddleware } = require('../../src/middleware/auth');

    const makeRes = () => {
      const res = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
      };
      return res;
    };

    // 1. Token without companyId claim -> 401
    const unscopedToken = jwt.sign({ userId: 1, role: 'admin' }, process.env.JWT_SECRET);
    const res1 = makeRes();
    await authMiddleware({ headers: { authorization: `Bearer ${unscopedToken}` }, cookies: {} }, res1, jest.fn());
    expect(res1.statusCode).toBe(401);
    expect(res1.body.message).toMatch(/workspace scope/i);

    // 2. Token for company 1 used against host-resolved company 2 -> 403
    const tokenTenant1 = jwt.sign({ userId: 1, role: 'admin', companyId: 1 }, process.env.JWT_SECRET);
    const res2 = makeRes();
    const nextMock = jest.fn();
    await authMiddleware(
      {
        headers: { authorization: `Bearer ${tokenTenant1}` },
        cookies: {},
        tenant: { companyId: 2, companySlug: 'beta', dbName: 'tenant_beta', pool: { query: jest.fn() } },
      },
      res2,
      nextMock
    );
    expect(res2.statusCode).toBe(403);
    expect(res2.body.errorCode).toBe('TENANT_MISMATCH');
    expect(nextMock).not.toHaveBeenCalled();
  });

  test('tenantPoolManager enforces LRU max-pool bound and closes evicted pools', async () => {
    process.env.TENANT_POOL_MAX = '2';
    const mockEndCalls = [];
    jest.doMock('mysql2/promise', () => ({
      createPool: jest.fn((cfg) => ({
        database: cfg.database,
        on: jest.fn(),
        end: jest.fn(async () => {
          mockEndCalls.push(cfg.database);
        }),
      })),
    }));

    const { getOrCreateTenantPool, getPoolStats, closeAllPools } = require('../../src/tenancy/tenantPoolManager');
    await getOrCreateTenantPool({ id: 1, db_name: 'tenant_one' });
    await getOrCreateTenantPool({ id: 2, db_name: 'tenant_two' });
    // Touch tenant 1 so tenant 2 becomes LRU
    await getOrCreateTenantPool({ id: 1, db_name: 'tenant_one' });
    // Adding tenant 3 should evict tenant 2
    await getOrCreateTenantPool({ id: 3, db_name: 'tenant_three' });

    expect(getPoolStats().activePools).toBe(2);
    expect(getPoolStats().companyIds).toEqual([1, 3]);
    expect(mockEndCalls).toEqual(['tenant_two']);
    await closeAllPools();
  });

  test('startupSecurityCheck enforces BASE_DOMAIN and MASTER_DB_NAME in production multi-tenant mode', () => {
    const crypto = require('crypto');
    process.env.NODE_ENV = 'production';
    process.env.MULTI_TENANT = 'true';
    process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.DB_USER = 'security_app';
    process.env.DB_PASSWORD = 'StrongPassword123!';
    process.env.DB_NAME = 'security_firm_db';
    process.env.ALLOWED_ORIGINS = 'https://app.example.com';
    delete process.env.BASE_DOMAIN;
    delete process.env.MASTER_DB_NAME;

    const { runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck');
    expect(runStartupSecurityCheck()).toBe(false);

    process.env.BASE_DOMAIN = 'example.com';
    process.env.MASTER_DB_NAME = 'saas_master';
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    expect(runStartupSecurityCheck()).toBe(true);
  });
});
