const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const multer = require('multer');
const config = require('../config');

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'text/plain',
  'video/mp4',
  'video/webm',
]);

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf', '.txt', '.mp4', '.webm']);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, config.uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.bin';
    cb(null, `${Date.now()}-${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: config.maxUploadBytes,
    files: 5,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(file.mimetype) || !ALLOWED_EXTENSIONS.has(ext)) {
      return cb(
        new Error('Unsupported file type. Allowed: JPG, PNG, WebP, PDF, TXT, MP4, WebM (max 10 MB).')
      );
    }
    return cb(null, true);
  },
});

function verifyUploadedFile(file) {
  if (!file?.path) return { valid: false, reason: 'File not found.' };
  const ext = path.extname(file.originalname || '').toLowerCase();
  const fd = fs.openSync(file.path, 'r');
  const header = Buffer.alloc(12);
  const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
  fs.closeSync(fd);
  const bytes = header.subarray(0, bytesRead);

  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const webp = bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  const mp4 = bytes.subarray(4, 8).toString('ascii') === 'ftyp';
  const webm = bytes.subarray(0, 4).toString('hex') === '1a45dfa3';
  const pdf = bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  const textLike = bytes.every((byte) => byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte <= 126));

  const valid =
    (['.jpg', '.jpeg'].includes(ext) && jpg) ||
    (ext === '.png' && png) ||
    (ext === '.webp' && webp) ||
    (ext === '.pdf' && pdf) ||
    (ext === '.mp4' && mp4) ||
    (ext === '.webm' && webm) ||
    (['.txt'].includes(ext) && textLike);

  return { valid, reason: valid ? '' : 'File contents do not match the declared upload type.' };
}

module.exports = { upload, ALLOWED_MIME_TYPES, verifyUploadedFile };
