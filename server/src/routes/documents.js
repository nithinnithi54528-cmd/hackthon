const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db');
const { authenticate, requirePermissions, canAccessCheckPost } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { upload, verifyUploadedFile } = require('../middleware/upload');
const { logAuditReq } = require('../services/audit');
const { runOcrExtraction } = require('../services/ai');

const router = express.Router();
router.use(authenticate);

// List all identity + vehicle documents with verification history
router.get('/', requirePermissions('inspections:read'), (req, res) => {
  const db = getDb();
  const { status, category, q } = req.query;
  const today = new Date().toISOString().slice(0, 10);

  const cpFilter =
    req.user.role_code === 'CHECKPOST_OFFICER'
      ? req.user.assignedCheckPostIds.length
        ? ` AND vi.check_post_id IN (${req.user.assignedCheckPostIds.map(() => '?').join(',')})`
        : ' AND 1=0'
      : '';
  const cpParams =
    req.user.role_code === 'CHECKPOST_OFFICER' ? [...req.user.assignedCheckPostIds] : [];

  const identityDocs =
    !category || category === 'IDENTITY'
      ? db
          .prepare(
            `SELECT id.*, 'IDENTITY' AS doc_category, vi.reference_no AS inspection_ref, vi.check_post_id,
                    v.registration_number, cp.name AS check_post_name,
                    (SELECT u.full_name FROM document_verifications dv JOIN users u ON u.id = dv.verified_by
                     WHERE dv.doc_category = 'IDENTITY' AND dv.doc_record_id = id.id ORDER BY dv.id DESC LIMIT 1) AS last_verified_by,
                    (SELECT dv.verified_at FROM document_verifications dv
                     WHERE dv.doc_category = 'IDENTITY' AND dv.doc_record_id = id.id ORDER BY dv.id DESC LIMIT 1) AS last_verified_at
             FROM identity_documents id
             JOIN vehicle_inspections vi ON vi.id = id.inspection_id
             JOIN vehicles v ON v.id = vi.vehicle_id
             JOIN check_posts cp ON cp.id = vi.check_post_id
             WHERE 1=1 ${cpFilter}
             ${status ? ' AND id.verification_status = ?' : ''}
             ${q ? ' AND (id.document_number LIKE ? OR id.document_type LIKE ? OR v.registration_number LIKE ? OR vi.reference_no LIKE ?)' : ''}
             ORDER BY id.id DESC LIMIT 150`
          )
          .all(...cpParams, ...(status ? [status] : []), ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`] : []))
      : [];

  const vehicleDocs =
    !category || category === 'VEHICLE'
      ? db
          .prepare(
            `SELECT vd.*, 'VEHICLE' AS doc_category, vi.reference_no AS inspection_ref, vi.check_post_id,
                    v.registration_number, cp.name AS check_post_name,
                    (SELECT u.full_name FROM document_verifications dv JOIN users u ON u.id = dv.verified_by
                     WHERE dv.doc_category = 'VEHICLE' AND dv.doc_record_id = vd.id ORDER BY dv.id DESC LIMIT 1) AS last_verified_by,
                    (SELECT dv.verified_at FROM document_verifications dv
                     WHERE dv.doc_category = 'VEHICLE' AND dv.doc_record_id = vd.id ORDER BY dv.id DESC LIMIT 1) AS last_verified_at
             FROM vehicle_documents vd
             JOIN vehicle_inspections vi ON vi.id = vd.inspection_id
             JOIN vehicles v ON v.id = vd.vehicle_id
             JOIN check_posts cp ON cp.id = vi.check_post_id
             WHERE 1=1 ${cpFilter}
             ${status ? ' AND vd.verification_status = ?' : ''}
             ${q ? ' AND (vd.document_number LIKE ? OR vd.document_type LIKE ? OR v.registration_number LIKE ? OR vi.reference_no LIKE ?)' : ''}
             ORDER BY vd.id DESC LIMIT 150`
          )
          .all(...cpParams, ...(status ? [status] : []), ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`] : []))
      : [];

  const merged = [...identityDocs, ...vehicleDocs].map((d) => ({
    ...d,
    is_expired_flag: Boolean(d.expiry_date && d.expiry_date < today),
    external_api_verified: false,
  }));

  res.json({
    documents: merged,
    notice: 'Manual verification prototype workflow. No external government API (Vahan/Sarathi/UIDAI) is connected.',
  });
});

// Upload & register a new identity or vehicle document
router.post('/', requirePermissions('documents:verify'), upload.single('file'), (req, res) => {
  if (req.file) {
    const contentCheck = verifyUploadedFile(req.file);
    if (!contentCheck.valid) {
      require('node:fs').unlinkSync(req.file.path);
      return res.status(400).json({ error: contentCheck.reason });
    }
  }
  const db = getDb();
  const inspectionId = safeInt(req.body.inspection_id);
  const docCategory = req.body.doc_category === 'IDENTITY' ? 'IDENTITY' : 'VEHICLE';
  const documentType = String(req.body.document_type || '').trim();
  if (!inspectionId || !documentType) {
    return res.status(400).json({ error: 'inspection_id and document_type are required.' });
  }

  const insp = db.prepare('SELECT id, vehicle_id, check_post_id, status, reference_no FROM vehicle_inspections WHERE id = ?').get(inspectionId);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!canAccessCheckPost(req.user, insp.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized for this check post inspection.' });
  }
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({
      error: `Inspection ${insp.reference_no} is VERIFIED and immutable. Record clarifications through the inspection corrections log or a new linked inspection.`,
    });
  }

  const ocr = runOcrExtraction({
    mode: 'DOCUMENT',
    rawText: req.body.ocr_hint_text || req.body.document_number || '',
    originalFilename: req.file?.originalname || '',
  });

  const allowedStatuses = new Set(['PENDING', 'VERIFIED', 'EXPIRED', 'MISSING', 'INCONSISTENT', 'REQUIRES_MANUAL_REVIEW']);
  const today = new Date().toISOString().slice(0, 10);
  let status = allowedStatuses.has(req.body.verification_status) ? req.body.verification_status : 'PENDING';
  if (req.body.expiry_date && req.body.expiry_date < today && status === 'PENDING') {
    status = 'EXPIRED';
  }

  let newId;
  if (docCategory === 'IDENTITY') {
    const info = db
      .prepare(
        `INSERT INTO identity_documents
         (inspection_id, person_type, document_type, document_number, issuing_authority, issue_date, expiry_date, stored_filename, original_filename, ocr_extracted_text, ocr_fields_json, verification_status, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        inspectionId,
        req.body.person_type === 'PASSENGER' ? 'PASSENGER' : 'DRIVER',
        documentType,
        req.body.document_number || ocr.extracted_fields.document_number || null,
        req.body.issuing_authority || null,
        req.body.issue_date || null,
        req.body.expiry_date || null,
        req.file?.filename || null,
        req.file?.originalname || null,
        ocr.raw_preview,
        JSON.stringify(ocr.extracted_fields),
        status,
        req.body.remarks || null
      );
    newId = Number(info.lastInsertRowid);
  } else {
    const info = db
      .prepare(
        `INSERT INTO vehicle_documents
         (inspection_id, vehicle_id, document_type, document_number, issuing_authority, issue_date, expiry_date, stored_filename, original_filename, ocr_extracted_text, ocr_fields_json, verification_status, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        inspectionId,
        insp.vehicle_id,
        documentType,
        req.body.document_number || ocr.extracted_fields.document_number || null,
        req.body.issuing_authority || null,
        req.body.issue_date || null,
        req.body.expiry_date || null,
        req.file?.filename || null,
        req.file?.originalname || null,
        ocr.raw_preview,
        JSON.stringify(ocr.extracted_fields),
        status,
        req.body.remarks || null
      );
    newId = Number(info.lastInsertRowid);
  }

  db.prepare(
    `INSERT INTO document_verifications
     (inspection_id, doc_category, doc_record_id, previous_status, status, method, external_api_used, remarks, verified_by)
     VALUES (?, ?, ?, NULL, ?, 'MANUAL_VISUAL_CHECK', 0, ?, ?)`
  ).run(inspectionId, docCategory, newId, status, req.body.remarks || 'Initial manual record entry.', req.user.id);

  logAuditReq(req, 'DOCUMENT_RECORDED', docCategory === 'IDENTITY' ? 'IDENTITY_DOC' : 'VEHICLE_DOC', newId, { inspection_id: inspectionId, document_type: documentType, status });
  res.status(201).json({ id: newId, ocr, status, message: 'Document saved for manual verification workflow.' });
});

const verifySchema = z.object({
  doc_category: z.enum(['IDENTITY', 'VEHICLE']),
  status: z.enum(['PENDING', 'VERIFIED', 'EXPIRED', 'MISSING', 'INCONSISTENT', 'REQUIRES_MANUAL_REVIEW']),
  remarks: z.string().trim().max(500).optional().nullable(),
});

router.post('/:id/verify', requirePermissions('documents:verify'), validateBody(verifySchema), (req, res) => {
  const id = safeInt(req.params.id);
  const { doc_category, status, remarks } = req.validated;
  const db = getDb();
  const table = doc_category === 'IDENTITY' ? 'identity_documents' : 'vehicle_documents';
  const doc = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
  if (!doc) return res.status(404).json({ error: 'Document record not found.' });

  const insp = db.prepare('SELECT check_post_id, status, reference_no FROM vehicle_inspections WHERE id = ?').get(doc.inspection_id);
  if (!canAccessCheckPost(req.user, insp?.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized to verify this document.' });
  }
  if (insp?.status === 'VERIFIED') {
    return res.status(409).json({
      error: `Inspection ${insp.reference_no} is VERIFIED and immutable. Document verification cannot be altered after verification.`,
    });
  }

  db.prepare(`UPDATE ${table} SET verification_status = ?, remarks = COALESCE(?, remarks) WHERE id = ?`).run(
    status,
    remarks || null,
    id
  );
  db.prepare(
    `INSERT INTO document_verifications
     (inspection_id, doc_category, doc_record_id, previous_status, status, method, external_api_used, remarks, verified_by)
     VALUES (?, ?, ?, ?, ?, 'MANUAL_VISUAL_CHECK', 0, ?, ?)`
  ).run(doc.inspection_id, doc_category, id, doc.verification_status, status, remarks || null, req.user.id);

  logAuditReq(req, 'DOCUMENT_VERIFIED', table.toUpperCase(), id, { from: doc.verification_status, to: status, external_api_used: false });
  res.json({ message: `Manual verification status updated to ${status}.` });
});

router.get('/:category/:id/history', requirePermissions('inspections:read'), (req, res) => {
  const category = req.params.category === 'IDENTITY' ? 'IDENTITY' : 'VEHICLE';
  const id = safeInt(req.params.id);
  const db = getDb();
  const history = db
    .prepare(
      `SELECT dv.*, u.full_name AS verified_by_name, u.badge_number
       FROM document_verifications dv
       JOIN users u ON u.id = dv.verified_by
       WHERE dv.doc_category = ? AND dv.doc_record_id = ?
       ORDER BY dv.id DESC`
    )
    .all(category, id);
  res.json({ history });
});

module.exports = router;
