const crypto = require('node:crypto');
const express = require('express');
const { z } = require('zod');
const config = require('../config');
const { getDb } = require('../db');
const { encryptField, decryptField } = require('../security');
const { authenticate, requirePermissions, canAccessCheckPost } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { upload, verifyUploadedFile } = require('../middleware/upload');
const { logAuditReq } = require('../services/audit');
const { runOcrExtraction } = require('../services/ai');

const router = express.Router();

function isAadhaarDocType(type) {
  return ['aadhaar', 'aadhar', 'adhaar', 'adhar'].includes(String(type || '').trim().toLowerCase());
}

function normalizeName(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAadhaar(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length === 12 ? digits : '';
}

function maskAadhaar(digits) {
  return digits ? `XXXX XXXX ${digits.slice(-4)}` : null;
}

function signPassCode(passCode) {
  return crypto
    .createHmac('sha256', config.jwtSecret)
    .update(`identity-pass:${passCode}`)
    .digest('hex')
    .slice(0, 32);
}

function hasValidPassSignature(passCode, token) {
  if (!passCode || !token) return false;
  const expected = Buffer.from(signPassCode(passCode), 'utf8');
  const actual = Buffer.from(String(token), 'utf8');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function resolveIdentityPerson(db, { inspectionId, personType, personId }) {
  const table = personType === 'PASSENGER' ? 'passengers' : 'drivers';
  if (personId) {
    return db.prepare(`SELECT * FROM ${table} WHERE id = ? AND inspection_id = ?`).get(personId, inspectionId) || null;
  }
  const rows = db.prepare(`SELECT * FROM ${table} WHERE inspection_id = ? ORDER BY id`).all(inspectionId);
  if (rows.length === 1) return rows[0];
  if (personType !== 'PASSENGER' && rows.length > 0) return rows[0];
  return null;
}

function evaluateAadhaarMatch(db, doc) {
  const personType = doc.person_type === 'PASSENGER' ? 'PASSENGER' : 'DRIVER';
  const person = resolveIdentityPerson(db, {
    inspectionId: doc.inspection_id,
    personType,
    personId: doc.person_id,
  });
  const rawNumber = doc.document_number_encrypted ? decryptField(doc.document_number_encrypted) : doc.document_number;
  const aadhaarDigits = normalizeAadhaar(rawNumber);
  const personHasAadhaar = Boolean(person && isAadhaarDocType(person.id_type));
  const personDigits = personHasAadhaar && person.id_number_encrypted ? normalizeAadhaar(decryptField(person.id_number_encrypted)) : '';
  const holderName = String(doc.holder_name || '').trim();
  const nameMatched = Boolean(person && holderName && normalizeName(holderName) === normalizeName(person.full_name));
  const aadhaarMatched = Boolean(personHasAadhaar && aadhaarDigits && personDigits && aadhaarDigits === personDigits);
  const reasons = [];
  if (!person) reasons.push('No linked driver/passenger record found for this Aadhaar document.');
  if (person && !holderName) reasons.push('Aadhaar holder name is missing.');
  if (person && holderName && !nameMatched) {
    reasons.push(`Aadhaar name "${holderName}" does not match linked person "${person.full_name}".`);
  }
  if (person && !aadhaarDigits) reasons.push('Aadhaar number must be exactly 12 digits.');
  if (person && !personHasAadhaar) {
    reasons.push(`Linked person "${person.full_name}" is registered with ${person.id_type || 'another ID type'}, not Aadhaar.`);
  } else if (person && aadhaarDigits && !personDigits) {
    reasons.push(`Linked person "${person.full_name}" has no valid 12-digit Aadhaar number on record.`);
  }
  if (person && aadhaarDigits && personDigits && !aadhaarMatched) {
    reasons.push(`Aadhaar number does not match the linked person's recorded ID (${person.id_number_masked || 'on record'}).`);
  }
  return {
    matched: Boolean(person && nameMatched && aadhaarMatched),
    name_matched: nameMatched,
    aadhaar_matched: aadhaarMatched,
    holder_name: holderName || null,
    person_id: person?.id || null,
    person_name: person?.full_name || null,
    reasons,
  };
}

function issueIdentityPass(db, { documentId, inspectionId, personType, personId, personName, aadhaarMasked, issuedBy }) {
  const existing = db
    .prepare('SELECT * FROM identity_verification_passes WHERE document_id = ? ORDER BY id DESC LIMIT 1')
    .get(documentId);
  if (existing) {
    if (existing.status !== 'ACTIVE' || existing.match_status !== 'MATCHED') {
      db.prepare(
        `UPDATE identity_verification_passes
         SET status = 'ACTIVE', match_status = 'MATCHED', issued_by = ?, issued_at = datetime('now'), revoked_at = NULL
         WHERE id = ?`
      ).run(issuedBy, existing.id);
    }
    return db.prepare('SELECT * FROM identity_verification_passes WHERE id = ?').get(existing.id);
  }
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const passCode = `IDP-${datePart}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const info = db
    .prepare(
      `INSERT INTO identity_verification_passes
       (pass_code, document_id, inspection_id, person_type, person_id, person_name, aadhaar_masked, match_status, status, issued_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'MATCHED', 'ACTIVE', ?)`
    )
    .run(passCode, documentId, inspectionId, personType, personId || null, personName, aadhaarMasked, issuedBy);
  return db.prepare('SELECT * FROM identity_verification_passes WHERE id = ?').get(info.lastInsertRowid);
}

function serializePass(pass) {
  if (!pass) return null;
  return { ...pass, signature: signPassCode(pass.pass_code) };
}

function getPassByCode(db, passCode) {
  return (
    db
      .prepare(
        `SELECT pv.*, u.full_name AS verified_by_name, u.badge_number AS verified_by_badge,
                cp.name AS check_post_name, vi.reference_no AS inspection_ref, vi.check_post_id,
                v.registration_number
         FROM identity_verification_passes pv
         JOIN users u ON u.id = pv.issued_by
         JOIN vehicle_inspections vi ON vi.id = pv.inspection_id
         JOIN vehicles v ON v.id = vi.vehicle_id
         JOIN check_posts cp ON cp.id = vi.check_post_id
         WHERE pv.pass_code = ?`
      )
      .get(passCode) || null
  );
}

// Public QR verification lookup — reveals only masked identity data and requires the signed pass token.
router.get('/public/passes/:passCode', (req, res) => {
  const db = getDb();
  const pass = getPassByCode(db, req.params.passCode);
  const token = req.query.token || req.query.sig;
  if (!pass || !hasValidPassSignature(pass.pass_code, token)) {
    return res.status(404).json({ valid: false, error: 'QR pass could not be verified. The code or signature is invalid.' });
  }
  res.json({
    valid: pass.status === 'ACTIVE' && pass.match_status === 'MATCHED',
    pass: {
      pass_code: pass.pass_code,
      status: pass.status,
      match_status: pass.match_status,
      person_name: pass.person_name,
      aadhaar_masked: pass.aadhaar_masked,
      issued_at: pass.issued_at,
      verified_by_name: pass.verified_by_name,
      verified_by_badge: pass.verified_by_badge,
      inspection_ref: pass.inspection_ref,
      check_post_name: pass.check_post_name,
      registration_number: pass.registration_number,
    },
  });
});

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
                     WHERE dv.doc_category = 'IDENTITY' AND dv.doc_record_id = id.id ORDER BY dv.id DESC LIMIT 1) AS last_verified_at,
                    (SELECT pv.pass_code FROM identity_verification_passes pv
                     WHERE pv.document_id = id.id AND pv.status = 'ACTIVE' ORDER BY pv.id DESC LIMIT 1) AS pass_code,
                    (SELECT pv.issued_at FROM identity_verification_passes pv
                     WHERE pv.document_id = id.id AND pv.status = 'ACTIVE' ORDER BY pv.id DESC LIMIT 1) AS pass_issued_at
             FROM identity_documents id
             JOIN vehicle_inspections vi ON vi.id = id.inspection_id
             JOIN vehicles v ON v.id = vi.vehicle_id
             JOIN check_posts cp ON cp.id = vi.check_post_id
             WHERE 1=1 ${cpFilter}
             ${status ? ' AND id.verification_status = ?' : ''}
             ${q ? ' AND (id.document_number LIKE ? OR id.document_type LIKE ? OR id.holder_name LIKE ? OR v.registration_number LIKE ? OR vi.reference_no LIKE ?)' : ''}
             ORDER BY id.id DESC LIMIT 150`
          )
          .all(...cpParams, ...(status ? [status] : []), ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`] : []))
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

  const merged = [
    ...identityDocs.map((d) => {
      const aadhaar_match = isAadhaarDocType(d.document_type) ? evaluateAadhaarMatch(db, d) : null;
      const { document_number_encrypted, ...rest } = d;
      return { ...rest, aadhaar_match };
    }),
    ...vehicleDocs.map((d) => ({ ...d, aadhaar_match: null })),
  ].map((d) => ({
    ...d,
    is_expired_flag: Boolean(d.expiry_date && d.expiry_date < today),
    external_api_verified: false,
  }));

  res.json({
    documents: merged,
    notice: 'Manual verification prototype workflow. No external government API (Vahan/Sarathi/UIDAI) is connected.',
  });
});

// Retrieve an issued identity verification pass (QR payload token included for print/re-open)
router.get('/passes/:passCode', requirePermissions('inspections:read'), (req, res) => {
  const db = getDb();
  const pass = getPassByCode(db, req.params.passCode);
  if (!pass) return res.status(404).json({ error: 'Identity verification pass not found.' });
  if (!canAccessCheckPost(req.user, pass.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized to view this verification pass.' });
  }
  res.json({ pass: serializePass(pass) });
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

  const allowedStatuses = new Set(['PENDING', 'VERIFIED', 'EXPIRED', 'MISSING', 'INCONSISTENT', 'REQUIRES_MANUAL_REVIEW']);
  const today = new Date().toISOString().slice(0, 10);
  let status = allowedStatuses.has(req.body.verification_status) ? req.body.verification_status : 'PENDING';
  if (req.body.expiry_date && req.body.expiry_date < today && status === 'PENDING') {
    status = 'EXPIRED';
  }

  const isIdentity = docCategory === 'IDENTITY';
  const personType = req.body.person_type === 'PASSENGER' ? 'PASSENGER' : 'DRIVER';
  const aadhaarDoc = isIdentity && isAadhaarDocType(documentType);
  // Never feed raw Aadhaar digits into OCR storage; masked value is the only Aadhaar representation kept in plaintext.
  const ocr = runOcrExtraction({
    mode: 'DOCUMENT',
    rawText: aadhaarDoc ? '' : req.body.ocr_hint_text || req.body.document_number || '',
    originalFilename: req.file?.originalname || '',
  });
  const holderName = String(req.body.holder_name || '').trim() || null;
  const requestedPersonId = safeInt(req.body.person_id);
  let linkedPerson = null;
  let storedNumber = req.body.document_number || ocr.extracted_fields.document_number || null;
  let storedEncrypted = null;
  let match = null;
  let remarks = req.body.remarks || null;

  if (isIdentity) {
    if (requestedPersonId) {
      linkedPerson = resolveIdentityPerson(db, { inspectionId, personType, personId: requestedPersonId });
      if (!linkedPerson) {
        return res.status(400).json({ error: `Selected ${personType.toLowerCase()} record does not belong to this inspection.` });
      }
    } else {
      linkedPerson = resolveIdentityPerson(db, { inspectionId, personType, personId: null });
    }

    if (aadhaarDoc) {
      if (!linkedPerson) {
        return res.status(400).json({
          error: `Select the linked ${personType.toLowerCase()} record for this inspection before recording an Aadhaar document.`,
        });
      }
      if (!holderName || holderName.length < 2) {
        return res.status(400).json({ error: 'Name on Aadhaar is required for Aadhaar verification.' });
      }
      const digits = normalizeAadhaar(req.body.document_number || ocr.extracted_fields.document_number);
      if (!digits) {
        return res.status(400).json({ error: 'Aadhaar number must be exactly 12 digits.' });
      }
      match = evaluateAadhaarMatch(db, {
        inspection_id: inspectionId,
        person_type: personType,
        person_id: linkedPerson.id,
        holder_name: holderName,
        document_number: digits,
        document_number_encrypted: null,
      });
      if (status === 'VERIFIED' && !match.matched) {
        return res.status(400).json({ error: `Aadhaar verification blocked: ${match.reasons.join(' ')}`, aadhaar_match: match });
      }
      if (!match.matched) {
        if (status === 'PENDING') status = 'INCONSISTENT';
        remarks = [remarks, `Aadhaar mismatch: ${match.reasons.join(' ')}`].filter(Boolean).join(' ');
      }
      storedNumber = maskAadhaar(digits);
      storedEncrypted = encryptField(digits);
    }
  }

  let newId;
  let pass = null;
  if (isIdentity) {
    const info = db
      .prepare(
        `INSERT INTO identity_documents
         (inspection_id, person_type, person_id, document_type, document_number, holder_name, document_number_encrypted, issuing_authority, issue_date, expiry_date, stored_filename, original_filename, ocr_extracted_text, ocr_fields_json, verification_status, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        inspectionId,
        personType,
        linkedPerson?.id || null,
        documentType,
        storedNumber,
        holderName,
        storedEncrypted,
        req.body.issuing_authority || null,
        req.body.issue_date || null,
        req.body.expiry_date || null,
        req.file?.filename || null,
        req.file?.originalname || null,
        ocr.raw_preview,
        JSON.stringify(ocr.extracted_fields),
        status,
        remarks
      );
    newId = Number(info.lastInsertRowid);
    if (aadhaarDoc && status === 'VERIFIED' && match?.matched && linkedPerson) {
      pass = issueIdentityPass(db, {
        documentId: newId,
        inspectionId,
        personType,
        personId: linkedPerson.id,
        personName: linkedPerson.full_name,
        aadhaarMasked: storedNumber,
        issuedBy: req.user.id,
      });
    }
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
        remarks
      );
    newId = Number(info.lastInsertRowid);
  }

  db.prepare(
    `INSERT INTO document_verifications
     (inspection_id, doc_category, doc_record_id, previous_status, status, method, external_api_used, remarks, verified_by)
     VALUES (?, ?, ?, NULL, ?, 'MANUAL_VISUAL_CHECK', 0, ?, ?)`
  ).run(inspectionId, docCategory, newId, status, remarks || 'Initial manual record entry.', req.user.id);

  if (pass) {
    logAuditReq(req, 'IDENTITY_QR_PASS_GENERATED', 'IDENTITY_VERIFICATION_PASS', pass.id, {
      pass_code: pass.pass_code,
      document_id: newId,
      person_id: linkedPerson?.id || null,
    });
  }
  logAuditReq(req, 'DOCUMENT_RECORDED', docCategory === 'IDENTITY' ? 'IDENTITY_DOC' : 'VEHICLE_DOC', newId, {
    inspection_id: inspectionId,
    document_type: documentType,
    status,
    aadhaar_matched: match ? match.matched : null,
  });
  const message = pass
    ? 'Aadhaar name and number matched. Document verified and QR verification pass generated.'
    : aadhaarDoc && match && !match.matched
      ? 'Document recorded as INCONSISTENT: Aadhaar name/number does not match the linked person.'
      : 'Document saved for manual verification workflow.';
  res.status(201).json({ id: newId, ocr, status, aadhaar_match: match, pass: serializePass(pass), message });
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

  const isAadhaar = doc_category === 'IDENTITY' && isAadhaarDocType(doc.document_type);
  let match = null;
  if (isAadhaar) {
    match = evaluateAadhaarMatch(db, doc);
    if (status === 'VERIFIED' && !match.matched) {
      return res.status(400).json({
        error: `Aadhaar verification blocked: ${match.reasons.join(' ')}`,
        aadhaar_match: match,
      });
    }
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

  let pass = null;
  if (isAadhaar) {
    if (status === 'VERIFIED' && match?.matched) {
      const person = resolveIdentityPerson(db, {
        inspectionId: doc.inspection_id,
        personType: doc.person_type,
        personId: doc.person_id,
      });
      const rawNumber = doc.document_number_encrypted ? decryptField(doc.document_number_encrypted) : doc.document_number;
      const digits = normalizeAadhaar(rawNumber);
      const masked = /X{2,}/i.test(String(doc.document_number || '')) ? doc.document_number : maskAadhaar(digits);
      pass = issueIdentityPass(db, {
        documentId: id,
        inspectionId: doc.inspection_id,
        personType: doc.person_type === 'PASSENGER' ? 'PASSENGER' : 'DRIVER',
        personId: person?.id || null,
        personName: person?.full_name || match.person_name,
        aadhaarMasked: masked || 'XXXX XXXX XXXX',
        issuedBy: req.user.id,
      });
      db.prepare(
        `UPDATE identity_documents
         SET person_id = COALESCE(person_id, ?), document_number = ?, document_number_encrypted = COALESCE(document_number_encrypted, ?)
         WHERE id = ?`
      ).run(person?.id || null, masked, digits ? encryptField(digits) : null, id);
      logAuditReq(req, 'IDENTITY_QR_PASS_GENERATED', 'IDENTITY_VERIFICATION_PASS', pass.id, {
        pass_code: pass.pass_code,
        document_id: id,
        person_id: person?.id || null,
      });
    } else {
      db.prepare(
        "UPDATE identity_verification_passes SET status = 'REVOKED', revoked_at = datetime('now') WHERE document_id = ? AND status = 'ACTIVE'"
      ).run(id);
    }
  }

  logAuditReq(req, 'DOCUMENT_VERIFIED', table.toUpperCase(), id, {
    from: doc.verification_status,
    to: status,
    external_api_used: false,
    aadhaar_matched: match ? match.matched : null,
  });
  const message = pass
    ? 'Aadhaar name and number matched. Document verified and QR verification pass generated.'
    : `Manual verification status updated to ${status}.`;
  res.json({ message, aadhaar_match: match, pass: serializePass(pass) });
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
