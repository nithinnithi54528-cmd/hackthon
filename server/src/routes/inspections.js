const express = require('express');
const { z } = require('zod');
const { getDb, withTransaction } = require('../db');
const { encryptField, decryptField, maskValue, generateRefNo } = require('../security');
const { authenticate, requirePermissions, canAccessCheckPost, canViewFullPii } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');
const { detectPossibleDuplicates, categorizeObservation, detectInconsistencies } = require('../services/ai');
const { emitEvent } = require('../services/realtime');
const { createNotification, notifyCommandCenter, notifyUsersByRoles } = require('../services/notifications');
const {
  normalizeReg,
  buildInspectionSnapshot,
  recordInspectionHistory,
  getInspectionRealtimePayload,
  getSyncSummary,
  queueInspectionVerificationSync,
  queueViolationReportedSync,
} = require('../services/centralSync');

const router = express.Router();
router.use(authenticate);

const INSPECTION_STATUSES = ['DRAFT', 'SUBMITTED', 'UNDER_VERIFICATION', 'VERIFIED', 'REJECTED', 'FLAGGED_FOR_REVIEW'];
const PENDING_VERIFICATION_STATUSES = ['SUBMITTED', 'UNDER_VERIFICATION', 'FLAGGED_FOR_REVIEW'];
const DOC_STATUSES = ['PENDING', 'VERIFIED', 'EXPIRED', 'MISSING', 'INCONSISTENT', 'REQUIRES_MANUAL_REVIEW'];
const VIOLATION_CATEGORIES = [
  'Suspected Illegal Cash Transportation',
  'Suspected Liquor Transportation',
  'Suspected Drug Transportation',
  'Suspected Weapons Transportation',
  'Other Suspected Prohibited Material',
  'Document Irregularities',
  'Other Election-Related Violations',
];

function compactReg(reg) {
  return String(reg || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isOfficer(user) {
  return user.role_code === 'CHECKPOST_OFFICER';
}

function canViewInspection(user, insp) {
  if (!isOfficer(user)) return true;
  return insp.status === 'VERIFIED'
    || insp.inspecting_officer_id === user.id
    || canAccessCheckPost(user, insp.check_post_id);
}

function isOwnOrAssignedInspector(user, insp) {
  return !isOfficer(user) || insp.inspecting_officer_id === user.id || canAccessCheckPost(user, insp.check_post_id);
}

function applyVisibilityScope(user, where, params, alias = 'vi') {
  if (!isOfficer(user)) return;
  const ids = user.assignedCheckPostIds || [];
  if (ids.length === 0) {
    where.push(`(${alias}.inspecting_officer_id = ? OR ${alias}.status = 'VERIFIED')`);
    params.push(user.id);
    return;
  }
  where.push(`(${alias}.check_post_id IN (${ids.map(() => '?').join(',')}) OR ${alias}.inspecting_officer_id = ? OR ${alias}.status = 'VERIFIED')`);
  params.push(...ids, user.id);
}

function getDocumentsForInspection(db, inspectionId) {
  return db.prepare(`
    SELECT * FROM (
      SELECT 'IDENTITY' AS doc_category, id, person_type, document_type, document_number, issuing_authority,
             issue_date, expiry_date, verification_status, remarks, created_at
      FROM identity_documents WHERE inspection_id = ?
      UNION ALL
      SELECT 'VEHICLE' AS doc_category, id, NULL AS person_type, document_type, document_number, issuing_authority,
             issue_date, expiry_date, verification_status, remarks, created_at
      FROM vehicle_documents WHERE inspection_id = ?
    ) ORDER BY doc_category, id
  `).all(inspectionId, inspectionId);
}

function getUnresolvedForVehicle(db, vehicleId, registrationNumber, excludeInspectionId = null) {
  const violationParams = [vehicleId];
  let excludeSql = '';
  if (excludeInspectionId) {
    excludeSql = ' AND vol.inspection_id != ?';
    violationParams.push(excludeInspectionId);
  }
  const unresolved_violations = db.prepare(`
    SELECT vol.id, vol.reference_no, vol.inspection_id, vol.check_post_id, vol.category, vol.severity,
           vol.description, vol.review_status, vol.case_status, vol.supervisory_remarks, vol.created_at,
           vi.reference_no AS inspection_ref, v.registration_number,
           cp.name AS check_post_name, cp.code AS check_post_code,
           i.id AS linked_incident_id, i.incident_code AS linked_incident_code, i.status AS linked_incident_status
    FROM violations vol
    JOIN vehicle_inspections vi ON vi.id = vol.inspection_id
    JOIN vehicles v ON v.id = vi.vehicle_id
    JOIN check_posts cp ON cp.id = vol.check_post_id
    LEFT JOIN incidents i ON i.violation_id = vol.id
    WHERE vi.vehicle_id = ? AND vol.case_status NOT IN ('RESOLVED', 'DISMISSED')${excludeSql}
    ORDER BY vol.id DESC
  `).all(...violationParams);

  const unresolved_cases = categorySafe(() => db.prepare(`
    SELECT i.id, i.incident_code, i.title, i.status, i.severity, i.category, i.vehicle_reg,
           i.check_post_id, cp.name AS check_post_name, i.created_at, i.violation_id
    FROM incidents i
    LEFT JOIN check_posts cp ON cp.id = i.check_post_id
    WHERE REPLACE(REPLACE(UPPER(COALESCE(i.vehicle_reg, '')), '-', ''), ' ', '') = ?
      AND i.status != 'CLOSED'
    ORDER BY i.id DESC
  `).all(compactReg(registrationNumber)), []);

  const caseCodesInViolations = new Set(unresolved_violations.map((v) => v.linked_incident_code).filter(Boolean));
  const extraCases = unresolved_cases.filter((c) => !caseCodesInViolations.has(c.incident_code));
  return {
    unresolved_violations,
    unresolved_cases,
    unresolved_count: unresolved_violations.length + extraCases.length,
  };
}

function categorySafe(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function getVehicleHistoryData(db, regInput, { excludeInspectionId = null } = {}) {
  const norm = compactReg(regInput);
  const empty = {
    searched_registration_number: normalizeReg(regInput),
    vehicle: null,
    total_previous_inspections: 0,
    total_verified_inspections: 0,
    previous_check_posts: [],
    last_inspection: null,
    last_verified_inspection: null,
    pending_document_verifications: [],
    unresolved_violations: [],
    unresolved_cases: [],
    has_unresolved_cases: false,
    status_counts: {},
    history: [],
  };
  if (!norm) return empty;

  const vehicle = db.prepare(`
    SELECT * FROM vehicles
    WHERE REPLACE(REPLACE(UPPER(registration_number), '-', ''), ' ', '') = ?
  `).get(norm);
  if (!vehicle) return empty;

  const historyParams = [vehicle.id];
  let excludeSql = '';
  if (excludeInspectionId) {
    excludeSql = ' AND vi.id != ?';
    historyParams.push(excludeInspectionId);
  }
  const rows = db.prepare(`
    SELECT vi.id, vi.reference_no, vi.vehicle_id, vi.check_post_id, vi.inspecting_officer_id,
           vi.inspection_date, vi.inspection_time, vi.inspected_at, vi.purpose_of_travel,
           vi.origin_location, vi.destination, vi.passenger_count, vi.observations, vi.observation_category,
           vi.status, vi.verification_remarks, vi.submitted_at, vi.verified_at, vi.verified_by,
           vi.previous_inspection_id, vi.sync_status, vi.possible_duplicate, vi.duplicate_of_id,
           vi.risk_review_note, vi.is_demo, vi.created_at, vi.updated_at,
           cp.name AS check_post_name, cp.code AS check_post_code, cp.taluk, cp.latitude, cp.longitude,
           ps.name AS police_station_name,
           u.full_name AS officer_name, u.badge_number AS officer_badge, u.rank_title AS officer_rank,
           vu.full_name AS verified_by_name, vu.badge_number AS verified_by_badge, vu.rank_title AS verified_by_rank,
           pvi.reference_no AS previous_reference_no
    FROM vehicle_inspections vi
    JOIN check_posts cp ON cp.id = vi.check_post_id
    LEFT JOIN police_stations ps ON ps.id = cp.police_station_id
    JOIN users u ON u.id = vi.inspecting_officer_id
    LEFT JOIN users vu ON vu.id = vi.verified_by
    LEFT JOIN vehicle_inspections pvi ON pvi.id = vi.previous_inspection_id
    WHERE vi.vehicle_id = ?${excludeSql}
    ORDER BY vi.inspected_at DESC, vi.id DESC
  `).all(...historyParams);

  const history = rows.map((row) => {
    const documents = getDocumentsForInspection(db, row.id);
    const violations = db.prepare(`
      SELECT vol.id, vol.reference_no, vol.category, vol.severity, vol.description, vol.review_status,
             vol.case_status, vol.supervisory_remarks, vol.created_at,
             i.incident_code AS linked_incident_code, i.status AS linked_incident_status
      FROM violations vol
      LEFT JOIN incidents i ON i.violation_id = vol.id
      WHERE vol.inspection_id = ? ORDER BY vol.id DESC
    `).all(row.id);
    const driver = db.prepare(`
      SELECT full_name, id_type, id_number_masked, licence_number, licence_expiry, contact_masked, address_summary
      FROM drivers WHERE inspection_id = ? ORDER BY id LIMIT 1
    `).get(row.id) || null;
    const pendingDocuments = documents.filter((doc) => doc.verification_status !== 'VERIFIED');
    return {
      ...row,
      possible_duplicate: Boolean(row.possible_duplicate),
      is_demo: Boolean(row.is_demo),
      driver,
      documents,
      pending_documents: pendingDocuments,
      violation_count: violations.length,
      unresolved_violation_count: violations.filter((v) => !['RESOLVED', 'DISMISSED'].includes(v.case_status)).length,
      violations,
    };
  });

  const postsMap = new Map();
  for (const row of history) {
    if (!postsMap.has(row.check_post_id)) {
      postsMap.set(row.check_post_id, {
        id: row.check_post_id,
        code: row.check_post_code,
        name: row.check_post_name,
        visits: 1,
        last_visit: row.inspected_at || row.inspection_date,
        last_status: row.status,
      });
    } else {
      postsMap.get(row.check_post_id).visits += 1;
    }
  }

  const pending_document_verifications = [];
  const unresolved_violations = [];
  const status_counts = {};
  for (const row of history) {
    status_counts[row.status] = (status_counts[row.status] || 0) + 1;
    for (const doc of row.pending_documents) {
      pending_document_verifications.push({
        inspection_id: row.id,
        inspection_ref: row.reference_no,
        inspection_status: row.status,
        check_post_name: row.check_post_name,
        doc_category: doc.doc_category,
        document_type: doc.document_type,
        verification_status: doc.verification_status,
        expiry_date: doc.expiry_date,
        remarks: doc.remarks,
      });
    }
    for (const v of row.violations) {
      if (['RESOLVED', 'DISMISSED'].includes(v.case_status)) continue;
      unresolved_violations.push({
        ...v,
        inspection_id: row.id,
        inspection_ref: row.reference_no,
        check_post_name: row.check_post_name,
        check_post_code: row.check_post_code,
        inspection_status: row.status,
      });
    }
  }

  const unresolvedCases = getUnresolvedForVehicle(db, vehicle.id, vehicle.registration_number, excludeInspectionId);
  const lastVerified = history.find((row) => row.status === 'VERIFIED') || null;
  const hasUnresolved = unresolved_violations.length > 0 || unresolvedCases.unresolved_cases.length > 0;

  return {
    searched_registration_number: normalizeReg(regInput),
    vehicle,
    total_previous_inspections: history.length,
    total_verified_inspections: history.filter((row) => row.status === 'VERIFIED').length,
    previous_check_posts: Array.from(postsMap.values()),
    last_inspection: history[0] || null,
    last_verified_inspection: lastVerified,
    pending_document_verifications,
    unresolved_violations,
    unresolved_cases: unresolvedCases.unresolved_cases,
    has_unresolved_cases: hasUnresolved,
    status_counts,
    history,
  };
}

// Search & list inspections (centralized: verified records and synced history are visible to all authorized posts)
router.get('/', requirePermissions('inspections:read'), (req, res) => {
  const db = getDb();
  const { q, check_post_id, status, vehicle_type, date_from, date_to, reg, sync_status } = req.query;

  const where = [];
  const params = [];
  applyVisibilityScope(req.user, where, params);

  if (check_post_id) {
    where.push('vi.check_post_id = ?');
    params.push(safeInt(check_post_id));
  }
  if (status) {
    where.push('vi.status = ?');
    params.push(status);
  }
  if (sync_status) {
    where.push('vi.sync_status = ?');
    params.push(sync_status);
  }
  if (vehicle_type) {
    where.push('v.vehicle_type = ?');
    params.push(vehicle_type);
  }
  if (date_from) {
    where.push('vi.inspection_date >= ?');
    params.push(date_from);
  }
  if (date_to) {
    where.push('vi.inspection_date <= ?');
    params.push(date_to);
  }
  if (reg) {
    where.push("REPLACE(REPLACE(UPPER(v.registration_number), '-', ''), ' ', '') LIKE ?");
    params.push(`%${compactReg(reg)}%`);
  }
  if (q) {
    where.push('(vi.reference_no LIKE ? OR v.registration_number LIKE ? OR cp.name LIKE ? OR u.full_name LIKE ? OR vi.observations LIKE ? OR vu.full_name LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }

  const rows = db
    .prepare(
      `SELECT vi.*,
              v.registration_number, v.vehicle_type, v.make, v.model, v.color,
              cp.name AS check_post_name, cp.code AS check_post_code, cp.taluk,
              ps.name AS police_station_name,
              u.full_name AS officer_name, u.badge_number,
              vu.full_name AS verified_by_name, vu.badge_number AS verified_by_badge,
              pvi.reference_no AS previous_reference_no,
              (SELECT full_name FROM drivers d WHERE d.inspection_id = vi.id ORDER BY d.id LIMIT 1) AS driver_name,
              (SELECT COUNT(*) FROM identity_documents idoc WHERE idoc.inspection_id = vi.id) +
              (SELECT COUNT(*) FROM vehicle_documents vdoc WHERE vdoc.inspection_id = vi.id) AS doc_count,
              (SELECT COUNT(*) FROM identity_documents idoc WHERE idoc.inspection_id = vi.id AND idoc.verification_status != 'VERIFIED') +
              (SELECT COUNT(*) FROM vehicle_documents vdoc WHERE vdoc.inspection_id = vi.id AND vdoc.verification_status != 'VERIFIED') AS pending_doc_count,
              (SELECT COALESCE(MAX(ci.observed_amount), 0) FROM cash_inspections ci WHERE ci.inspection_id = vi.id) AS max_cash_observed,
              (SELECT COUNT(*) FROM violations vol WHERE vol.inspection_id = vi.id) AS violation_count,
              (SELECT COUNT(*) FROM violations vol WHERE vol.inspection_id = vi.id AND vol.case_status NOT IN ('RESOLVED', 'DISMISSED')) AS unresolved_violation_count
       FROM vehicle_inspections vi
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       LEFT JOIN police_stations ps ON ps.id = cp.police_station_id
       JOIN users u ON u.id = vi.inspecting_officer_id
       LEFT JOIN users vu ON vu.id = vi.verified_by
       LEFT JOIN vehicle_inspections pvi ON pvi.id = vi.previous_inspection_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY vi.inspected_at DESC, vi.id DESC
       LIMIT 300`
    )
    .all(...params);

  res.json({
    inspections: rows.map((r) => ({
      ...r,
      possible_duplicate: Boolean(r.possible_duplicate),
      is_demo: Boolean(r.is_demo),
    })),
    statuses: INSPECTION_STATUSES,
    pending_verification_statuses: PENDING_VERIFICATION_STATUSES,
  });
});

// Vehicle inspection history across ALL check posts with pending docs and unresolved cases
router.get('/vehicle-history/:reg', requirePermissions('inspections:read'), (req, res) => {
  const db = getDb();
  const data = getVehicleHistoryData(db, req.params.reg);
  if (data.vehicle) {
    logAuditReq(req, 'VEHICLE_HISTORY_VIEWED', 'VEHICLE', data.vehicle.id, {
      registration_number: data.vehicle.registration_number,
      prior_inspections: data.total_previous_inspections,
      unresolved_cases: data.unresolved_violations.length + data.unresolved_cases.length,
    });
  }
  res.json(data);
});

// Vehicle master/profile lookup for auto-fill (by registration number)
router.get('/vehicle-profile/:reg', requirePermissions('inspections:read'), (req, res) => {
  const db = getDb();
  const regInput = req.params.reg;
  const norm = compactReg(regInput);
  if (!norm) return res.status(400).json({ error: 'Vehicle registration number is required.' });

  const vehicle = db.prepare(`
    SELECT * FROM vehicles
    WHERE REPLACE(REPLACE(UPPER(registration_number), '-', ''), ' ', '') = ?
  `).get(norm);
  if (!vehicle) {
    return res.json({ found: false, searched_registration_number: normalizeReg(regInput), vehicle: null });
  }

  const lastInspection = db.prepare(`
    SELECT vi.id, vi.reference_no, vi.inspection_date, vi.inspection_time, vi.status, vi.passenger_count,
           vi.purpose_of_travel, vi.origin_location, vi.destination, vi.observations,
           cp.name AS check_post_name, u.full_name AS officer_name
    FROM vehicle_inspections vi
    JOIN check_posts cp ON cp.id = vi.check_post_id
    JOIN users u ON u.id = vi.inspecting_officer_id
    WHERE vi.vehicle_id = ?
    ORDER BY vi.inspected_at DESC, vi.id DESC
    LIMIT 1
  `).get(vehicle.id) || null;

  const lastDriver = db.prepare(`
    SELECT d.full_name, d.id_type, d.id_number_encrypted, d.id_number_masked, d.licence_number, d.licence_expiry,
           d.licence_issue_date, d.date_of_birth, d.blood_group, d.relation_name,
           d.contact_encrypted, d.contact_masked, d.address_summary, d.inspection_id,
           vi.reference_no AS inspection_ref, vi.inspection_date
    FROM drivers d
    JOIN vehicle_inspections vi ON vi.id = d.inspection_id
    WHERE vi.vehicle_id = ?
    ORDER BY vi.inspected_at DESC, vi.id DESC, d.id DESC
    LIMIT 1
  `).get(vehicle.id) || null;

  const vehicleDocs = db.prepare(`
    SELECT vd.id, vd.inspection_id, vd.document_type, vd.document_number, vd.issuing_authority, vd.issue_date,
           vd.expiry_date, vd.verification_status, vd.remarks, vd.stored_filename, vd.original_filename,
           vi.reference_no AS inspection_ref, vi.inspection_date
    FROM vehicle_documents vd
    JOIN vehicle_inspections vi ON vi.id = vd.inspection_id
    WHERE vd.vehicle_id = ?
    ORDER BY vi.inspected_at DESC, vi.id DESC, vd.id DESC
  `).all(vehicle.id);

  const latestDocsByType = {};
  for (const doc of vehicleDocs) {
    const key = String(doc.document_type || '').trim().toUpperCase();
    if (!key || latestDocsByType[key]) continue;
    latestDocsByType[key] = doc;
  }

  const identityDocs = db.prepare(`
    SELECT idoc.id, idoc.inspection_id, idoc.person_type, idoc.document_type, idoc.document_number, idoc.issuing_authority,
           idoc.issue_date, idoc.expiry_date, idoc.verification_status, idoc.remarks,
           vi.reference_no AS inspection_ref, vi.inspection_date
    FROM identity_documents idoc
    JOIN vehicle_inspections vi ON vi.id = idoc.inspection_id
    WHERE vi.vehicle_id = ?
    ORDER BY vi.inspected_at DESC, vi.id DESC, idoc.id DESC
  `).all(vehicle.id);
  const latestIdentityByType = {};
  for (const doc of identityDocs) {
    const key = String(doc.document_type || '').trim().toUpperCase();
    if (!key || latestIdentityByType[key]) continue;
    latestIdentityByType[key] = doc;
  }

  const photo = db.prepare(`
    SELECT ef.id, ef.reference_no, ef.original_name, ef.mime_type, ef.size_bytes, ef.description, ef.uploaded_at,
           ef.inspection_id, vi.reference_no AS inspection_ref
    FROM evidence_files ef
    LEFT JOIN vehicle_inspections vi ON vi.id = ef.inspection_id
    WHERE ef.inspection_id IN (SELECT id FROM vehicle_inspections WHERE vehicle_id = ?)
      AND (ef.evidence_type IN ('VEHICLE_PHOTO', 'PHOTO', 'IMAGE') OR ef.mime_type LIKE 'image/%')
    ORDER BY ef.id DESC
    LIMIT 1
  `).get(vehicle.id) || null;

  const canReveal = canViewFullPii(req.user);
  const driver = lastDriver ? {
    full_name: lastDriver.full_name,
    id_type: lastDriver.id_type || '',
    id_number: canReveal ? (decryptField(lastDriver.id_number_encrypted) || lastDriver.id_number_masked || '') : (lastDriver.id_number_masked || ''),
    id_number_masked: lastDriver.id_number_masked || '',
    licence_number: lastDriver.licence_number || '',
    licence_expiry: lastDriver.licence_expiry || '',
    licence_issue_date: lastDriver.licence_issue_date || '',
    date_of_birth: lastDriver.date_of_birth || '',
    blood_group: lastDriver.blood_group || '',
    relation_name: lastDriver.relation_name || '',
    contact: canReveal ? (decryptField(lastDriver.contact_encrypted) || lastDriver.contact_masked || '') : (lastDriver.contact_masked || ''),
    contact_masked: lastDriver.contact_masked || '',
    address_summary: lastDriver.address_summary || '',
    inspection_ref: lastDriver.inspection_ref,
    inspection_date: lastDriver.inspection_date,
  } : null;

  const insurance = latestDocsByType['INSURANCE'] || latestDocsByType['INSURANCE CERTIFICATE'] || latestDocsByType['INSURANCE POLICY'] || null;
  const rc = latestDocsByType['RC'] || latestDocsByType['REGISTRATION CERTIFICATE'] || latestDocsByType['RC BOOK'] || null;
  const permit = latestDocsByType['PERMIT'] || latestDocsByType['GOODS PERMIT'] || null;
  const fitness = latestDocsByType['FITNESS'] || latestDocsByType['FITNESS CERTIFICATE'] || null;
  const puc = latestDocsByType['PUC'] || latestDocsByType['POLLUTION CERTIFICATE'] || null;

  res.json({
    found: true,
    searched_registration_number: normalizeReg(regInput),
    vehicle,
    last_inspection: lastInspection,
    driver,
    documents: {
      insurance,
      rc,
      permit,
      fitness,
      puc,
      latest_vehicle_documents: Object.values(latestDocsByType),
      latest_identity_documents: Object.values(latestIdentityByType),
    },
    photo: photo ? {
      ...photo,
      url: `/api/evidence/${photo.id}/download`,
    } : null,
    source: {
      vehicle_from: lastInspection ? `Last inspection ${lastInspection.reference_no}` : 'Vehicle master record',
      masked: !canReveal,
    },
  });
});

// Duplicate pre-check endpoint
router.get('/check-duplicate', requirePermissions('inspections:read'), (req, res) => {
  const matches = detectPossibleDuplicates({
    registrationNumber: req.query.reg,
    checkPostId: safeInt(req.query.check_post_id),
    inspectionDate: req.query.date || new Date().toISOString().slice(0, 10),
  });
  res.json({
    matches,
    has_possible_duplicate: matches.some((m) => m.likelihood !== 'HISTORICAL_SIGHTING'),
    advisory_only: true,
  });
});

// Full detail for one inspection (verified records are readable across authorized check posts)
router.get('/:id', requirePermissions('inspections:read'), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const insp = db
    .prepare(
      `SELECT vi.*, v.registration_number, v.vehicle_type, v.make, v.model, v.color, v.owner_name, v.registered_state,
              cp.name AS check_post_name, cp.code AS check_post_code, cp.taluk, cp.police_station_id,
              ps.name AS police_station_name,
              u.full_name AS officer_name, u.badge_number, u.rank_title,
              vu.full_name AS verified_by_name, vu.badge_number AS verified_by_badge, vu.rank_title AS verified_by_rank,
              pvi.reference_no AS previous_reference_no, pvi.status AS previous_status
       FROM vehicle_inspections vi
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       LEFT JOIN police_stations ps ON ps.id = cp.police_station_id
       JOIN users u ON u.id = vi.inspecting_officer_id
       LEFT JOIN users vu ON vu.id = vi.verified_by
       LEFT JOIN vehicle_inspections pvi ON pvi.id = vi.previous_inspection_id
       WHERE vi.id = ?`
    )
    .get(id);

  if (!insp) return res.status(404).json({ error: 'Inspection record not found.' });
  if (!canViewInspection(req.user, insp)) {
    return res.status(403).json({ error: 'Access denied for this check post inspection.' });
  }

  const drivers = db.prepare('SELECT id, inspection_id, full_name, id_type, id_number_masked, licence_number, licence_expiry, licence_issue_date, date_of_birth, blood_group, relation_name, contact_masked, address_summary, created_at FROM drivers WHERE inspection_id = ?').all(id);
  const passengers = db.prepare('SELECT id, inspection_id, full_name, relation_or_role, id_type, id_number_masked, contact_masked, remarks, created_at FROM passengers WHERE inspection_id = ?').all(id);
  const identity_documents = db.prepare('SELECT * FROM identity_documents WHERE inspection_id = ? ORDER BY id').all(id);
  const vehicle_documents = db.prepare('SELECT * FROM vehicle_documents WHERE inspection_id = ? ORDER BY id').all(id);
  const cash_inspections = db.prepare('SELECT * FROM cash_inspections WHERE inspection_id = ?').all(id);
  const goods_inspections = db.prepare('SELECT * FROM goods_inspections WHERE inspection_id = ?').all(id);
  const prohibited_materials = db.prepare('SELECT * FROM prohibited_material_records WHERE inspection_id = ?').all(id);
  const violations = db.prepare(`
    SELECT vol.*, i.id AS linked_incident_id, i.incident_code AS linked_incident_code, i.status AS linked_incident_status,
           ru.full_name AS reviewed_by_name
    FROM violations vol
    LEFT JOIN incidents i ON i.violation_id = vol.id
    LEFT JOIN users ru ON ru.id = vol.reviewed_by
    WHERE vol.inspection_id = ? ORDER BY vol.id DESC
  `).all(id);
  const incidents = db.prepare('SELECT * FROM incidents WHERE inspection_id = ?').all(id);
  const evidence = db.prepare('SELECT id, reference_no, evidence_type, original_name, mime_type, size_bytes, sha256_hash, description, uploaded_at FROM evidence_files WHERE inspection_id = ?').all(id);
  const history = db.prepare(`
    SELECT id, inspection_id, event_type, from_status, to_status, remarks, actor_id, actor_name, actor_role, actor_badge, created_at
    FROM inspection_history WHERE inspection_id = ? ORDER BY created_at ASC, id ASC
  `).all(id);
  const sync_logs = db.prepare(`
    SELECT sl.id, sl.entity_type, sl.entity_id, sl.reference_no, sl.origin_check_post_id, sl.origin_check_post_name,
           sl.target_check_post_id, sl.target_check_post_name, sl.event_type, sl.status, sl.attempts,
           sl.last_error, sl.next_retry_at, sl.synced_at, sl.created_at, sl.updated_at
    FROM synchronization_logs sl
    WHERE sl.entity_type = 'INSPECTION' AND sl.entity_id = ?
    ORDER BY sl.id
  `).all(id);
  const linked_next_inspections = db.prepare(`
    SELECT vi.id, vi.reference_no, vi.inspection_date, vi.inspection_time, vi.status,
           cp.name AS check_post_name, u.full_name AS officer_name
    FROM vehicle_inspections vi
    JOIN check_posts cp ON cp.id = vi.check_post_id
    JOIN users u ON u.id = vi.inspecting_officer_id
    WHERE vi.previous_inspection_id = ?
    ORDER BY vi.inspected_at DESC
  `).all(id);
  const previous_inspection = insp.previous_inspection_id
    ? db.prepare(`
        SELECT vi.id, vi.reference_no, vi.inspection_date, vi.status, vi.sync_status, vi.verified_at,
               cp.name AS check_post_name, u.full_name AS officer_name
        FROM vehicle_inspections vi
        JOIN check_posts cp ON cp.id = vi.check_post_id
        JOIN users u ON u.id = vi.inspecting_officer_id
        WHERE vi.id = ?
      `).get(insp.previous_inspection_id)
    : null;
  const unresolved = getUnresolvedForVehicle(db, insp.vehicle_id, insp.registration_number);
  const inconsistencies = detectInconsistencies(id);
  const sync_summary = getSyncSummary(db, 'INSPECTION', id, 'INSPECTION_VERIFIED');
  const priorRow = db.prepare(`
    SELECT COUNT(*) AS prior_count,
           COUNT(DISTINCT check_post_id) AS prior_post_count
    FROM vehicle_inspections WHERE vehicle_id = ? AND id != ?
  `).get(insp.vehicle_id, id);

  logAuditReq(req, 'INSPECTION_VIEWED', 'INSPECTION', id, {
    reference_no: insp.reference_no,
    check_post_id: insp.check_post_id,
    status: insp.status,
    cross_post: isOfficer(req.user) ? !(req.user.assignedCheckPostIds || []).includes(insp.check_post_id) : false,
  });

  res.json({
    inspection: {
      ...insp,
      possible_duplicate: Boolean(insp.possible_duplicate),
      is_demo: Boolean(insp.is_demo),
    },
    drivers,
    passengers,
    identity_documents,
    vehicle_documents,
    cash_inspections,
    goods_inspections,
    prohibited_materials,
    violations,
    incidents,
    evidence,
    history,
    sync_logs,
    sync_summary: { ...sync_summary, sync_status: insp.sync_status },
    previous_inspection,
    linked_next_inspections,
    prior_history_summary: {
      total_prior_inspections: priorRow.prior_count,
      prior_check_posts_count: priorRow.prior_post_count,
    },
    unresolved_violations: unresolved.unresolved_violations,
    unresolved_cases: unresolved.unresolved_cases,
    has_unresolved_cases: unresolved.unresolved_count > 0,
    ai_inconsistencies: inconsistencies,
    pii_masked: !canViewFullPii(req.user),
  });
});

// Dedicated history timeline endpoint
router.get('/:id/history', requirePermissions('inspections:read'), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const insp = db.prepare('SELECT id, reference_no, check_post_id, inspecting_officer_id, status FROM vehicle_inspections WHERE id = ?').get(id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!canViewInspection(req.user, insp)) return res.status(403).json({ error: 'Access denied for this inspection.' });
  const history = db.prepare(`
    SELECT id, inspection_id, event_type, from_status, to_status, remarks, actor_id, actor_name, actor_role, actor_badge, created_at
    FROM inspection_history WHERE inspection_id = ? ORDER BY created_at ASC, id ASC
  `).all(id);
  res.json({ inspection_id: id, reference_no: insp.reference_no, status: insp.status, history });
});

const driverSchema = z.object({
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

const passengerSchema = z.object({
  full_name: z.string().trim().min(2).max(120),
  relation_or_role: z.string().trim().max(60).optional().nullable(),
  id_type: z.string().trim().max(50).optional().nullable(),
  id_number: z.string().trim().max(60).optional().nullable(),
  contact: z.string().trim().max(25).optional().nullable(),
  remarks: z.string().trim().max(200).optional().nullable(),
});

const documentSchema = z.object({
  doc_category: z.enum(['IDENTITY', 'VEHICLE']),
  document_type: z.string().trim().min(2).max(60),
  document_number: z.string().trim().max(80).optional().nullable(),
  expiry_date: z.string().trim().max(20).optional().nullable(),
  verification_status: z.enum(DOC_STATUSES).default('PENDING'),
  remarks: z.string().trim().max(300).optional().nullable(),
});

const suspectedViolationSchema = z.object({
  category: z.enum(VIOLATION_CATEGORIES),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('MEDIUM'),
  description: z.string().trim().min(5).max(1200),
});

const createInspectionSchema = z.object({
  check_post_id: z.number().int().positive(),
  registration_number: z.string().trim().min(4).max(30),
  vehicle_type: z.enum(['Car', 'SUV', 'Two-Wheeler', 'LCV', 'Truck', 'Bus', 'Auto', 'Other']),
  owner_name: z.string().trim().max(120).optional().nullable(),
  purpose_of_travel: z.string().trim().max(250).optional().nullable(),
  origin_location: z.string().trim().max(120).optional().nullable(),
  destination: z.string().trim().max(120).optional().nullable(),
  passenger_count: z.number().int().min(0).max(120).default(0),
  observations: z.string().trim().max(1500).optional().nullable(),
  submit: z.boolean().optional().default(false),
  driver: driverSchema.optional().nullable(),
  passengers: z.array(passengerSchema).optional().default([]),
  documents: z.array(documentSchema).optional().default([]),
  suspected_violation: suspectedViolationSchema.optional().nullable(),
});

router.post('/', requirePermissions('inspections:create'), validateBody(createInspectionSchema), (req, res) => {
  const d = req.validated;
  if (!canAccessCheckPost(req.user, d.check_post_id)) {
    return res.status(403).json({ error: 'You are not assigned to this check post.' });
  }
  const db = getDb();
  const cp = db.prepare('SELECT id, name, code FROM check_posts WHERE id = ?').get(d.check_post_id);
  if (!cp) return res.status(404).json({ error: 'Check post not found.' });

  const now = new Date();
  const inspectionDate = now.toISOString().slice(0, 10);
  const inspectionTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const regNorm = normalizeReg(d.registration_number);
  const refNo = generateRefNo('INSP');
  const initialStatus = d.submit ? 'SUBMITTED' : 'DRAFT';

  const dupCandidates = detectPossibleDuplicates({
    registrationNumber: regNorm,
    checkPostId: d.check_post_id,
    inspectionDate,
  });
  const strongDup = dupCandidates.find((m) => m.likelihood === 'HIGH_DUPLICATE_CANDIDATE');
  const obsCat = categorizeObservation(d.observations || '');

  const created = withTransaction(() => {
    let veh = db
      .prepare("SELECT * FROM vehicles WHERE REPLACE(REPLACE(UPPER(registration_number), '-', ''), ' ', '') = ?")
      .get(compactReg(regNorm));

    let unresolvedBefore = { unresolved_violations: [], unresolved_cases: [], unresolved_count: 0 };
    if (!veh) {
      const vRes = db
        .prepare(
          `INSERT INTO vehicles (registration_number, vehicle_type, owner_name, registered_state, is_demo)
           VALUES (?, ?, ?, ?, 0)`
        )
        .run(regNorm, d.vehicle_type, d.owner_name || null, regNorm.slice(0, 2));
      veh = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(Number(vRes.lastInsertRowid));
    } else {
      unresolvedBefore = getUnresolvedForVehicle(db, veh.id, veh.registration_number);
    }

    const previous = db.prepare(`
      SELECT vi.id, vi.reference_no, vi.inspection_date, vi.status, cp.name AS check_post_name
      FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id
      WHERE vi.vehicle_id = ? ORDER BY vi.inspected_at DESC, vi.id DESC LIMIT 1
    `).get(veh.id) || null;

    const iRes = db
      .prepare(
        `INSERT INTO vehicle_inspections
         (reference_no, vehicle_id, check_post_id, inspecting_officer_id, inspection_date, inspection_time,
          purpose_of_travel, origin_location, destination, passenger_count, observations, observation_category,
          status, submitted_at, previous_inspection_id, sync_status, possible_duplicate, duplicate_of_id, risk_review_note, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NOT_APPLICABLE', ?, ?, ?, 0)`
      )
      .run(
        refNo,
        veh.id,
        d.check_post_id,
        req.user.id,
        inspectionDate,
        inspectionTime,
        d.purpose_of_travel || null,
        d.origin_location || null,
        d.destination || null,
        d.passenger_count,
        d.observations || null,
        obsCat.category,
        initialStatus,
        d.submit ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null,
        previous ? previous.id : null,
        strongDup ? 1 : 0,
        strongDup ? strongDup.id : null,
        strongDup ? `Decision-support: possible duplicate of ${strongDup.reference_no}` : null
      );

    const inspectionId = Number(iRes.lastInsertRowid);

    if (d.driver && d.driver.full_name) {
      db.prepare(
        `INSERT INTO drivers
         (inspection_id, full_name, id_type, id_number_encrypted, id_number_masked, licence_number, licence_expiry, licence_issue_date, date_of_birth, blood_group, relation_name, contact_encrypted, contact_masked, address_summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        inspectionId,
        d.driver.full_name,
        d.driver.id_type || null,
        d.driver.id_number ? encryptField(d.driver.id_number) : null,
        d.driver.id_number ? maskValue(d.driver.id_number, 4) : null,
        d.driver.licence_number || null,
        d.driver.licence_expiry || null,
        d.driver.licence_issue_date || null,
        d.driver.date_of_birth || null,
        d.driver.blood_group || null,
        d.driver.relation_name || null,
        d.driver.contact ? encryptField(d.driver.contact) : null,
        d.driver.contact ? maskValue(d.driver.contact, 4) : null,
        d.driver.address_summary || null
      );
    }

    for (const p of d.passengers || []) {
      db.prepare(
        `INSERT INTO passengers
         (inspection_id, full_name, relation_or_role, id_type, id_number_encrypted, id_number_masked, contact_encrypted, contact_masked, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        inspectionId,
        p.full_name,
        p.relation_or_role || null,
        p.id_type || null,
        p.id_number ? encryptField(p.id_number) : null,
        p.id_number ? maskValue(p.id_number, 4) : null,
        p.contact ? encryptField(p.contact) : null,
        p.contact ? maskValue(p.contact, 4) : null,
        p.remarks || null
      );
    }

    for (const doc of d.documents || []) {
      let docId;
      if (doc.doc_category === 'IDENTITY') {
        const resDoc = db.prepare(`
          INSERT INTO identity_documents
            (inspection_id, person_type, person_id, document_type, document_number, expiry_date, verification_status, remarks)
          VALUES (?, 'DRIVER', NULL, ?, ?, ?, ?, ?)
        `).run(inspectionId, doc.document_type, doc.document_number || null, doc.expiry_date || null, doc.verification_status, doc.remarks || null);
        docId = Number(resDoc.lastInsertRowid);
      } else {
        const resDoc = db.prepare(`
          INSERT INTO vehicle_documents
            (inspection_id, vehicle_id, document_type, document_number, expiry_date, verification_status, remarks)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(inspectionId, veh.id, doc.document_type, doc.document_number || null, doc.expiry_date || null, doc.verification_status, doc.remarks || null);
        docId = Number(resDoc.lastInsertRowid);
      }
      db.prepare(`
        INSERT INTO document_verifications
          (inspection_id, doc_category, doc_record_id, previous_status, status, method, external_api_used, remarks, verified_by)
        VALUES (?, ?, ?, NULL, ?, 'MANUAL_VISUAL_CHECK', 0, ?, ?)
      `).run(inspectionId, doc.doc_category, docId, doc.verification_status, doc.remarks || 'Recorded during check post inspection.', req.user.id);
    }

    let createdViolation = null;
    if (d.suspected_violation) {
      const vioRef = generateRefNo('VIO');
      const hint = categorizeObservation(d.suspected_violation.description);
      const aiNote = `Decision-support categorization: ${hint.category}. Suspected only; does not establish a violation. Manual supervisory review required.`;
      const vioRes = db.prepare(`
        INSERT INTO violations
          (reference_no, inspection_id, check_post_id, category, severity, description, source, ai_note,
           review_status, case_status, reported_by, is_demo, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'OFFICER_REPORTED', ?, 'REPORTED_FOR_REVIEW', 'PENDING_REVIEW', ?, 0, datetime('now'))
      `).run(
        vioRef, inspectionId, d.check_post_id, d.suspected_violation.category, d.suspected_violation.severity,
        d.suspected_violation.description, aiNote, req.user.id
      );
      createdViolation = {
        id: Number(vioRes.lastInsertRowid),
        reference_no: vioRef,
        category: d.suspected_violation.category,
        severity: d.suspected_violation.severity,
        description: d.suspected_violation.description,
        case_status: 'PENDING_REVIEW',
        review_status: 'REPORTED_FOR_REVIEW',
      };
    }

    const snapshot = buildInspectionSnapshot(db, inspectionId);
    recordInspectionHistory(db, {
      inspectionId,
      eventType: 'CREATED',
      fromStatus: null,
      toStatus: 'DRAFT',
      remarks: `Inspection ${refNo} created at ${cp.name} by ${req.user.full_name}.`,
      actor: req.user,
      snapshot,
    });
    if (previous) {
      recordInspectionHistory(db, {
        inspectionId,
        eventType: 'LINKED',
        fromStatus: null,
        toStatus: initialStatus,
        remarks: `Linked to previous inspection ${previous.reference_no} (${previous.check_post_name}, ${previous.status}). Previous records preserved unchanged.`,
        actor: req.user,
        snapshot,
      });
    }
    if (d.submit) {
      recordInspectionHistory(db, {
        inspectionId,
        eventType: 'SUBMITTED',
        fromStatus: 'DRAFT',
        toStatus: 'SUBMITTED',
        remarks: 'Submitted for authorized supervisory verification.',
        actor: req.user,
        snapshot,
      });
    }

    return { inspectionId, veh, previous, refNo, obsCat, strongDup, createdViolation, unresolvedBefore, snapshot };
  });

  const historyAfter = getVehicleHistoryData(db, regNorm, { excludeInspectionId: created.inspectionId });

  logAuditReq(req, 'INSPECTION_CREATED', 'INSPECTION', created.inspectionId, {
    reference_no: created.refNo,
    vehicle: regNorm,
    check_post_id: d.check_post_id,
    status: initialStatus,
    previous_inspection_id: created.previous?.id || null,
    documents_count: (d.documents || []).length,
    suspected_violation_ref: created.createdViolation?.reference_no || null,
    possible_duplicate: Boolean(created.strongDup),
  });
  if (d.submit) {
    logAuditReq(req, 'INSPECTION_SUBMITTED', 'INSPECTION', created.inspectionId, { reference_no: created.refNo, to: 'SUBMITTED' });
  }

  if (created.strongDup) {
    createNotification({
      userId: req.user.id,
      title: `Possible Duplicate: ${regNorm}`,
      message: `${created.refNo} matches earlier entry ${created.strongDup.reference_no} today. Advisory only; review manually.`,
      severity: 'INFO',
      category: 'AI_ADVISORY',
      entityType: 'INSPECTION',
      entityId: created.inspectionId,
    });
  }

  if (created.createdViolation) {
    created.createdViolation.sync = queueViolationReportedSync(db, created.createdViolation.id, req.user);
    notifyUsersByRoles(['ADMIN', 'SENIOR_OFFICER', 'CHECKPOST_OFFICER'], {
      title: `Suspected Violation Reported: ${created.createdViolation.category}`,
      message: `${created.createdViolation.reference_no} recorded at ${cp.name} for vehicle ${regNorm} (inspection ${created.refNo}). Status: PENDING_REVIEW — suspected only, not confirmed. Origin: ${cp.name}.`,
      severity: created.createdViolation.severity === 'CRITICAL' ? 'CRITICAL' : created.createdViolation.severity === 'HIGH' ? 'WARNING' : 'INFO',
      category: 'VIOLATION',
      entityType: 'VIOLATION',
      entityId: created.createdViolation.id,
    });
    logAuditReq(req, 'VIOLATION_REPORTED', 'VIOLATION', created.createdViolation.id, {
      reference_no: created.createdViolation.reference_no,
      inspection_reference: created.refNo,
      category: created.createdViolation.category,
      severity: created.createdViolation.severity,
      case_status: 'PENDING_REVIEW',
    });
  }

  let unresolvedAlert = null;
  if (created.unresolvedBefore.unresolved_count > 0) {
    const highSeverity = created.unresolvedBefore.unresolved_violations.some((v) => ['HIGH', 'CRITICAL'].includes(v.severity));
    const parts = [];
    if (created.unresolvedBefore.unresolved_violations.length) {
      parts.push(`${created.unresolvedBefore.unresolved_violations.length} unresolved suspected violation(s): ${created.unresolvedBefore.unresolved_violations.slice(0, 3).map((v) => `${v.reference_no} (${v.case_status}, ${v.check_post_name}, ${v.inspection_ref})`).join('; ')}`);
    }
    if (created.unresolvedBefore.unresolved_cases.length) {
      parts.push(`${created.unresolvedBefore.unresolved_cases.length} open incident/case(s): ${created.unresolvedBefore.unresolved_cases.slice(0, 3).map((c) => `${c.incident_code} (${c.status}, ${c.check_post_name || 'Unknown post'})`).join('; ')}`);
    }
    const alertPayload = {
      title: `Unresolved Case Alert: ${regNorm}`,
      message: `Vehicle ${regNorm} arrived at ${cp.name} (new inspection ${created.refNo}). Prior unresolved records — ${parts.join(' | ')}.`,
      severity: highSeverity ? 'CRITICAL' : 'WARNING',
      category: 'UNRESOLVED_CASE_ALERT',
      entityType: 'INSPECTION',
      entityId: created.inspectionId,
    };
    unresolvedAlert = { ...alertPayload, ...created.unresolvedBefore, has_unresolved_cases: true, registration_number: regNorm };
    createNotification({ ...alertPayload, userId: req.user.id });
    notifyUsersByRoles(['SENIOR_OFFICER', 'ADMIN'], alertPayload, { excludeUserId: req.user.id });
    emitEvent('vehicle:unresolved-alert', {
      registration_number: regNorm,
      vehicle_id: created.veh.id,
      new_inspection_id: created.inspectionId,
      new_reference_no: created.refNo,
      check_post_id: d.check_post_id,
      check_post_name: cp.name,
      unresolved_violation_count: created.unresolvedBefore.unresolved_violations.length,
      unresolved_case_count: created.unresolvedBefore.unresolved_cases.length,
      unresolved_violations: created.unresolvedBefore.unresolved_violations.slice(0, 5),
      unresolved_cases: created.unresolvedBefore.unresolved_cases.slice(0, 5),
      message: alertPayload.message,
      timestamp: now.toISOString(),
    });
  }

  emitEvent('inspection:created', {
    id: created.inspectionId,
    reference_no: created.refNo,
    registration_number: regNorm,
    vehicle_id: created.veh.id,
    check_post_id: d.check_post_id,
    check_post_name: cp.name,
    status: initialStatus,
    officer_name: req.user.full_name,
    previous_inspection_id: created.previous?.id || null,
    has_unresolved_cases: created.unresolvedBefore.unresolved_count > 0,
    timestamp: now.toISOString(),
  });

  res.status(201).json({
    id: created.inspectionId,
    reference_no: created.refNo,
    status: initialStatus,
    observation_category: created.obsCat,
    possible_duplicate: Boolean(created.strongDup),
    duplicate_matches: dupCandidates,
    previous_inspection: created.previous
      ? { ...created.previous, label: `${created.previous.reference_no} — ${created.previous.check_post_name} (${created.previous.status})` }
      : null,
    previous_inspections_count: historyAfter.total_previous_inspections,
    vehicle_history_summary: {
      total_previous_inspections: historyAfter.total_previous_inspections,
      total_verified_inspections: historyAfter.total_verified_inspections,
      previous_check_posts: historyAfter.previous_check_posts,
      pending_document_verifications: historyAfter.pending_document_verifications,
      unresolved_violations: historyAfter.unresolved_violations,
      unresolved_cases: historyAfter.unresolved_cases,
      has_unresolved_cases: historyAfter.has_unresolved_cases,
    },
    unresolved_case_alert: unresolvedAlert,
    created_violation: created.createdViolation,
    message: d.submit
      ? 'Inspection saved and submitted for authorized verification.'
      : 'Inspection saved as draft. Submit when ready for authorized verification.',
  });
});

router.post('/:id/submit', requirePermissions('inspections:update'), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const insp = db.prepare(`
    SELECT vi.*, cp.name AS check_post_name, v.registration_number
    FROM vehicle_inspections vi
    JOIN check_posts cp ON cp.id = vi.check_post_id
    JOIN vehicles v ON v.id = vi.vehicle_id
    WHERE vi.id = ?
  `).get(id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!isOwnOrAssignedInspector(req.user, insp)) {
    return res.status(403).json({ error: 'Not authorized to submit this inspection.' });
  }
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({ error: 'Verified inspections are immutable and cannot be resubmitted. Use an authorized correction entry instead.' });
  }
  if (insp.status === 'SUBMITTED') {
    return res.json({ id, reference_no: insp.reference_no, status: 'SUBMITTED', message: 'Inspection is already submitted for verification.' });
  }
  if (!['DRAFT', 'REJECTED', 'FLAGGED_FOR_REVIEW'].includes(insp.status)) {
    return res.status(409).json({ error: `Inspection in status ${insp.status} cannot be submitted now.` });
  }

  const remarks = `Submitted for authorized verification by ${req.user.full_name}.`;
  const eventType = ['REJECTED', 'FLAGGED_FOR_REVIEW'].includes(insp.status) ? 'RESUBMITTED' : 'SUBMITTED';
  withTransaction(() => {
    db.prepare(`
      UPDATE vehicle_inspections
      SET status = 'SUBMITTED', submitted_at = datetime('now'), verification_remarks = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(id);
    recordInspectionHistory(db, {
      inspectionId: id,
      eventType,
      fromStatus: insp.status,
      toStatus: 'SUBMITTED',
      remarks,
      actor: req.user,
    });
  });

  logAuditReq(req, 'INSPECTION_SUBMITTED', 'INSPECTION', id, {
    reference_no: insp.reference_no,
    from: insp.status,
    to: 'SUBMITTED',
    check_post_id: insp.check_post_id,
  });

  const payload = getInspectionRealtimePayload(db, id);
  emitEvent('inspection:submitted', payload);
  emitEvent('inspection:updated', payload);

  notifyUsersByRoles(['SENIOR_OFFICER', 'ADMIN'], {
    title: `Inspection Awaiting Verification: ${insp.reference_no}`,
    message: `${insp.reference_no} for vehicle ${insp.registration_number} submitted from ${insp.check_post_name} by ${req.user.full_name}. Originating check post: ${insp.check_post_name}.`,
    severity: 'INFO',
    category: 'VERIFICATION',
    entityType: 'INSPECTION',
    entityId: id,
  }, { excludeUserId: req.user.id });

  res.json({ id, reference_no: insp.reference_no, status: 'SUBMITTED', message: 'Inspection submitted for authorized verification.' });
});

router.post('/:id/start-verification', requirePermissions('inspections:verify'), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const insp = db.prepare('SELECT * FROM vehicle_inspections WHERE id = ?').get(id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({ error: 'Inspection is already verified and immutable.' });
  }
  if (insp.status === 'UNDER_VERIFICATION') {
    return res.json({ id, reference_no: insp.reference_no, status: 'UNDER_VERIFICATION', message: 'Inspection is already under verification.' });
  }
  if (!['SUBMITTED', 'FLAGGED_FOR_REVIEW'].includes(insp.status)) {
    return res.status(409).json({ error: `Only submitted or flagged inspections can be taken up for verification (current: ${insp.status}).` });
  }

  withTransaction(() => {
    db.prepare("UPDATE vehicle_inspections SET status = 'UNDER_VERIFICATION', updated_at = datetime('now') WHERE id = ?").run(id);
    recordInspectionHistory(db, {
      inspectionId: id,
      eventType: 'VERIFICATION_STARTED',
      fromStatus: insp.status,
      toStatus: 'UNDER_VERIFICATION',
      remarks: `Verification taken up by ${req.user.full_name} (${req.user.role_name || req.user.role_code}).`,
      actor: req.user,
    });
  });

  logAuditReq(req, 'INSPECTION_VERIFICATION_STARTED', 'INSPECTION', id, {
    reference_no: insp.reference_no,
    from: insp.status,
    to: 'UNDER_VERIFICATION',
  });
  const payload = getInspectionRealtimePayload(db, id);
  emitEvent('inspection:updated', payload);
  res.json({ id, reference_no: insp.reference_no, status: 'UNDER_VERIFICATION', message: 'Inspection moved to UNDER_VERIFICATION.' });
});

const decisionSchema = z.object({
  decision: z.enum(['VERIFIED', 'REJECTED', 'FLAGGED_FOR_REVIEW', 'UNDER_VERIFICATION']),
  remarks: z.string().trim().min(3).max(1500),
});

router.post('/:id/verify', requirePermissions('inspections:verify'), validateBody(decisionSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const { decision, remarks } = req.validated;
  const db = getDb();
  const insp = db.prepare(`
    SELECT vi.*, cp.name AS check_post_name, cp.code AS check_post_code, v.registration_number
    FROM vehicle_inspections vi
    JOIN check_posts cp ON cp.id = vi.check_post_id
    JOIN vehicles v ON v.id = vi.vehicle_id
    WHERE vi.id = ?
  `).get(id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (insp.status === 'VERIFIED') {
    return res.status(409).json({ error: 'This inspection is already VERIFIED and immutable. Verified records cannot be overwritten; add an authorized correction entry instead.' });
  }
  if (!['SUBMITTED', 'UNDER_VERIFICATION', 'FLAGGED_FOR_REVIEW'].includes(insp.status)) {
    return res.status(409).json({ error: `Inspection in status ${insp.status} cannot be verified. It must be SUBMITTED or UNDER_VERIFICATION first.` });
  }
  if (decision === 'VERIFIED' && !['ADMIN', 'SENIOR_OFFICER'].includes(req.user.role_code) && !req.user.permissions.includes('inspections:verify')) {
    return res.status(403).json({ error: 'Only authorized officers with inspections:verify may mark an inspection VERIFIED.' });
  }

  withTransaction(() => {
    if (decision === 'VERIFIED') {
      db.prepare(`
        UPDATE vehicle_inspections
        SET status = 'VERIFIED', verified_by = ?, verified_at = datetime('now'), verification_remarks = ?,
            sync_status = 'PENDING', updated_at = datetime('now')
        WHERE id = ?
      `).run(req.user.id, remarks, id);
      recordInspectionHistory(db, {
        inspectionId: id,
        eventType: 'VERIFIED',
        fromStatus: insp.status,
        toStatus: 'VERIFIED',
        remarks,
        actor: req.user,
      });
    } else if (decision === 'UNDER_VERIFICATION') {
      db.prepare("UPDATE vehicle_inspections SET status = 'UNDER_VERIFICATION', verification_remarks = ?, updated_at = datetime('now') WHERE id = ?").run(remarks, id);
      recordInspectionHistory(db, {
        inspectionId: id,
        eventType: 'VERIFICATION_STARTED',
        fromStatus: insp.status,
        toStatus: 'UNDER_VERIFICATION',
        remarks,
        actor: req.user,
      });
    } else if (decision === 'REJECTED') {
      db.prepare("UPDATE vehicle_inspections SET status = 'REJECTED', verified_by = NULL, verified_at = NULL, verification_remarks = ?, updated_at = datetime('now') WHERE id = ?").run(remarks, id);
      recordInspectionHistory(db, {
        inspectionId: id,
        eventType: 'REJECTED',
        fromStatus: insp.status,
        toStatus: 'REJECTED',
        remarks,
        actor: req.user,
      });
    } else {
      db.prepare("UPDATE vehicle_inspections SET status = 'FLAGGED_FOR_REVIEW', verified_by = NULL, verified_at = NULL, verification_remarks = ?, updated_at = datetime('now') WHERE id = ?").run(remarks, id);
      recordInspectionHistory(db, {
        inspectionId: id,
        eventType: 'FLAGGED_FOR_REVIEW',
        fromStatus: insp.status,
        toStatus: 'FLAGGED_FOR_REVIEW',
        remarks,
        actor: req.user,
      });
    }
  });

  if (decision === 'VERIFIED') {
    const syncResult = queueInspectionVerificationSync(db, id, req.user);
    logAuditReq(req, 'INSPECTION_VERIFIED', 'INSPECTION', id, {
      reference_no: insp.reference_no,
      vehicle: insp.registration_number,
      from: insp.status,
      to: 'VERIFIED',
      remarks,
      verified_by: req.user.username,
      verified_role: req.user.role_code,
      sync_status: syncResult?.sync_status,
      sync_targets: syncResult?.total_targets,
      sync_synced: syncResult?.synced,
      sync_failed: syncResult?.failed,
    });

    const syncText = syncResult && syncResult.total_targets > 0
      ? `Sync status: ${syncResult.sync_status} (${syncResult.synced}/${syncResult.total_targets} authorized check posts delivered${syncResult.failed ? `, ${syncResult.failed} failed and queued for automatic retry` : ''}).`
      : 'Record stored centrally; no other active check post required delivery.';
    notifyUsersByRoles(['ADMIN', 'SENIOR_OFFICER', 'CHECKPOST_OFFICER'], {
      title: `Inspection Verified & Synchronized: ${insp.reference_no}`,
      message: `${insp.reference_no} for vehicle ${insp.registration_number} verified by ${req.user.full_name} (${req.user.role_name || req.user.role_code}). Originating check post: ${insp.check_post_name}. ${syncText}`,
      severity: syncResult?.failed > 0 ? 'WARNING' : 'INFO',
      category: 'INSPECTION_VERIFIED',
      entityType: 'INSPECTION',
      entityId: id,
    });

    return res.json({
      id,
      reference_no: insp.reference_no,
      status: 'VERIFIED',
      verification_remarks: remarks,
      verified_at: new Date().toISOString(),
      sync: syncResult,
      message: 'Inspection verified. Centralized record updated and synchronized to authorized check posts.',
    });
  }

  const eventAction = decision === 'UNDER_VERIFICATION' ? 'INSPECTION_VERIFICATION_STARTED' : decision === 'REJECTED' ? 'INSPECTION_REJECTED' : 'INSPECTION_FLAGGED_FOR_REVIEW';
  logAuditReq(req, eventAction, 'INSPECTION', id, { reference_no: insp.reference_no, from: insp.status, to: decision, remarks });

  const payload = getInspectionRealtimePayload(db, id);
  emitEvent('inspection:updated', payload);

  if (decision === 'UNDER_VERIFICATION') {
    if (insp.inspecting_officer_id !== req.user.id) {
      createNotification({
        userId: insp.inspecting_officer_id,
        title: `Verification Started: ${insp.reference_no}`,
        message: `${insp.reference_no} for ${insp.registration_number} is now UNDER_VERIFICATION by ${req.user.full_name}. Remarks: ${remarks}`,
        severity: 'INFO',
        category: 'VERIFICATION',
        entityType: 'INSPECTION',
        entityId: id,
      });
    }
    return res.json({ id, reference_no: insp.reference_no, status: 'UNDER_VERIFICATION', verification_remarks: remarks, message: 'Inspection marked UNDER_VERIFICATION.' });
  }

  const decisionLabel = decision === 'REJECTED' ? 'Rejected' : 'Flagged for Review';
  const notifyPayload = {
    title: `Inspection ${decisionLabel}: ${insp.reference_no}`,
    message: `${insp.reference_no} for ${insp.registration_number} at ${insp.check_post_name} was marked ${decision} by ${req.user.full_name}. Remarks: ${remarks}`,
    severity: decision === 'REJECTED' ? 'WARNING' : 'INFO',
    category: 'VERIFICATION',
    entityType: 'INSPECTION',
    entityId: id,
  };
  if (insp.inspecting_officer_id !== req.user.id) {
    createNotification({ ...notifyPayload, userId: insp.inspecting_officer_id });
  }
  notifyUsersByRoles(['SENIOR_OFFICER', 'ADMIN'], notifyPayload, { excludeUserId: req.user.id });
  res.json({ id, reference_no: insp.reference_no, status: decision, verification_remarks: remarks, message: `Inspection marked ${decision}.` });
});

const correctionSchema = z.object({
  correction: z.string().trim().min(5).max(1500),
});

router.post('/:id/corrections', requirePermissions('inspections:verify'), validateBody(correctionSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const insp = db.prepare(`
    SELECT vi.id, vi.reference_no, vi.status, vi.check_post_id, vi.inspecting_officer_id, v.registration_number, cp.name AS check_post_name
    FROM vehicle_inspections vi
    JOIN vehicles v ON v.id = vi.vehicle_id
    JOIN check_posts cp ON cp.id = vi.check_post_id
    WHERE vi.id = ?
  `).get(id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (insp.status !== 'VERIFIED') {
    return res.status(409).json({ error: 'Corrections are recorded only against VERIFIED records. Use the normal verification workflow for other statuses.' });
  }
  const correction = req.validated.correction;
  const historyId = recordInspectionHistory(db, {
    inspectionId: id,
    eventType: 'CORRECTION_ADDED',
    fromStatus: 'VERIFIED',
    toStatus: 'VERIFIED',
    remarks: `Authorized correction/addendum (original verified record preserved unchanged): ${correction}`,
    actor: req.user,
  });
  logAuditReq(req, 'INSPECTION_CORRECTION_ADDED', 'INSPECTION', id, {
    reference_no: insp.reference_no,
    correction,
    immutable_original: true,
    history_id: historyId,
  });

  const payload = getInspectionRealtimePayload(db, id);
  emitEvent('inspection:correction', { ...payload, history_id: historyId, correction });
  emitEvent('inspection:updated', payload);

  const notifyPayload = {
    title: `Correction Added to Verified Inspection: ${insp.reference_no}`,
    message: `${req.user.full_name} added an authorized correction to verified inspection ${insp.reference_no} (${insp.registration_number}). Original verified record was not overwritten.`,
    severity: 'INFO',
    category: 'INSPECTION_CORRECTION',
    entityType: 'INSPECTION',
    entityId: id,
  };
  if (insp.inspecting_officer_id !== req.user.id) {
    createNotification({ ...notifyPayload, userId: insp.inspecting_officer_id });
  }
  notifyCommandCenter(notifyPayload);

  res.status(201).json({
    inspection_id: id,
    reference_no: insp.reference_no,
    history_id: historyId,
    message: 'Authorized correction appended to the immutable inspection history. Verified core record was not modified.',
  });
});

const patchSchema = z.object({
  observations: z.string().trim().max(1500),
});

router.patch('/:id', requirePermissions('inspections:update'), validateBody(patchSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const existing = db.prepare('SELECT * FROM vehicle_inspections WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Inspection not found.' });
  if (!isOwnOrAssignedInspector(req.user, existing)) {
    return res.status(403).json({ error: 'Not authorized to update this inspection.' });
  }
  if (existing.status === 'VERIFIED') {
    return res.status(409).json({ error: 'Verified inspections are immutable. Use the authorized correction entry workflow.' });
  }
  if (!['DRAFT', 'REJECTED'].includes(existing.status)) {
    return res.status(409).json({ error: `Inspection in status ${existing.status} cannot be edited directly. Only DRAFT or REJECTED inspections are editable; resubmit after review instead.` });
  }
  const newObs = req.validated.observations;
  const obsCat = categorizeObservation(newObs || '');
  db.prepare(
    "UPDATE vehicle_inspections SET observations = ?, observation_category = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(newObs, obsCat.category, id);

  logAuditReq(req, 'INSPECTION_UPDATED', 'INSPECTION', id, {
    reference_no: existing.reference_no,
    fields: ['observations'],
    status_unchanged: existing.status,
  });
  emitEvent('inspection:updated', getInspectionRealtimePayload(db, id));
  res.json({ message: 'Inspection observations updated.' });
});

module.exports = router;
