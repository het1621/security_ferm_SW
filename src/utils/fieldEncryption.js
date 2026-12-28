const crypto = require('crypto');

const CIPHER_ALGO = 'aes-256-gcm';
const ENVELOPE_PREFIX = 'enc:';
const IV_BYTES = 12;

function decodeKeyMaterial(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  return null;
}

function getKeyRing() {
  const ring = new Map();
  const activeVersion = (process.env.DATA_ENCRYPTION_KEY_VERSION || 'v1').trim();

  if (process.env.DATA_ENCRYPTION_KEYS_JSON) {
    let parsed;
    try {
      parsed = JSON.parse(process.env.DATA_ENCRYPTION_KEYS_JSON);
    } catch {
      throw new Error('DATA_ENCRYPTION_KEYS_JSON must be valid JSON mapping versions to 32-byte hex/base64 keys');
    }
    for (const [ver, val] of Object.entries(parsed)) {
      const buf = decodeKeyMaterial(val);
      if (!buf) {
        throw new Error(`Invalid encryption key material for version '${ver}' (expected 32-byte hex or base64)`);
      }
      ring.set(ver, buf);
    }
  }

  if (process.env.DATA_ENCRYPTION_KEY) {
    const primaryBuf = decodeKeyMaterial(process.env.DATA_ENCRYPTION_KEY);
    if (!primaryBuf) {
      throw new Error('DATA_ENCRYPTION_KEY must be a 32-byte hex (64 chars) or base64 string');
    }
    if (!ring.has(activeVersion)) {
      ring.set(activeVersion, primaryBuf);
    }
  }

  if (!ring.has(activeVersion)) {
    throw new Error(`Field encryption key for active version '${activeVersion}' is not configured`);
  }

  return { activeVersion, ring };
}

function getBlindIndexKey() {
  if (process.env.BLIND_INDEX_KEY) {
    const key = decodeKeyMaterial(process.env.BLIND_INDEX_KEY);
    if (!key) {
      throw new Error('BLIND_INDEX_KEY must be a 32-byte hex (64 chars) or base64 string');
    }
    return key;
  }
  const { activeVersion, ring } = getKeyRing();
  return crypto.createHmac('sha256', ring.get(activeVersion)).update('blind-index-subkey-v1').digest();
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX);
}

function isMaskedPlaceholder(value) {
  if (typeof value !== 'string') return false;
  return value.includes('XXXX') || value.startsWith('XXXXX');
}

function hasFieldEncryptionKey() {
  try {
    getKeyRing();
    return true;
  } catch {
    return false;
  }
}

function encryptField(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return plaintext;
  const str = String(plaintext).trim();
  if (!str) return null;
  if (isEncrypted(str)) return str;

  const { activeVersion, ring } = getKeyRing();
  const key = ring.get(activeVersion);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(CIPHER_ALGO, key, iv);
  const ct = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${ENVELOPE_PREFIX}${activeVersion}:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

function decryptField(value) {
  if (value === null || value === undefined || value === '') return value;
  const str = String(value);
  if (!isEncrypted(str)) {
    // Legacy plaintext value not yet backfilled
    return str;
  }
  const parts = str.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc') {
    throw new Error('Malformed encrypted field envelope');
  }
  const [, version, ivB64, tagB64, ctB64] = parts;
  const { ring } = getKeyRing();
  const key = ring.get(version);
  if (!key) {
    throw new Error(`Decryption key not found for version '${version}'`);
  }

  const decipher = crypto.createDecipheriv(CIPHER_ALGO, key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const pt = Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]);
  return pt.toString('utf8');
}

function computeBlindIndex(value) {
  if (value === null || value === undefined || value === '') return null;
  const plain = isEncrypted(value) ? decryptField(value) : String(value);
  const normalized = plain.trim().toUpperCase().replace(/\s+/g, '');
  if (!normalized) return null;
  const key = getBlindIndexKey();
  return crypto.createHmac('sha256', key).update(normalized, 'utf8').digest('hex');
}

function maskAadhaar(val) {
  if (!val) return val;
  const plain = isEncrypted(val) ? decryptField(val) : String(val);
  const digits = plain.replace(/\s+/g, '');
  if (digits.length < 4) return 'XXXX-XXXX-XXXX';
  return `XXXX-XXXX-${digits.slice(-4)}`;
}

function maskPan(val) {
  if (!val) return val;
  const plain = isEncrypted(val) ? decryptField(val) : String(val);
  if (plain.length < 4) return 'XXXXXXXXXX';
  return `XXXXX${plain.slice(-4)}`;
}

function maskBankAccount(val) {
  if (!val) return val;
  const plain = isEncrypted(val) ? decryptField(val) : String(val);
  if (plain.length < 4) return 'XXXXXXXX';
  return `XXXXX${plain.slice(-4)}`;
}

function sanitizeEmployeePii(emp, { reveal = false } = {}) {
  if (!emp || typeof emp !== 'object') return emp;
  const out = { ...emp };
  delete out.aadhar_hash;
  delete out.pan_hash;
  delete out.bank_account_hash;

  const tryTransform = (raw, maskFn) => {
    if (!raw) return raw;
    try {
      const plain = isEncrypted(raw) ? decryptField(raw) : String(raw);
      return reveal ? plain : maskFn(plain);
    } catch {
      return reveal ? '[DECRYPTION_ERROR]' : 'XXXX-PROTECTED';
    }
  };

  out.aadhar_number = tryTransform(out.aadhar_number, maskAadhaar);
  out.pan_number = tryTransform(out.pan_number, maskPan);
  out.bank_account_number = tryTransform(out.bank_account_number, maskBankAccount);
  return out;
}

function projectEmployeePii(record, { reveal = false } = {}) {
  return sanitizeEmployeePii(record, { reveal });
}

module.exports = {
  CIPHER_ALGO,
  ENVELOPE_PREFIX,
  isEncrypted,
  isMaskedPlaceholder,
  hasFieldEncryptionKey,
  encryptField,
  decryptField,
  computeBlindIndex,
  maskAadhaar,
  maskPan,
  maskBankAccount,
  sanitizeEmployeePii,
  projectEmployeePii,
};
