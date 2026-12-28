const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase1-test-jwt-secret-at-least-32-chars-long';

const mockQuery = jest.fn();
jest.mock('../../src/database/connection', () => ({
  query: (...args) => mockQuery(...args),
  initDB: jest.fn(),
  get pool() {
    return null;
  },
}));

const app = require('../../src/index');
const {
  resolveSafePath,
  validateUploadedFile,
  sanitizeDownloadFilename,
} = require('../../src/utils/fileStorage');
const {
  redactSensitiveString,
  sanitizeObject,
} = require('../../src/utils/enhancedErrorLogger');
const { runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck');

function signToken(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '1h' });
}

describe('Phase 1 Security Remediation', () => {
  beforeEach(() => {
    mockQuery.mockReset();
  });

  describe('SEC-01: Public uploads removed & safe file handling', () => {
    test('GET /uploads/anything returns 404 (not static files)', async () => {
      const res = await request(app).get('/uploads/docs/secret-aadhaar.pdf');
      expect(res.status).toBe(404);
      expect(res.body.success).not.toBe(true);
    });

    test('resolveSafePath blocks traversal, absolute paths, null bytes, and sibling prefixes', () => {
      const base = path.join(os.tmpdir(), 'sec_base');
      expect(resolveSafePath(base, 'doc_123.pdf')).toBe(path.join(base, 'doc_123.pdf'));
      expect(resolveSafePath(base, '../sec_base_evil/a.pdf')).toBeNull();
      expect(resolveSafePath(base, '../../etc/passwd')).toBeNull();
      expect(resolveSafePath(base, path.join(base, 'abs.pdf'))).toBeNull();
      expect(resolveSafePath(base, 'doc\0.pdf')).toBeNull();
      expect(resolveSafePath(base, '')).toBeNull();
    });

    test('sanitizeDownloadFilename strips directory parts and header injection chars', () => {
      const sanitized = sanitizeDownloadFilename('../../evil\r\n"name.pdf');
      expect(sanitized).toBe('evil___name.pdf');
      expect(sanitized).not.toMatch(/[\/\\\r\n"]/);
    });

    test('validateUploadedFile rejects forged MIME extensions and accepts real magic bytes', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase1-upload-'));
      try {
        const fakePdf = path.join(dir, 'fake.pdf');
        fs.writeFileSync(fakePdf, 'not really a pdf');
        expect(validateUploadedFile(fakePdf, ['pdf']).valid).toBe(false);

        const realPdf = path.join(dir, 'real.pdf');
        fs.writeFileSync(realPdf, '%PDF-1.7\n%test');
        expect(validateUploadedFile(realPdf, ['pdf']).valid).toBe(true);

        const realPng = path.join(dir, 'real.png');
        fs.writeFileSync(realPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
        expect(validateUploadedFile(realPng, ['png']).valid).toBe(true);

        const fakePng = path.join(dir, 'fake.png');
        fs.writeFileSync(fakePng, '<svg onload=alert(1)>');
        expect(validateUploadedFile(fakePng, ['png']).valid).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('SEC-02: Master passcode removed & error endpoints protected', () => {
    test('rejects unauthenticated requests even with x-master-passcode header', async () => {
      process.env.MASTER_PASSCODE = 'legacy-passcode';
      for (const req of [
        request(app).get('/api/errors').set('x-master-passcode', 'legacy-passcode'),
        request(app).get('/api/errors/stats').set('x-master-passcode', 'legacy-passcode'),
        request(app).patch('/api/errors/1/resolve').set('x-master-passcode', 'legacy-passcode'),
        request(app).delete('/api/errors/clear-resolved?confirm=true').set('x-master-passcode', 'legacy-passcode'),
      ]) {
        const res = await req;
        expect(res.status).toBe(401);
      }
      delete process.env.MASTER_PASSCODE;
    });

    test('denies normal employee without view_dev_errors permission', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 2, email: 'emp@test.com', full_name: 'Emp', role: 'employee', permissions: '[]', is_active: 1, token_version: 0 }],
      });
      const token = signToken({ userId: 2, role: 'employee', tokenVersion: 0 });
      const res = await request(app).get('/api/errors').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(403);
    });

    test('allows user with view_dev_errors permission', async () => {
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ id: 3, email: 'dev@test.com', full_name: 'Dev', role: 'manager', permissions: '["view_dev_errors"]', is_active: 1, token_version: 0 }],
        })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ count: 0 }] });
      const token = signToken({ userId: 3, role: 'manager', tokenVersion: 0 });
      const res = await request(app).get('/api/errors').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test('redacts tokens and sensitive PII from logged error strings and objects', () => {
      const sampleJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOjF9.signature123';
      expect(redactSensitiveString(`Authorization: Bearer secretToken123 ${sampleJwt}`)).toBe(
        'Authorization: Bearer ***REDACTED*** ***JWT_REDACTED***'
      );
      const clean = sanitizeObject({
        password: 'pw',
        aadhar_number: '123456789012',
        bank_account_number: '999999',
        nested: { pan_number: 'ABCDE1234F', note: `token=${sampleJwt}` },
      });
      expect(clean.password).toBe('***REDACTED***');
      expect(clean.aadhar_number).toBe('***REDACTED***');
      expect(clean.bank_account_number).toBe('***REDACTED***');
      expect(clean.nested.pan_number).toBe('***REDACTED***');
      expect(clean.nested.note).toBe('token=***JWT_REDACTED***');
    });
  });

  describe('SEC-03: Route-level permission and ownership checks', () => {
    test('blocks employee from listing statements', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 2, email: 'emp@test.com', full_name: 'Emp', role: 'employee', permissions: '[]', is_active: 1, token_version: 0 }],
      });
      const token = signToken({ userId: 2, role: 'employee', tokenVersion: 0 });
      const res = await request(app).get('/api/statements').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(403);
    });

    test('blocks employee A from reading employee B tax declaration', async () => {
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ id: 2, email: 'a@test.com', full_name: 'Emp A', role: 'employee', permissions: '[]', is_active: 1, token_version: 0 }],
        })
        .mockResolvedValueOnce({ rows: [] });
      const token = signToken({ userId: 2, role: 'employee', tokenVersion: 0 });
      const res = await request(app)
        .get('/api/tax/declaration/999/2026-27')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(403);
    });
  });

  describe('SEC-04: CORS blocks untrusted LAN-lookalike origins', () => {
    test('rejects http://10.attacker.example', async () => {
      const res = await request(app)
        .get('/health')
        .set('Origin', 'http://10.attacker.example');
      expect(res.status).toBe(403);
    });
  });

  describe('SEC-06: Production startup fails closed for insecure DB/CORS config', () => {
    const savedEnv = { ...process.env };
    afterEach(() => {
      process.env = { ...savedEnv };
    });

    test('rejects root user, empty password, and missing ALLOWED_ORIGINS in production', () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'a'.repeat(40);
      process.env.DB_NAME = 'prod_db';
      process.env.DB_USER = 'root';
      process.env.DB_PASSWORD = '';
      delete process.env.ALLOWED_ORIGINS;
      delete process.env.FRONTEND_URL;
      expect(runStartupSecurityCheck()).toBe(false);
    });

    test('passes production check with least-privilege DB user, password, origins, and encryption keys', () => {
      const crypto = require('crypto');
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
      process.env.DB_NAME = 'prod_db';
      process.env.DB_USER = 'security_app';
      process.env.DB_PASSWORD = 'strong-random-password-123';
      process.env.ALLOWED_ORIGINS = 'https://app.example.in';
      process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
      process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
      expect(runStartupSecurityCheck()).toBe(true);
    });
  });

  describe('SEC-07: Token revocation via is_active and token_version', () => {
    test('rejects token for deactivated user', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 5, email: 'old@test.com', full_name: 'Old', role: 'admin', permissions: '[]', is_active: 0, token_version: 0 }],
      });
      const token = signToken({ userId: 5, role: 'admin', tokenVersion: 0 });
      const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(401);
    });

    test('rejects token whose tokenVersion lags behind DB token_version', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 6, email: 'chg@test.com', full_name: 'Chg', role: 'employee', permissions: '[]', is_active: 1, token_version: 2 }],
      });
      const token = signToken({ userId: 6, role: 'admin', tokenVersion: 1 });
      const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(401);
    });
  });

  describe('Electron / LAN / licensing retired', () => {
    test('/api/license/status is no longer mounted', async () => {
      const res = await request(app).get('/api/license/status');
      expect(res.status).toBe(404);
    });
  });
});
