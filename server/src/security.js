const crypto = require('node:crypto');
const fs = require('node:fs');
const jwt = require('jsonwebtoken');
const config = require('./config');

// Password hashing using Node's built-in scrypt with per-user random salt
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

// AES-256-GCM encryption at rest for sensitive PII fields
function encryptField(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptField(payload) {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.split(':');
  if (parts.length !== 3) return null;
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      config.encryptionKey,
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

function maskValue(value, keepEnd = 4) {
  if (!value) return null;
  const s = String(value).trim();
  if (s.length <= keepEnd) return '*'.repeat(s.length);
  return `${'*'.repeat(Math.max(4, s.length - keepEnd))}${s.slice(-keepEnd)}`;
}

// JWT helpers (always backed by revocable server-side session table)
function signSessionToken(payload) {
  const jti = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + config.sessionTtlHours * 3600 * 1000);
  const token = jwt.sign(
    {
      sub: payload.userId,
      username: payload.username,
      role: payload.role,
      jti,
    },
    config.jwtSecret,
    { expiresIn: `${config.sessionTtlHours}h` }
  );
  return { token, jti, expiresAt: expiresAt.toISOString() };
}

function verifyJwtToken(token) {
  return jwt.verify(token, config.jwtSecret);
}

// SHA-256 integrity hash for evidence files & backups
function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function sha256String(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function generateRefNo(prefix) {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
    d.getDate()
  ).padStart(2, '0')}`;
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${ymd}-${rand}`;
}

module.exports = {
  hashPassword,
  verifyPassword,
  encryptField,
  decryptField,
  maskValue,
  signSessionToken,
  verifyJwtToken,
  sha256File,
  sha256String,
  generateRefNo,
};
