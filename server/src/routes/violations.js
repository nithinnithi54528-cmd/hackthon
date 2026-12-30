const express = require('express');
const { z } = require('zod');
const { getDb, withTransaction } = require('../db');
const { generateRefNo } = require('../security');
const { authenticate, requirePermissions, canAccessCheckPost } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');
const { categorizeObservation } = require('../services/ai');
const { createNotification, notifyCommandCenter, notifyUsersByRoles } = require('../services/notifications');
const { emitEvent } = require('../services/realtime');
const {
  recordInspectionHistory,
  getViolationRealtimePayload,
  getInspectionRealtimePayload,
  queueViolationReportedSync,
} = require('../services/centralSync');

const router = express.Router();
router.use(authenticate);

const CASE_STATUSES = ['PENDING_REVIEW', 'UNDER_REVIEW', 'CONFIRMED', 'RESOLVED', 'DISMISSED'];
const UNRESOLVED_CASE_STATUSES = ['PENDING_REVIEW', 'UNDER_REVIEW', 'CONFIRMED'];
const VIOLATION_CATEGORIES = [
  'Suspected Illegal Cash Transportation',
  'Suspected Liquor Transportation',
  'Suspected Drug Transportation',
  'Suspected Weapons Transportation',
  'Other Suspected Prohibited Material',
  'Document Irregularities',
  'Other Election-Related Violations',
];

const REVIEW_STATUS_BY_CASE = {
  PENDING_REVIEW: 'REPORTED_FOR_REVIEW',
  UNDER_REVIEW: 'UNDER_REVIEW',
  CONFIRMED: 'CONFIRMED',
  RESOLVED: 'RESOLVED',
  DISMISSED: 'DISMISSED',
};

// Centralized violation monitoring: all authorized officers can view violations from every check post
router.get('/', requirePermissions('violations:read'), (req, res) => {
  const db = getDb();
  const { category, severity, check_post_id, q, case_status, unresolved, reg } = req.query;
  const where = [];
  const params = [];

  if (category) {
    where.push('v.category = ?');
    params.push(category);
  }
  if (severity) {
    where.push('v.severity = ?');
    params.push(severity);
  }
  if (case_status) {
    where.push('v.case_status = ?');
    params.push(case_status);
  }
  if (unresolved === 'true' || unresolved === '1') {
    where.push("v.case_status NOT IN ('RESOLVED', 'DISMISSED')");
  }
  if (check_post_id) {
    where.push('v.check_post_id = ?');
    params.push(safeInt(check_post_id));
  }
  if (reg) {
    where.push("REPLACE(REPLACE(UPPER(veh.registration_number), '-', ''), ' ', '') LIKE ?");
    params.push(`%${String(reg).toUpperCase().replace(/[^A-Z0-9]/g, '')}%`);
  }
  if (q) {
    where.push('(v.reference_no LIKE ? OR v.description LIKE ? OR veh.registration_number LIKE ? OR cp.name LIKE ? OR vi.reference_no LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }

  const rows = db
    .prepare(
      `SELECT v.*, vi.reference_no AS inspection_ref, vi.status AS inspection_status,
              veh.registration_number,
              cp.name AS check_post_name, cp.code AS check_post_code, cp.latitude, cp.longitude,
              u.full_name AS reported_by_name,
              ru.full_name AS reviewed_by_name,
              (SELECT i.id FROM incidents i WHERE i.violation_id = v.id LIMIT 1) AS linked_incident_id,
              (SELECT i.incident_code FROM incidents i WHERE i.violation_id = v.id LIMIT 1) AS linked_incident_code,
              (SELECT i.status FROM incidents i WHERE i.violation_id = v.id LIMIT 1) AS linked_incident_status
       FROM violations v
       JOIN vehicle_inspections vi ON vi.id = v.inspection_id
       JOIN vehicles veh ON veh.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = v.check_post_id
       JOIN users u ON u.id = v.reported_by
       LEFT JOIN users ru ON ru.id = v.reviewed_by
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY v.id DESC`
    )
    .all(...params);

  const summary = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN case_status = 'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pending_review,
      SUM(CASE WHEN case_status = 'UNDER_REVIEW' THEN 1 ELSE 0 END) AS under_review,
      SUM(CASE WHEN case_status = 'CONFIRMED' THEN 1 ELSE 0 END) AS confirmed,
      SUM(CASE WHEN case_status = 'RESOLVED' THEN 1 ELSE 0 END) AS resolved,
      SUM(CASE WHEN case_status = 'DISMISSED' THEN 1 ELSE 0 END) AS dismissed,
      SUM(CASE WHEN case_status NOT IN ('RESOLVED', 'DISMISSED') THEN 1 ELSE 0 END) AS unresolved
    FROM violations
  `).get();

  res.json({
    violations: rows.map((r) => ({ ...r, is_unresolved: UNRESOLVED_CASE_STATUSES.includes(r.case_status) })),
    summary: {
      total: summary.total || 0,
      pending_review: summary.pending_review || 0,
      under_review: summary.under_review || 0,
      confirmed: summary.confirmed || 0,
      resolved: summary.resolved || 0,
      dismissed: summary.dismissed || 0,
      unresolved: summary.unresolved || 0,
    },
    case_statuses: CASE_STATUSES,
    advisory: 'A reported violation is a suspected matter only. Only authorized supervisory review may mark a case CONFIRMED, RESOLVED, or DISMISSED.',
  });
});

const createViolationSchema = z.object({
  inspection_id: z.number().int().positive(),
  category: z.enum(VIOLATION_CATEGORIES),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('MEDIUM'),
  description: z.string().trim().min(5).max(1200),
  promote_to_incident: z.boolean().optional().default(false),
});

router.post('/', requirePermissions('violations:create'), validateBody(createViolationSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();
  const insp = db
    .prepare(
      `SELECT vi.id, vi.check_post_id, vi.reference_no, vi.status AS inspection_status,
              veh.registration_number, cp.name AS check_post_name, cp.latitude, cp.longitude,
              u.full_name AS officer_name
       FROM vehicle_inspections vi
       JOIN vehicles veh ON veh.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       JOIN users u ON u.id = vi.inspecting_officer_id
       WHERE vi.id = ?`
    )
    .get(d.inspection_id);
  if (!insp) return res.status(404).json({ error: 'Inspection not found.' });
  if (!canAccessCheckPost(req.user, insp.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized for this check post inspection.' });
  }

  const refNo = generateRefNo('VIO');
  const aiHint = categorizeObservation(d.description);
  const aiNote = `Decision-support categorization: ${aiHint.category}. Suspected matter only; does not establish guilt. Manual supervisory review required.`;

  const created = withTransaction(() => {
    const info = db
      .prepare(
        `INSERT INTO violations
           (reference_no, inspection_id, check_post_id, category, severity, description, source, ai_note,
            review_status, case_status, reported_by, is_demo, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'OFFICER_REPORTED', ?, ?, 'PENDING_REVIEW', ?, 0, datetime('now'))`
      )
      .run(
        refNo,
        d.inspection_id,
        insp.check_post_id,
        d.category,
        d.severity,
        d.description,
        aiNote,
        d.promote_to_incident ? 'ESCALATED_TO_INCIDENT' : 'REPORTED_FOR_REVIEW',
        req.user.id
      );

    const violationId = Number(info.lastInsertRowid);
    let createdIncident = null;

    if (d.promote_to_incident) {
      const incCode = generateRefNo('INC');
      const incRes = db
        .prepare(
          `INSERT INTO incidents
           (incident_code, title, inspection_id, violation_id, check_post_id, vehicle_reg, category, severity, status, description, location_desc, latitude, longitude, reported_by, is_demo)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'REPORTED', ?, ?, ?, ?, ?, 0)`
        )
        .run(
          incCode,
          `${d.category} — ${insp.check_post_name}`,
          d.inspection_id,
          violationId,
          insp.check_post_id,
          insp.registration_number,
          d.category,
          d.severity,
          d.description,
          insp.check_post_name,
          insp.latitude,
          insp.longitude,
          req.user.id
        );
      const incId = Number(incRes.lastInsertRowid);
      db.prepare(
        "INSERT INTO incident_action_history (incident_id, actor_id, action_type, from_status, to_status, notes) VALUES (?, ?, 'CREATED', NULL, 'REPORTED', ?)"
      ).run(incId, req.user.id, `Created from suspected violation ${refNo}. Case status remains PENDING_REVIEW until supervisory review.`);
      createdIncident = { id: incId, incident_code: incCode };
    }

    // Suspected violation flags active work-in-progress inspections for review, but never overwrites a VERIFIED record.
    let flaggedInspection = null;
    if (['DRAFT', 'SUBMITTED', 'UNDER_VERIFICATION'].includes(insp.inspection_status)) {
      db.prepare("UPDATE vehicle_inspections SET status = 'FLAGGED_FOR_REVIEW', updated_at = datetime('now') WHERE id = ?").run(d.inspection_id);
      recordInspectionHistory(db, {
        inspectionId: d.inspection_id,
        eventType: 'FLAGGED_FOR_REVIEW',
        fromStatus: insp.inspection_status,
        toStatus: 'FLAGGED_FOR_REVIEW',
        remarks: `Flagged for supervisory review after suspected violation ${refNo} was reported (${d.category}). Suspicion only; not confirmed.`,
        actor: req.user,
      });
      flaggedInspection = { id: d.inspection_id, reference_no: insp.reference_no, from: insp.inspection_status, to: 'FLAGGED_FOR_REVIEW' };
    }

    return { violationId, createdIncident, flaggedInspection };
  });

  const sync = queueViolationReportedSync(db, created.violationId, req.user);

  if (created.createdIncident) {
    emitEvent('incident:created', {
      id: created.createdIncident.id,
      incident_code: created.createdIncident.incident_code,
      category: d.category,
      severity: d.severity,
      check_post_name: insp.check_post_name,
    });
  }
  if (created.flaggedInspection) {
    logAuditReq(req, 'INSPECTION_FLAGGED_FOR_SUSPECTED_VIOLATION', 'INSPECTION', insp.id, {
      reference_no: insp.reference_no,
      violation_reference: refNo,
      from: created.flaggedInspection.from,
      to: 'FLAGGED_FOR_REVIEW',
    });
    emitEvent('inspection:updated', getInspectionRealtimePayload(db, insp.id));
  }

  const severityForNotif = d.severity === 'CRITICAL' ? 'CRITICAL' : d.severity === 'HIGH' ? 'WARNING' : 'INFO';
  notifyUsersByRoles(['ADMIN', 'SENIOR_OFFICER', 'CHECKPOST_OFFICER'], {
    title: `Suspected Violation (${d.severity}): ${d.category}`,
    message: `${refNo} reported at ${insp.check_post_name} for vehicle ${insp.registration_number} (inspection ${insp.reference_no}). Originating check post: ${insp.check_post_name}. Status: PENDING_REVIEW — suspected only, not confirmed.`,
    severity: severityForNotif,
    category: 'VIOLATION',
    entityType: created.createdIncident ? 'INCIDENT' : 'VIOLATION',
    entityId: created.createdIncident ? created.createdIncident.id : created.violationId,
  }, { excludeUserId: req.user.id });

  logAuditReq(req, 'VIOLATION_REPORTED', 'VIOLATION', created.violationId, {
    reference_no: refNo,
    category: d.category,
    severity: d.severity,
    inspection_reference: insp.reference_no,
    check_post_id: insp.check_post_id,
    case_status: 'PENDING_REVIEW',
    sync_status: sync?.sync_status || null,
    sync_targets: sync?.total_targets ?? null,
  });

  res.status(201).json({
    id: created.violationId,
    reference_no: refNo,
    case_status: 'PENDING_REVIEW',
    incident: created.createdIncident,
    sync,
    message: created.createdIncident
      ? `Suspected violation recorded and incident ${created.createdIncident.incident_code} generated. Case awaits supervisory review.`
      : 'Suspected violation recorded for centralized monitoring and authorized review. It is not treated as confirmed.',
  });
});

const reviewSchema = z.object({
  case_status: z.enum(CASE_STATUSES),
  supervisory_remarks: z.string().trim().min(5).max(1500),
});

// Supervisory review: only authorized reviewers (inspections of ADMIN/SENIOR_OFFICER with violations:review) can change case status
router.patch('/:id/review', requirePermissions('violations:review'), validateBody(reviewSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const violation = db.prepare(`
    SELECT v.*, vi.reference_no AS inspection_ref, veh.registration_number, cp.name AS check_post_name,
           i.id AS incident_id
    FROM violations v
    JOIN vehicle_inspections vi ON vi.id = v.inspection_id
    JOIN vehicles veh ON veh.id = vi.vehicle_id
    JOIN check_posts cp ON cp.id = v.check_post_id
    LEFT JOIN incidents i ON i.violation_id = v.id
    WHERE v.id = ?
  `).get(id);
  if (!violation) return res.status(404).json({ error: 'Violation not found.' });

  const { case_status, supervisory_remarks } = req.validated;
  const previousCaseStatus = violation.case_status || 'PENDING_REVIEW';
  const nextReviewStatus = REVIEW_STATUS_BY_CASE[case_status];

  withTransaction(() => {
    db.prepare(`
      UPDATE violations
      SET case_status = ?, review_status = ?, supervisory_remarks = ?, reviewed_by = ?, reviewed_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ?
    `).run(case_status, nextReviewStatus, supervisory_remarks, req.user.id, id);

    if (violation.incident_id) {
      db.prepare(`
        INSERT INTO incident_action_history (incident_id, actor_id, action_type, from_status, to_status, notes)
        VALUES (?, ?, 'VIOLATION_REVIEW', ?, ?, ?)
      `).run(
        violation.incident_id,
        req.user.id,
        previousCaseStatus,
        case_status,
        `Supervisory review of suspected violation ${violation.reference_no}: ${previousCaseStatus} -> ${case_status}. Remarks: ${supervisory_remarks}`
      );
    }
  });

  logAuditReq(req, 'VIOLATION_REVIEWED', 'VIOLATION', id, {
    reference_no: violation.reference_no,
    from_case_status: previousCaseStatus,
    to_case_status: case_status,
    supervisory_remarks,
    reviewed_by: req.user.username,
    reviewed_role: req.user.role_code,
    inspection_reference: violation.inspection_ref,
  });

  const payload = getViolationRealtimePayload(db, id);
  emitEvent('violation:updated', payload);

  if (violation.reported_by !== req.user.id) {
    createNotification({
      userId: violation.reported_by,
      title: `Violation Case Updated: ${violation.reference_no}`,
      message: `${violation.reference_no} (${violation.registration_number}, ${violation.check_post_name}) case status set to ${case_status} by ${req.user.full_name}. Remarks: ${supervisory_remarks}`,
      severity: case_status === 'CONFIRMED' ? 'WARNING' : 'INFO',
      category: 'VIOLATION_REVIEW',
      entityType: 'VIOLATION',
      entityId: id,
    });
  }
  notifyUsersByRoles(['SENIOR_OFFICER', 'ADMIN'], {
    title: `Violation Case ${case_status.replace(/_/g, ' ')}: ${violation.reference_no}`,
    message: `${violation.reference_no} at ${violation.check_post_name} (${violation.registration_number}) updated from ${previousCaseStatus} to ${case_status}. Remarks: ${supervisory_remarks}`,
    severity: case_status === 'CONFIRMED' ? 'WARNING' : 'INFO',
    category: 'VIOLATION_REVIEW',
    entityType: 'VIOLATION',
    entityId: id,
  }, { excludeUserId: req.user.id });

  res.json({
    id,
    reference_no: violation.reference_no,
    case_status,
    review_status: nextReviewStatus,
    supervisory_remarks,
    reviewed_by: req.user.id,
    message: `Violation case marked ${case_status}. Supervisory remarks recorded in audit history.`,
  });
});

// Promote existing violation to incident (does not auto-confirm the suspected violation)
router.post('/:id/promote', requirePermissions('incidents:create'), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const v = db
    .prepare(
      `SELECT v.*, veh.registration_number, cp.name AS check_post_name, cp.latitude, cp.longitude
       FROM violations v
       JOIN vehicle_inspections vi ON vi.id = v.inspection_id
       JOIN vehicles veh ON veh.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = v.check_post_id
       WHERE v.id = ?`
    )
    .get(id);
  if (!v) return res.status(404).json({ error: 'Violation not found.' });
  if (['RESOLVED', 'DISMISSED'].includes(v.case_status)) {
    return res.status(409).json({ error: `Violation case is already ${v.case_status} and cannot be promoted to an incident.` });
  }
  const existing = db.prepare('SELECT id, incident_code FROM incidents WHERE violation_id = ?').get(id);
  if (existing) return res.json({ incident: existing, message: 'Incident already exists for this violation.' });

  const incCode = generateRefNo('INC');
  const incId = withTransaction(() => {
    const incRes = db
      .prepare(
        `INSERT INTO incidents
         (incident_code, title, inspection_id, violation_id, check_post_id, vehicle_reg, category, severity, status, description, location_desc, latitude, longitude, reported_by, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'REPORTED', ?, ?, ?, ?, ?, 0)`
      )
      .run(incCode, `${v.category} — ${v.check_post_name}`, v.inspection_id, id, v.check_post_id, v.registration_number, v.category, v.severity, v.description, v.check_post_name, v.latitude, v.longitude, req.user.id);
    const newIncId = Number(incRes.lastInsertRowid);
    db.prepare("UPDATE violations SET review_status = 'ESCALATED_TO_INCIDENT', updated_at = datetime('now') WHERE id = ?").run(id);
    db.prepare("INSERT INTO incident_action_history (incident_id, actor_id, action_type, from_status, to_status, notes) VALUES (?, ?, 'CREATED', NULL, 'REPORTED', ?)")
      .run(newIncId, req.user.id, `Escalated from suspected violation ${v.reference_no}. Case status remains ${v.case_status}.`);
    return newIncId;
  });

  logAuditReq(req, 'VIOLATION_ESCALATED', 'INCIDENT', incId, {
    violation_ref: v.reference_no,
    incident_code: incCode,
    case_status: v.case_status,
  });
  emitEvent('incident:created', { id: incId, incident_code: incCode, category: v.category, severity: v.severity, check_post_name: v.check_post_name });
  emitEvent('violation:updated', getViolationRealtimePayload(db, id));
  res.status(201).json({ incident: { id: incId, incident_code: incCode }, message: `Incident ${incCode} generated. Suspected violation case status unchanged (${v.case_status}).` });
});

module.exports = router;
