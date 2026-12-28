const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');

describe('Phase 6 Data Protection, Encrypted Backups & DPDP Compliance', () => {
  const ORIGINAL_ENV = { ...process.env };
  const KEY_V1 = crypto.randomBytes(32).toString('hex');
  const KEY_V2 = crypto.randomBytes(32).toString('hex');
  const BACKUP_KEY = crypto.randomBytes(32).toString('hex');

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    jest.resetModules();
  });

  test('fieldEncryption encrypts with AES-256-GCM, supports key rotation, blind index, and masking', () => {
    process.env.DATA_ENCRYPTION_KEY_VERSION = 'v1';
    process.env.DATA_ENCRYPTION_KEYS_JSON = JSON.stringify({ v1: KEY_V1 });
    process.env.BLIND_INDEX_KEY = crypto.randomBytes(32).toString('hex');

    const fe = require('../../src/utils/fieldEncryption');
    const aadhaar = '123456789012';
    const pan = 'ABCDE1234F';
    const bank = '98765432101234';

    const encA = fe.encryptField(aadhaar);
    const encA2 = fe.encryptField(aadhaar);
    expect(encA.startsWith('enc:v1:')).toBe(true);
    expect(encA).not.toBe(encA2); // random IV per encryption
    expect(fe.encryptField(encA)).toBe(encA); // idempotent
    expect(fe.decryptField(encA)).toBe(aadhaar);

    // Deterministic blind index across distinct ciphertexts
    expect(fe.computeBlindIndex(encA)).toBe(fe.computeBlindIndex(encA2));
    expect(fe.computeBlindIndex('abcde1234f')).toBe(fe.computeBlindIndex('ABCDE1234F'));

    // Rotate active key to v2 while retaining v1 for reading historical records
    process.env.DATA_ENCRYPTION_KEY_VERSION = 'v2';
    process.env.DATA_ENCRYPTION_KEYS_JSON = JSON.stringify({ v1: KEY_V1, v2: KEY_V2 });
    const encV2 = fe.encryptField(pan);
    expect(encV2.startsWith('enc:v2:')).toBe(true);
    expect(fe.decryptField(encA)).toBe(aadhaar);
    expect(fe.decryptField(encV2)).toBe(pan);

    // Masking hides plaintext and strips blind-index columns
    const masked = fe.sanitizeEmployeePii({
      id: 1,
      full_name: 'Guard A',
      aadhar_number: encA,
      pan_number: encV2,
      bank_account_number: fe.encryptField(bank),
      aadhar_hash: fe.computeBlindIndex(aadhaar),
      pan_hash: fe.computeBlindIndex(pan),
      bank_account_hash: fe.computeBlindIndex(bank),
    });
    expect(masked.aadhar_number).toBe('XXXX-XXXX-9012');
    expect(masked.pan_number).toBe('XXXXX234F');
    expect(masked.bank_account_number).toBe('XXXXX1234');
    expect(masked.aadhar_hash).toBeUndefined();
    expect(masked.pan_hash).toBeUndefined();
    expect(masked.bank_account_hash).toBeUndefined();

    // Tampered ciphertext must fail GCM authentication
    const tampered = encA.slice(0, -2) + (encA.endsWith('AA') ? 'BB' : 'AA');
    expect(() => fe.decryptField(tampered)).toThrow();
  });

  test('SFBK1 envelope backup encrypts stream, decrypts cleanly, and fails closed on tampering or wrong key', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-p6-bak-'));
    const encPath = path.join(tmpDir, 'backup-test.enc');
    const masterKey = Buffer.from(BACKUP_KEY, 'hex');
    const sampleSql = 'CREATE TABLE demo (id INT PRIMARY KEY);\nINSERT INTO demo VALUES (1);\n';

    try {
      const {
        writeEnvelopeEncryptedFile,
        decryptEnvelopeBackupToStream,
      } = require('../../src/services/backupService');

      const header = await writeEnvelopeEncryptedFile(
        Readable.from([sampleSql]),
        encPath,
        { database: 'demo_test', row_counts: { demo: 1 } },
        masterKey
      );
      expect(header.algorithm).toBe('aes-256-gcm');

      // Raw archive must NOT contain plaintext SQL
      const rawBytes = fs.readFileSync(encPath);
      expect(rawBytes.toString('utf8')).not.toContain('CREATE TABLE demo');

      // Round-trip decrypt matches original SQL
      const restored = await decryptEnvelopeBackupToStream(encPath, masterKey);
      expect(restored.sqlBuffer.toString('utf8')).toBe(sampleSql);
      expect(restored.header.row_counts).toEqual({ demo: 1 });

      // Wrong key fails closed
      await expect(
        decryptEnvelopeBackupToStream(encPath, crypto.randomBytes(32))
      ).rejects.toThrow();

      // Flipping a byte in ciphertext fails GCM authentication
      const flipped = Buffer.from(rawBytes);
      flipped[flipped.length - 1] ^= 0xff;
      fs.writeFileSync(encPath, flipped);
      await expect(
        decryptEnvelopeBackupToStream(encPath, masterKey)
      ).rejects.toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('startupSecurityCheck fails closed in production when encryption keys are missing', () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.DB_USER = 'security_app';
    process.env.DB_PASSWORD = 'StrongPassword123!';
    process.env.DB_NAME = 'security_firm_db';
    process.env.ALLOWED_ORIGINS = 'https://app.example.com';
    delete process.env.DATA_ENCRYPTION_KEY;
    delete process.env.DATA_ENCRYPTION_KEYS_JSON;
    delete process.env.BACKUP_ENCRYPTION_KEY;

    const { runStartupSecurityCheck } = require('../../src/utils/startupSecurityCheck');
    expect(runStartupSecurityCheck()).toBe(false);

    process.env.DATA_ENCRYPTION_KEY = KEY_V1;
    process.env.BACKUP_ENCRYPTION_KEY = BACKUP_KEY;
    expect(runStartupSecurityCheck()).toBe(true);
  });
});
