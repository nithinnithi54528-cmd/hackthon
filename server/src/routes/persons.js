const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db');
const { encryptField, decryptField, maskValue } = require('../security');
const { authenticate, requirePermissions, canViewFullPii, canAccessCheckPost } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');

const router = express.Router();
router.use(authenticate);

// Lookup driver details by Driving Licence number from local records
router.get('/dl-lookup', requirePermissions('persons:read'), (req, res) => {
  const dl = String(req.query.dl || '').trim();
  if (dl.length < 4) {
    return res.json({ found: false, driver: null });
  }
  const norm = dl.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const db = getDb();
  const row = db
    .prepare(
      `SELECT d.full_name, d.id_type, d.id_number_encrypted, d.id_number_masked,
              d.licence_number, d.licence_expiry, d.contact_encrypted, d.contact_masked,
              d.address_summary
       FROM drivers d
       WHERE REPLACE(REPLACE(UPPER(d.licence_number), '-', ''), ' ', '') = ?
       ORDER BY d.id DESC
       LIMIT 1`
    )
    .get(norm);

  if (!row) {
    return res.json({ found: false, driver: null });
  }

  return res.json({
    found: true,
    driver: {
      full_name: row.full_name,
      id_type: row.id_type || 'Driving Licence',
      id_number: decryptField(row.id_number_encrypted) || row.id_number_masked || '',
      licence_number: row.licence_number,
      licence_expiry: row.licence_expiry || '',
      contact: decryptField(row.contact_encrypted) || row.contact_masked || '',
      address_summary: row.address_summary || '',
    },
  });
});

// List Drivers & Passengers (respects RBAC PII masking)
router.get('/', requirePermissions('persons:read'), (req, res) => {
  const db = getDb();
  const q = (req.query.q || '').trim();
  const showFull = canViewFullPii(req.user) && req.query.reveal === 'true';

  const cpFilter =
    req.user.role_code === 'CHECKPOST_OFFICER'
      ? req.user.assignedCheckPostIds.length
        ? ` AND vi.check_post_id IN (${req.user.assignedCheckPostIds.map(() => '?').join(',')})`
        : ' AND 1=0'
      : '';
  const cpParams =
    req.user.role_code === 'CHECKPOST_OFFICER' ? [...req.user.assignedCheckPostIds] : [];

  const driverSql = `
    SELECT d.id, d.inspection_id, d.full_name, d.id_type, d.id_number_encrypted, d.id_number_masked,
           d.licence_number, d.licence_expiry, d.licence_issue_date, d.date_of_birth, d.blood_group, d.relation_name, d.contact_encrypted, d.contact_masked, d.address_summary, d.created_at,
           vi.reference_no AS inspection_ref, vi.inspection_date, v.registration_number, cp.name AS check_post_name
    FROM drivers d
    JOIN vehicle_inspections vi ON vi.id = d.inspection_id
    JOIN vehicles v ON v.id = vi.vehicle_id
    JOIN check_posts cp ON cp.id = vi.check_post_id
    WHERE 1=1 ${cpFilter}
    ${q ? ' AND (d.full_name LIKE ? OR d.licence_number LIKE ? OR v.registration_number LIKE ? OR vi.reference_no LIKE ?)' : ''}
    ORDER BY d.id DESC LIMIT 150
  `;
  const dParams = [...cpParams, ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`] : [])];
  const driversRaw = db.prepare(driverSql).all(...dParams);

  const passengerSql = `
    SELECT p.id, p.inspection_id, p.full_name, p.relation_or_role, p.id_type, p.id_number_encrypted, p.id_number_masked,
           p.contact_encrypted, p.contact_masked, p.remarks, p.created_at,
           vi.reference_no AS inspection_ref, vi.inspection_date, v.registration_number, cp.name AS check_post_name
    FROM passengers p
    JOIN vehicle_inspections vi ON vi.id = p.inspection_id
    JOIN vehicles v ON v.id = vi.vehicle_id
    JOIN check_posts cp ON cp.id = vi.check_post_id
    WHERE 1=1 ${cpFilter}
    ${q ? ' AND (p.full_name LIKE ? OR v.registration_number LIKE ? OR vi.reference_no LIKE ?)' : ''}
    ORDER BY p.id DESC LIMIT 150
  `;
  const pParams = [...cpParams, ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [])];
  const passengersRaw = db.prepare(passengerSql).all(...pParams);

  if (showFull) {
    logAuditReq(req, 'PII_VIEW_UNMASKED', 'PERSONS', 'directory');
  }

  const drivers = driversRaw.map(({ id_number_encrypted, contact_encrypted, ...rest }) => ({
    ...rest,
    id_number_display: showFull ? decryptField(id_number_encrypted) || rest.id_number_masked : rest.id_number_masked,
    contact_display: showFull ? decryptField(contact_encrypted) || rest.contact_masked : rest.contact_masked,
  }));

  const passengers = passengersRaw.map(({ id_number_encrypted, contact_encrypted, ...rest }) => ({
    ...rest,
    id_number_display: showFull ? decryptField(id_number_encrypted) || rest.id_number_masked : rest.id_number_masked,
    contact_display: showFull ? decryptField(contact_encrypted) || rest.contact_masked : rest.contact_masked,
  }));

  res.json({ drivers, passengers, can_reveal_pii: canViewFullPii(req.user) });
});

const driverSchema = z.object({
  inspection_id: z.number().int().positive(),
  full_name: z.string().trim().min(2).max(120),
  id_type: z.string().trim().max(50).optional().nullable(),
  id_number: z.string().trim().max(60).optional().nullable(),
  licence_number: z.string().trim().max(60).optional().nullable(),
  licence_expiry: z.string().trim().max(20).optional().nullable(),
  licence_issue_date: z.string().trim().max(20).optional().nullable(),
  date_of_birth: z.string().trim().max(20).optional().nullable(),
  blood_group: z.string().trim().max(10).optional().nullable(),
  relation_name: z.string().trim().max(120).optional().nullable(),
  contact: z.string().trim().max(25).optional().nullable(),
  address_summary: z.string().trim().max(200).optional().nullable(),
});

router.post('/drivers', requirePermissions('persons:write'), validateBody(driverSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();
  const insp = db.prepare('SELECT id, check_post_id, status, reference_no FROM vehicle_inspections WHERE id = ?').get(d.inspection_id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!canAccessCheckPost(req.user, insp.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized for this check post inspection.' });
  }
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({ error: `Inspection ${insp.reference_no} is VERIFIED and immutable. Add clarifications via corrections or a new linked inspection.` });
  }
  const info = db
    .prepare(
      `INSERT INTO drivers (inspection_id, full_name, id_type, id_number_encrypted, id_number_masked, licence_number, licence_expiry, licence_issue_date, date_of_birth, blood_group, relation_name, contact_encrypted, contact_masked, address_summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.inspection_id,
      d.full_name,
      d.id_type || null,
      d.id_number ? encryptField(d.id_number) : null,
      d.id_number ? maskValue(d.id_number, 4) : null,
      d.licence_number || null,
      d.licence_expiry || null,
      d.licence_issue_date || null,
      d.date_of_birth || null,
      d.blood_group || null,
      d.relation_name || null,
      d.contact ? encryptField(d.contact) : null,
      d.contact ? maskValue(d.contact, 4) : null,
      d.address_summary || null
    );
  logAuditReq(req, 'DRIVER_RECORDED', 'DRIVER', info.lastInsertRowid, { inspection_id: d.inspection_id });
  res.status(201).json({ id: Number(info.lastInsertRowid), message: 'Driver details saved securely.' });
});

const passengerSchema = z.object({
  inspection_id: z.number().int().positive(),
  full_name: z.string().trim().min(2).max(120),
  relation_or_role: z.string().trim().max(60).optional().nullable(),
  id_type: z.string().trim().max(50).optional().nullable(),
  id_number: z.string().trim().max(60).optional().nullable(),
  contact: z.string().trim().max(25).optional().nullable(),
  remarks: z.string().trim().max(250).optional().nullable(),
});

router.post('/passengers', requirePermissions('persons:write'), validateBody(passengerSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();
  const insp = db.prepare('SELECT id, check_post_id, status, reference_no FROM vehicle_inspections WHERE id = ?').get(d.inspection_id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!canAccessCheckPost(req.user, insp.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized for this check post inspection.' });
  }
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({ error: `Inspection ${insp.reference_no} is VERIFIED and immutable. Add clarifications via corrections or a new linked inspection.` });
  }
  const info = db
    .prepare(
      `INSERT INTO passengers (inspection_id, full_name, relation_or_role, id_type, id_number_encrypted, id_number_masked, contact_encrypted, contact_masked, remarks)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.inspection_id,
      d.full_name,
      d.relation_or_role || null,
      d.id_type || null,
      d.id_number ? encryptField(d.id_number) : null,
      d.id_number ? maskValue(d.id_number, 4) : null,
      d.contact ? encryptField(d.contact) : null,
      d.contact ? maskValue(d.contact, 4) : null,
      d.remarks || null
    );
  logAuditReq(req, 'PASSENGER_RECORDED', 'PASSENGER', info.lastInsertRowid, { inspection_id: d.inspection_id });
  res.status(201).json({ id: Number(info.lastInsertRowid), message: 'Passenger details saved securely.' });
});

module.exports = router;
