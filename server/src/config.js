const path = require('node:path');
const crypto = require('node:crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const rootDir = path.join(__dirname, '..');

function resolveEncryptionKey() {
  const envKey = process.env.PII_ENCRYPTION_KEY;
  if (envKey && /^[0-9a-fA-F]{64}$/.test(envKey)) {
    return Buffer.from(envKey, 'hex');
  }
  // Deterministic dev-only fallback derived via SHA-256 so encrypted seed records remain readable across restarts.
  return crypto
    .createHash('sha256')
    .update(envKey || 'ecpms-shivamogga-dev-pii-key-replace-in-prod')
    .digest();
}

const nodeEnv = process.env.NODE_ENV || 'development';
const jwtSecret = process.env.JWT_SECRET;
const encryptionKey = process.env.PII_ENCRYPTION_KEY;

if (nodeEnv === 'production') {
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error('Production requires JWT_SECRET with at least 32 characters.');
  }
  if (!encryptionKey || !/^[0-9a-fA-F]{64}$/.test(encryptionKey)) {
    throw new Error('Production requires PII_ENCRYPTION_KEY as a 64-character hexadecimal string.');
  }
}

const config = {
  port: Number(process.env.PORT || 5000),
  nodeEnv,
  jwtSecret:
    jwtSecret ||
    'ecpms-shivamogga-dev-jwt-secret-change-in-production-2026',
  encryptionKey: resolveEncryptionKey(),
  corsOrigins: (process.env.CORS_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  dbPath: path.resolve(rootDir, process.env.DB_PATH || './data/ecpms.db'),
  uploadDir: path.resolve(rootDir, process.env.UPLOAD_DIR || './uploads'),
  backupDir: path.resolve(rootDir, process.env.BACKUP_DIR || './backups'),
  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS || 12),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 10) * 1024 * 1024,
  databaseUrl: process.env.DATABASE_URL || '',
};

module.exports = config;
