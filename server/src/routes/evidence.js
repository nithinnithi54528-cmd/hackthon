const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const config = require('../config');
const { getDb } = require('../db');
const { sha256File, generateRefNo } = require('../security');
const { authenticate, requirePermissions, canAccessCheckPost } = require('../middleware/auth');
const { upload, verifyUploadedFile } = require('../middleware/upload');
const { safeInt } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');
const { notifyCommandCenter } = require('../services/notifications');
const { emitEvent } = require('../services/realtime');

const router = express.Router();
router.use(authenticate);

// List evidence metadata (RBAC scoped)
router.get('/', requirePermissions('evidence:read'), (req, res) => {
  const db = getDb();
  const { entity_type, q } = req.query;
  const where = [];
  const params = [];

  if (req.user.role_code === 'CHECKPOST_OFFICER') {
    const cpIds = req.user.assignedCheckPostIds;
    if (cpIds.length === 0) {
      where.push('ef.uploaded_by = ?');
      params.push(req.user.id);
    } else {
      where.push(`(ef.uploaded_by = ? OR vi.check_post_id IN (${cpIds.map(() => '?').join(',')}) OR inc.check_post_id IN (${cpIds.map(() => '?').join(',')}))`);
      params.push(req.user.id, ...cpIds, ...cpIds);
    }
  }
  if (entity_type) {
    where.push('ef.entity_type = ?');
    params.push(entity_type);
  }
  if (q) {
    where.push('(ef.reference_no LIKE ? OR ef.original_name LIKE ? OR ef.description LIKE ? OR ef.sha256_hash LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }

  const rows = db
    .prepare(
      `SELECT ef.id, ef.reference_no, ef.entity_type, ef.entity_id, ef.inspection_id, ef.incident_id,
              ef.evidence_type, ef.original_name, ef.mime_type, ef.size_bytes, ef.sha256_hash,
              ef.description, ef.is_locked, ef.is_demo, ef.uploaded_at,
              u.full_name AS uploaded_by_name, u.badge_number,
              vi.reference_no AS inspection_ref,
              inc.incident_code
       FROM evidence_files ef
       JOIN users u ON u.id = ef.uploaded_by
       LEFT JOIN vehicle_inspections vi ON vi.id = ef.inspection_id
       LEFT JOIN incidents inc ON inc.id = ef.incident_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY ef.id DESC`
    )
    .all(...params);

  res.json({ evidence: rows });
});

// Upload protected evidence file (locked against modification with SHA-256 hash)
router.post('/upload', requirePermissions('evidence:upload'), upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'File attachment is required.' });
  }
  const contentCheck = verifyUploadedFile(req.file);
  if (!contentCheck.valid) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: contentCheck.reason });
  }
  const db = getDb();
  const allowedEntityTypes = new Set(['INSPECTION', 'DOCUMENT', 'CASH_GOODS', 'SEIZURE', 'VIOLATION', 'INCIDENT']);
  const entityType = allowedEntityTypes.has(req.body.entity_type) ? req.body.entity_type : 'INSPECTION';
  const entityId = safeInt(req.body.entity_id, 0);
  const inspectionId = safeInt(req.body.inspection_id);
  const incidentId = safeInt(req.body.incident_id);
  const evidenceType = String(req.body.evidence_type || 'PHOTOGRAPH').trim().slice(0, 40);
  const description = String(req.body.description || '').trim().slice(0, 500);

  const hash = sha256File(req.file.path);
  const refNo = generateRefNo('EVD');

  const info = db
    .prepare(
      `INSERT INTO evidence_files
       (reference_no, entity_type, entity_id, inspection_id, incident_id, evidence_type, original_name, stored_name, mime_type, size_bytes, sha256_hash, description, is_locked, uploaded_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0)`
    )
    .run(
      refNo,
      entityType,
      entityId || inspectionId || incidentId || 0,
      inspectionId,
      incidentId,
      evidenceType,
      req.file.originalname,
      req.file.filename,
      req.file.mimetype,
      req.file.size,
      hash,
      description || null,
      req.user.id
    );

  if (incidentId) {
    db.prepare(
      "INSERT INTO incident_action_history (incident_id, actor_id, action_type, notes) VALUES (?, ?, 'EVIDENCE_UPLOADED', ?)"
    ).run(incidentId, req.user.id, `Locked evidence ${refNo} (${req.file.originalname}) attached. SHA-256: ${hash.slice(0, 16)}…`);
  }

  logAuditReq(req, 'EVIDENCE_UPLOADED', 'EVIDENCE', info.lastInsertRowid, { reference_no: refNo, sha256: hash, entity_type: entityType });

  if (entityType === 'CASH_GOODS') {
    notifyCommandCenter({
      title: 'Cash Photograph Submitted',
      message: `Officer ${req.user.full_name} uploaded cash evidence ${refNo} for inspection ${inspectionId || '—'} at an assigned check post.`,
      severity: 'INFO',
      category: 'CASH_EVIDENCE',
      entityType: 'CASH_GOODS',
      entityId,
    });
    emitEvent('cashgoods:evidence', {
      evidence_id: Number(info.lastInsertRowid),
      entity_id: entityId,
      inspection_id: inspectionId,
      uploaded_by: req.user.full_name,
    });
  }

  res.status(201).json({
    id: Number(info.lastInsertRowid),
    reference_no: refNo,
    sha256_hash: hash,
    size_bytes: req.file.size,
    message: 'Evidence file uploaded, locked, and hashed with SHA-256.',
  });
});

// Verify file integrity against recorded SHA-256 hash
router.get('/:id/verify-integrity', requirePermissions('evidence:read'), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const row = db.prepare('SELECT * FROM evidence_files WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Evidence record not found.' });

  const filePath = path.join(config.uploadDir, path.basename(row.stored_name));
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ intact: false, error: 'Evidence file missing from secure storage.' });
  }
  const actualHash = sha256File(filePath);
  const intact = actualHash === row.sha256_hash;

  logAuditReq(req, 'EVIDENCE_INTEGRITY_CHECK', 'EVIDENCE', id, { reference_no: row.reference_no, intact });
  res.json({
    reference_no: row.reference_no,
    intact,
    recorded_sha256: row.sha256_hash,
    actual_sha256: actualHash,
    checked_at: new Date().toISOString(),
  });
});

// Authenticated restricted download endpoint (prevents public URL scraping & path traversal)
router.get('/:id/download', requirePermissions('evidence:read'), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const row = db
    .prepare(
      `SELECT ef.*, vi.check_post_id AS insp_cp, inc.check_post_id AS inc_cp
       FROM evidence_files ef
       LEFT JOIN vehicle_inspections vi ON vi.id = ef.inspection_id
       LEFT JOIN incidents inc ON inc.id = ef.incident_id
       WHERE ef.id = ?`
    )
    .get(id);
  if (!row) return res.status(404).json({ error: 'Evidence file not found.' });

  if (req.user.role_code === 'CHECKPOST_OFFICER') {
    const allowed =
      row.uploaded_by === req.user.id ||
      (row.insp_cp && canAccessCheckPost(req.user, row.insp_cp)) ||
      (row.inc_cp && canAccessCheckPost(req.user, row.inc_cp));
    if (!allowed) return res.status(403).json({ error: 'Access restricted for this evidence file.' });
  }

  const safeName = path.basename(row.stored_name);
  const filePath = path.join(config.uploadDir, safeName);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Stored evidence file not found on disk.' });
  }

  logAuditReq(req, 'EVIDENCE_ACCESSED', 'EVIDENCE', id, { reference_no: row.reference_no });
  res.setHeader('Content-Type', row.mime_type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename="${row.original_name.replace(/["\r\n]/g, '')}"`);
  return res.sendFile(filePath);
});

module.exports = router;
