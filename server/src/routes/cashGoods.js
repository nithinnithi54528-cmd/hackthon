const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db');
const { generateRefNo } = require('../security');
const { authenticate, requirePermissions, canAccessCheckPost } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');
const { notifyCommandCenter } = require('../services/notifications');
const { emitEvent } = require('../services/realtime');

const router = express.Router();
router.use(authenticate);

function getCashThreshold(db) {
  const row = db.prepare("SELECT value FROM system_configs WHERE key = 'CASH_ALERT_THRESHOLD_INR'").get();
  return row ? Number(row.value) || 50000 : 50000;
}

// Unified overview endpoint returning all 4 tabs data
router.get('/', requirePermissions('inspections:read'), (req, res) => {
  const db = getDb();
  const cpFilter =
    req.user.role_code === 'CHECKPOST_OFFICER'
      ? req.user.assignedCheckPostIds.length
        ? ` AND vi.check_post_id IN (${req.user.assignedCheckPostIds.map(() => '?').join(',')})`
        : ' AND 1=0'
      : '';
  const cpParams = req.user.role_code === 'CHECKPOST_OFFICER' ? [...req.user.assignedCheckPostIds] : [];

  const cash = db
    .prepare(
      `SELECT ci.*, vi.reference_no AS inspection_ref, vi.inspection_date, v.registration_number, cp.name AS check_post_name, u.full_name AS recorded_by_name
       FROM cash_inspections ci
       JOIN vehicle_inspections vi ON vi.id = ci.inspection_id
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       JOIN users u ON u.id = ci.recorded_by
       WHERE 1=1 ${cpFilter}
       ORDER BY ci.id DESC`
    )
    .all(...cpParams);

  const goods = db
    .prepare(
      `SELECT gi.*, vi.reference_no AS inspection_ref, vi.inspection_date, v.registration_number, cp.name AS check_post_name, u.full_name AS recorded_by_name
       FROM goods_inspections gi
       JOIN vehicle_inspections vi ON vi.id = gi.inspection_id
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       JOIN users u ON u.id = gi.recorded_by
       WHERE 1=1 ${cpFilter}
       ORDER BY gi.id DESC`
    )
    .all(...cpParams);

  const prohibited = db
    .prepare(
      `SELECT pm.*, vi.reference_no AS inspection_ref, vi.inspection_date, v.registration_number, cp.name AS check_post_name, u.full_name AS recorded_by_name
       FROM prohibited_material_records pm
       JOIN vehicle_inspections vi ON vi.id = pm.inspection_id
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       JOIN users u ON u.id = pm.recorded_by
       WHERE 1=1 ${cpFilter}
       ORDER BY pm.id DESC`
    )
    .all(...cpParams);

  const seizures = db
    .prepare(
      `SELECT sr.*, vi.reference_no AS inspection_ref, v.registration_number, cp.name AS check_post_name,
              u.full_name AS inspecting_officer_name, ap.full_name AS approved_by_name
       FROM seizure_records sr
       JOIN vehicle_inspections vi ON vi.id = sr.inspection_id
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       JOIN users u ON u.id = sr.inspecting_officer
       LEFT JOIN users ap ON ap.id = sr.approved_by
       WHERE 1=1 ${cpFilter}
       ORDER BY sr.id DESC`
    )
    .all(...cpParams);

  res.json({
    cash,
    goods,
    prohibited,
    seizures,
    cash_threshold_inr: getCashThreshold(db),
  });
});

// Cash record
const cashSchema = z.object({
  inspection_id: z.number().int().positive(),
  declared_amount: z.number().min(0),
  observed_amount: z.number().min(0),
  purpose: z.string().trim().max(250).optional().nullable(),
  supporting_doc_ref: z.string().trim().max(150).optional().nullable(),
  remarks: z.string().trim().max(500).optional().nullable(),
});

router.post('/cash', requirePermissions('cashgoods:manage'), validateBody(cashSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();
  const insp = db
    .prepare(
      `SELECT vi.id, vi.check_post_id, vi.reference_no, vi.status, v.registration_number, cp.name AS check_post_name
       FROM vehicle_inspections vi
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       WHERE vi.id = ?`
    )
    .get(d.inspection_id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!canAccessCheckPost(req.user, insp.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized for this check post inspection.' });
  }
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({ error: `Inspection ${insp.reference_no} is VERIFIED and immutable. Record new cash observations on a new linked inspection or via corrections.` });
  }

  const threshold = getCashThreshold(db);
  const flagged = d.observed_amount >= threshold || d.observed_amount !== d.declared_amount ? 1 : 0;

  const info = db
    .prepare(
      `INSERT INTO cash_inspections (inspection_id, declared_amount, observed_amount, purpose, supporting_doc_ref, threshold_flagged, remarks, recorded_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
    )
    .run(d.inspection_id, d.declared_amount, d.observed_amount, d.purpose || null, d.supporting_doc_ref || null, flagged, d.remarks || null, req.user.id);

  if (flagged) {
    notifyCommandCenter({
      title: `Cash Inspection Alert: ${insp.registration_number}`,
      message: `₹${d.observed_amount.toLocaleString('en-IN')} observed (declared ₹${d.declared_amount.toLocaleString('en-IN')}) at ${insp.check_post_name} (${insp.reference_no}). Requires officer review.`,
      severity: 'WARNING',
      category: 'CASH_ALERT',
      entityType: 'INSPECTION',
      entityId: insp.id,
    });
  }

  logAuditReq(req, 'CASH_INSPECTION_RECORDED', 'CASH_INSPECTION', info.lastInsertRowid, { inspection_id: d.inspection_id, observed: d.observed_amount, flagged });
  emitEvent('cashgoods:updated', { type: 'cash', inspection_id: d.inspection_id });
  res.status(201).json({ id: Number(info.lastInsertRowid), threshold_flagged: Boolean(flagged), message: 'Cash inspection recorded.' });
});

// Goods record
const goodsSchema = z.object({
  inspection_id: z.number().int().positive(),
  goods_category: z.string().trim().min(2).max(100),
  description: z.string().trim().min(2).max(500),
  quantity: z.string().trim().min(1).max(80),
  estimated_value: z.number().min(0).default(0),
  commercial_details: z.string().trim().max(300).optional().nullable(),
  purpose: z.string().trim().max(250).optional().nullable(),
  supporting_doc_ref: z.string().trim().max(150).optional().nullable(),
  remarks: z.string().trim().max(500).optional().nullable(),
});

router.post('/goods', requirePermissions('cashgoods:manage'), validateBody(goodsSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();
  const insp = db.prepare('SELECT id, check_post_id, status, reference_no FROM vehicle_inspections WHERE id = ?').get(d.inspection_id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!canAccessCheckPost(req.user, insp.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized for this check post inspection.' });
  }
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({ error: `Inspection ${insp.reference_no} is VERIFIED and immutable. Record new goods observations on a new linked inspection.` });
  }
  const info = db
    .prepare(
      `INSERT INTO goods_inspections (inspection_id, goods_category, description, quantity, estimated_value, commercial_details, purpose, supporting_doc_ref, remarks, recorded_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    )
    .run(d.inspection_id, d.goods_category, d.description, d.quantity, d.estimated_value, d.commercial_details || null, d.purpose || null, d.supporting_doc_ref || null, d.remarks || null, req.user.id);

  logAuditReq(req, 'GOODS_INSPECTION_RECORDED', 'GOODS_INSPECTION', info.lastInsertRowid, { inspection_id: d.inspection_id, category: d.goods_category });
  emitEvent('cashgoods:updated', { type: 'goods', inspection_id: d.inspection_id });
  res.status(201).json({ id: Number(info.lastInsertRowid), message: 'Goods inspection recorded.' });
});

// Prohibited material record
const prohSchema = z.object({
  inspection_id: z.number().int().positive(),
  category: z.enum(['ILLEGAL_CASH', 'LIQUOR', 'DRUGS', 'WEAPONS', 'OTHER_PROHIBITED']),
  suspected_item: z.string().trim().min(2).max(400),
  quantity: z.string().trim().max(80).optional().nullable(),
  estimated_value: z.number().min(0).default(0),
  remarks: z.string().trim().max(500).optional().nullable(),
});

router.post('/prohibited', requirePermissions('cashgoods:manage'), validateBody(prohSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();
  const insp = db
    .prepare(
      `SELECT vi.id, vi.check_post_id, vi.reference_no, vi.status, v.registration_number, cp.name AS check_post_name
       FROM vehicle_inspections vi
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       WHERE vi.id = ?`
    )
    .get(d.inspection_id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!canAccessCheckPost(req.user, insp.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized for this check post inspection.' });
  }
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({ error: `Inspection ${insp.reference_no} is VERIFIED and immutable. Record prohibited material observations on a new linked inspection.` });
  }
  const info = db
    .prepare(
      `INSERT INTO prohibited_material_records (inspection_id, category, suspected_item, quantity, estimated_value, remarks, recorded_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
    )
    .run(d.inspection_id, d.category, d.suspected_item, d.quantity || null, d.estimated_value, d.remarks || null, req.user.id);

  notifyCommandCenter({
    title: `Suspected Prohibited Material: ${d.category}`,
    message: `${d.suspected_item} reported for legal examination at ${insp.check_post_name} (${insp.registration_number}). Not proof of violation.`,
    severity: 'CRITICAL',
    category: 'PROHIBITED_ALERT',
    entityType: 'INSPECTION',
    entityId: insp.id,
  });

  logAuditReq(req, 'PROHIBITED_RECORDED', 'PROHIBITED_MATERIAL', info.lastInsertRowid, { category: d.category, inspection_id: d.inspection_id });
  emitEvent('cashgoods:updated', { type: 'prohibited', inspection_id: d.inspection_id });
  res.status(201).json({
    id: Number(info.lastInsertRowid),
    message: 'Suspected item recorded for authorized legal examination (not proof of violation).',
  });
});

// Seizure / Detention record
const seizureSchema = z.object({
  inspection_id: z.number().int().positive(),
  action_type: z.enum(['DETAINED', 'SEIZED', 'REFERRED_FOR_EXAMINATION']),
  item_description: z.string().trim().min(3).max(500),
  quantity: z.string().trim().max(80).optional().nullable(),
  estimated_value: z.number().min(0).default(0),
  legal_procedure_ref: z.string().trim().max(150).optional().nullable(),
  remarks: z.string().trim().max(500).optional().nullable(),
});

router.post('/seizures', requirePermissions('cashgoods:manage'), validateBody(seizureSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();
  const insp = db.prepare('SELECT id, check_post_id, reference_no, status FROM vehicle_inspections WHERE id = ?').get(d.inspection_id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!canAccessCheckPost(req.user, insp.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized for this check post inspection.' });
  }
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({ error: `Inspection ${insp.reference_no} is VERIFIED and immutable. Record seizure/detention on a new linked inspection.` });
  }
  const refNo = generateRefNo('SZR');
  const info = db
    .prepare(
      `INSERT INTO seizure_records (reference_no, inspection_id, action_type, item_description, quantity, estimated_value, legal_procedure_ref, action_status, inspecting_officer, remarks, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_SUPERVISORY_APPROVAL', ?, ?, 0)`
    )
    .run(refNo, d.inspection_id, d.action_type, d.item_description, d.quantity || null, d.estimated_value, d.legal_procedure_ref || null, req.user.id, d.remarks || null);

  notifyCommandCenter({
    title: `Supervisory Approval Needed: ${refNo}`,
    message: `${d.action_type} record created for ${d.item_description} (${insp.reference_no}).`,
    severity: 'WARNING',
    category: 'APPROVAL',
    entityType: 'SEIZURE',
    entityId: Number(info.lastInsertRowid),
  });

  logAuditReq(req, 'SEIZURE_RECORDED', 'SEIZURE', info.lastInsertRowid, { reference_no: refNo, action_type: d.action_type });
  res.status(201).json({ id: Number(info.lastInsertRowid), reference_no: refNo, message: 'Detention/seizure record logged pending supervisory approval.' });
});

const approveSeizureSchema = z.object({
  decision: z.enum(['APPROVED', 'RETURNED_FOR_REVIEW', 'REJECTED']),
  remarks: z.string().trim().min(2).max(500),
});

router.post('/seizures/:id/approve', requirePermissions('seizures:approve'), validateBody(approveSeizureSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const { decision, remarks } = req.validated;
  const db = getDb();
  const row = db.prepare('SELECT * FROM seizure_records WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Seizure record not found.' });

  db.prepare(
    "UPDATE seizure_records SET action_status = ?, approved_by = ?, approved_at = datetime('now'), remarks = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(decision, req.user.id, remarks, id);

  db.prepare(
    "INSERT INTO supervisory_approvals (entity_type, entity_id, decision, remarks, approved_by) VALUES ('SEIZURE', ?, ?, ?, ?)"
  ).run(id, decision, remarks, req.user.id);

  logAuditReq(req, 'SEIZURE_APPROVAL', 'SEIZURE', id, { decision });
  res.json({ message: `Supervisory decision recorded: ${decision}.` });
});

module.exports = router;
