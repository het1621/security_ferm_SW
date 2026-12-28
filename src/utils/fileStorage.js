const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { getCurrentCompanyId, isMultiTenantEnabled } = require('../tenancy/tenantContext');

const DEFAULT_PRIVATE_DIR = path.join(process.cwd(), 'storage', 'private');
const DEFAULT_PUBLIC_DIR = path.join(process.cwd(), 'public-assets');

function getPrivateUploadRoot() {
  return path.resolve(process.env.PRIVATE_UPLOAD_DIR || DEFAULT_PRIVATE_DIR);
}

function getPublicAssetsRoot() {
  return path.resolve(process.env.PUBLIC_ASSETS_DIR || DEFAULT_PUBLIC_DIR);
}

function getTenantScopeSegment() {
  const companyId = getCurrentCompanyId();
  if (companyId !== null) {
    return `company_${companyId}`;
  }
  if (isMultiTenantEnabled()) {
    throw new Error('Tenant context is required to access tenant-scoped storage');
  }
  return 'default';
}

function getTenantPrivateDir(...subparts) {
  return path.join(getPrivateUploadRoot(), getTenantScopeSegment(), ...subparts);
}

function getTenantPublicDir(...subparts) {
  return path.join(getPublicAssetsRoot(), getTenantScopeSegment(), ...subparts);
}

function applyPosixMode(targetPath, mode) {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(targetPath, mode);
  } catch (_) {}
}

function isInsidePrivateRoot(targetPath) {
  const privateRoot = path.resolve(getPrivateUploadRoot());
  const resolved = path.resolve(targetPath);
  return resolved === privateRoot || resolved.startsWith(privateRoot + path.sep);
}

function ensureDir(dirPath, { privateDir = null } = {}) {
  const isPrivate = privateDir !== null ? Boolean(privateDir) : isInsidePrivateRoot(dirPath);
  const mode = isPrivate ? 0o700 : 0o755;
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode });
  }
  if (isPrivate) {
    applyPosixMode(dirPath, 0o700);
  }
  return dirPath;
}

// Rejects traversal segments, null bytes, and paths escaping baseDir.
function resolveSafePath(baseDir, storedName) {
  if (typeof storedName !== 'string' || !storedName || storedName.includes('\0')) {
    return null;
  }
  if (path.isAbsolute(storedName)) {
    return null;
  }
  const baseResolved = path.resolve(baseDir);
  const targetResolved = path.resolve(baseResolved, storedName);
  const rel = path.relative(baseResolved, targetResolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return targetResolved;
}

function sanitizeDownloadFilename(name) {
  const base = path.basename(String(name || 'download'));
  return base.replace(/[\r\n"\\/:*?<>|]/g, '_').slice(0, 180) || 'download';
}

const MIME_TYPES = {
  pdf: { mime: 'application/pdf', exts: ['.pdf'] },
  jpg: { mime: 'image/jpeg', exts: ['.jpg', '.jpeg'] },
  png: { mime: 'image/png', exts: ['.png'] },
  webp: { mime: 'image/webp', exts: ['.webp'] },
  xlsx: {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    exts: ['.xlsx'],
  },
  csv: { mime: 'text/csv', exts: ['.csv'] },
};

const EXT_TO_CANONICAL_MIME = Object.values(MIME_TYPES).reduce((acc, entry) => {
  entry.exts.forEach((ext) => {
    acc[ext] = entry.mime;
  });
  return acc;
}, {});

const MIME_TO_CANONICAL_EXT = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'text/csv': '.csv',
  'application/csv': '.csv',
};

function matchesMagicBytes(buf, ext) {
  if (ext === '.pdf') {
    return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (ext === '.png') {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return buf.length >= 8 && buf.subarray(0, 8).equals(sig);
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (ext === '.xlsx') {
    return (
      buf.length >= 4 &&
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
      (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08)
    );
  }
  if (ext === '.csv') {
    // Reject binary payloads containing NUL bytes
    return buf.length > 0 && !buf.includes(0x00);
  }
  return false;
}

function validateUploadedFile(filePath, allowedKeys) {
  const ext = path.extname(filePath).toLowerCase();
  const allowedExts = allowedKeys.flatMap((k) => (MIME_TYPES[k] ? MIME_TYPES[k].exts : []));
  if (!allowedExts.includes(ext)) {
    return { valid: false, reason: 'Disallowed file extension' };
  }

  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const sampleSize = ext === '.csv' ? 4096 : 16;
    const buf = Buffer.alloc(sampleSize);
    const bytesRead = fs.readSync(fd, buf, 0, sampleSize, 0);
    const slice = buf.subarray(0, bytesRead);
    if (!matchesMagicBytes(slice, ext)) {
      return { valid: false, reason: 'File contents do not match the declared file type' };
    }
    if (isInsidePrivateRoot(filePath)) {
      applyPosixMode(filePath, 0o600);
    }
    return { valid: true, mime: EXT_TO_CANONICAL_MIME[ext] || 'application/octet-stream' };
  } catch (err) {
    return { valid: false, reason: `Unable to read uploaded file: ${err.message}` };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
  }
}

function removeFileSafe(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (_) {}
}

function createUploadMiddleware({
  targetDir,
  allowedTypes,
  maxSizeBytes = 5 * 1024 * 1024,
  prefix = 'file',
}) {
  const allowedExts = new Set(allowedTypes.flatMap((k) => (MIME_TYPES[k] ? MIME_TYPES[k].exts : [])));
  const allowedMimes = new Set(allowedTypes.flatMap((k) => {
    if (k === 'csv') return ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'];
    return MIME_TYPES[k] ? [MIME_TYPES[k].mime] : [];
  }));

  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      try {
        const resolvedDir = typeof targetDir === 'function' ? targetDir(req) : targetDir;
        ensureDir(resolvedDir);
        cb(null, resolvedDir);
      } catch (err) {
        cb(err);
      }
    },
    filename: (req, file, cb) => {
      const origExt = path.extname(file.originalname || '').toLowerCase();
      const normalizedExt = origExt === '.jpeg' ? '.jpg' : origExt;
      const safeExt = allowedExts.has(normalizedExt)
        ? normalizedExt
        : MIME_TO_CANONICAL_EXT[file.mimetype] || '.bin';
      cb(null, `${prefix}_${crypto.randomUUID()}${safeExt}`);
    },
  });

  return multer({
    storage,
    limits: {
      fileSize: maxSizeBytes,
      files: 1,
      fields: 30,
      fieldSize: 1024 * 1024,
    },
    fileFilter: (req, file, cb) => {
      const origExt = path.extname(file.originalname || '').toLowerCase();
      const mimeOk = allowedMimes.has(file.mimetype);
      const extOk = allowedExts.has(origExt);
      if (!mimeOk || !extOk) {
        const err = new Error(`Invalid file type. Allowed: ${allowedTypes.join(', ').toUpperCase()}`);
        err.statusCode = 400;
        return cb(err, false);
      }
      cb(null, true);
    },
  });
}

function sendPrivateFile(res, filePath, displayName) {
  const safeName = sanitizeDownloadFilename(displayName);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  return res.sendFile(filePath);
}

module.exports = {
  getPrivateUploadRoot,
  getPublicAssetsRoot,
  getTenantScopeSegment,
  getTenantPrivateDir,
  getTenantPublicDir,
  ensureDir,
  applyPosixMode,
  isInsidePrivateRoot,
  resolveSafePath,
  sanitizeDownloadFilename,
  validateUploadedFile,
  removeFileSafe,
  createUploadMiddleware,
  sendPrivateFile,
};
