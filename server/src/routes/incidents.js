const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db');
const { generateRefNo } = require('../security');
const { authenticate, requirePermissions, canAccessCheckPost } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');
const { createNotification, notifyCommandCenter } = require('../services/notifications');
const { emitEvent } = require('../services/realtime');

const router = express.Router();
router.use(authenticate);

const ALL_STATUSES = ['NEW', 'REPORTED', 'ACKNOWLEDGED', 'ASSIGNED', 'UNDER_INVESTIGATION', 'ACTION_TAKEN', 'PENDING_REVIEW', 'CLOSED'];

router.get('/', requirePermissions('incidents:read'), (req, res) => {
  const db = getDb();
  const { status, severity, category, check_post_id, q } = req.query;
  const where = [];
  const params = [];

  if (req.user.role_code === 'CHECKPOST_OFFICER') {
    if (req.user.assignedCheckPostIds.length === 0) {
      where.push('(i.reported_by = ? OR i.assigned_to = ?)');
      params.push(req.user.id, req.user.id);
    } else {
      where.push(`(i.check_post_id IN (${req.user.assignedCheckPostIds.map(() => '?').join(',')}) OR i.reported_by = ? OR i.assigned_to = ?)`);
      params.push(...req.user.assignedCheckPostIds, req.user.id, req.user.id);
    }
  }
  if (status) {
    where.push('i.status = ?');
    params.push(status);
  }
  if (severity) {
    where.push('i.severity = ?');
    params.push(severity);
  }
  if (category) {
    where.push('i.category = ?');
    params.push(category);
  }
  if (check_post_id) {
    where.push('i.check_post_id = ?');
    params.push(safeInt(check_post_id));
  }
  if (q) {
    where.push('(i.incident_code LIKE ? OR i.title LIKE ? OR i.vehicle_reg LIKE ? OR i.description LIKE ? OR cp.name LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }

  const rows = db
    .prepare(
      `SELECT i.*, cp.name AS check_post_name, cp.code AS check_post_code, cp.taluk,
              rep.full_name AS reported_by_name, asg.full_name AS assigned_to_name,
              vi.reference_no AS inspection_ref,
              (SELECT COUNT(*) FROM evidence_files ef WHERE ef.incident_id = i.id) AS evidence_count
       FROM incidents i
       JOIN check_posts cp ON cp.id = i.check_post_id
       JOIN users rep ON rep.id = i.reported_by
       LEFT JOIN users asg ON asg.id = i.assigned_to
       LEFT JOIN vehicle_inspections vi ON vi.id = i.inspection_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY i.id DESC`
    )
    .all(...params);

  res.json({ incidents: rows });
});

router.get('/:id', requirePermissions('incidents:read'), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const inc = db
    .prepare(
      `SELECT i.*, cp.name AS check_post_name, cp.code AS check_post_code, cp.taluk,
              rep.full_name AS reported_by_name, asg.full_name AS assigned_to_name, asg.rank_title AS assigned_to_rank,
              vi.reference_no AS inspection_ref, vol.reference_no AS violation_ref
       FROM incidents i
       JOIN check_posts cp ON cp.id = i.check_post_id
       JOIN users rep ON rep.id = i.reported_by
       LEFT JOIN users asg ON asg.id = i.assigned_to
       LEFT JOIN vehicle_inspections vi ON vi.id = i.inspection_id
       LEFT JOIN violations vol ON vol.id = i.violation_id
       WHERE i.id = ?`
    )
    .get(id);

  if (!inc) return res.status(404).json({ error: 'Incident not found.' });
  if (req.user.role_code === 'CHECKPOST_OFFICER' && !canAccessCheckPost(req.user, inc.check_post_id) && inc.reported_by !== req.user.id && inc.assigned_to !== req.user.id) {
    return res.status(403).json({ error: 'Not authorized to view this incident.' });
  }

  const history = db
    .prepare(
      `SELECT h.*, u.full_name AS actor_name, r.code AS actor_role
       FROM incident_action_history h
       JOIN users u ON u.id = h.actor_id
       JOIN roles r ON r.id = u.role_id
       WHERE h.incident_id = ?
       ORDER BY h.id ASC`
    )
    .all(id);

  const approvals = db
    .prepare(
      `SELECT sa.*, u.full_name AS approved_by_name, u.rank_title
       FROM supervisory_approvals sa
       JOIN users u ON u.id = sa.approved_by
       WHERE sa.entity_type = 'INCIDENT' AND sa.entity_id = ?
       ORDER BY sa.id DESC`
    )
    .all(id);

  const assignments = db
    .prepare(
      `SELECT ia.*, to_u.full_name AS assigned_to_name, by_u.full_name AS assigned_by_name
       FROM incident_assignments ia
       JOIN users to_u ON to_u.id = ia.assigned_to
       JOIN users by_u ON by_u.id = ia.assigned_by
       WHERE ia.incident_id = ?
       ORDER BY ia.id DESC`
    )
    .all(id);

  const evidence = db
    .prepare(
      `SELECT id, reference_no, evidence_type, original_name, mime_type, size_bytes, sha256_hash, description, uploaded_at
       FROM evidence_files WHERE incident_id = ? ORDER BY id DESC`
    )
    .all(id);

  res.json({ incident: inc, history, approvals, assignments, evidence });
});

const createIncSchema = z.object({
  title: z.string().trim().min(4).max(200),
  check_post_id: z.number().int().positive(),
  inspection_id: z.number().int().positive().optional().nullable(),
  vehicle_reg: z.string().trim().max(30).optional().nullable(),
  category: z.string().trim().min(2).max(100),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('MEDIUM'),
  description: z.string().trim().min(5).max(1500),
});

router.post('/', requirePermissions('incidents:create'), validateBody(createIncSchema), (req, res) => {
  const d = req.validated;
  if (!canAccessCheckPost(req.user, d.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized for this check post.' });
  }
  const db = getDb();
  const cp = db.prepare('SELECT id, name, latitude, longitude FROM check_posts WHERE id = ?').get(d.check_post_id);
  if (!cp) return res.status(404).json({ error: 'Check post not found.' });

  const code = generateRefNo('INC');
  const info = db
    .prepare(
      `INSERT INTO incidents
       (incident_code, title, inspection_id, check_post_id, vehicle_reg, category, severity, status, description, location_desc, latitude, longitude, reported_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'REPORTED', ?, ?, ?, ?, ?, 0)`
    )
    .run(code, d.title, d.inspection_id || null, d.check_post_id, d.vehicle_reg || null, d.category, d.severity, d.description, cp.name, cp.latitude, cp.longitude, req.user.id);

  const incId = Number(info.lastInsertRowid);
  db.prepare(
    "INSERT INTO incident_action_history (incident_id, actor_id, action_type, from_status, to_status, notes) VALUES (?, ?, 'CREATED', NULL, 'REPORTED', ?)"
  ).run(incId, req.user.id, 'Digital incident report submitted.');

  notifyCommandCenter({
    title: `New Incident (${d.severity}): ${code}`,
    message: `${d.title} at ${cp.name}.`,
    severity: d.severity === 'CRITICAL' ? 'CRITICAL' : d.severity === 'HIGH' ? 'WARNING' : 'INFO',
    category: 'INCIDENT',
    entityType: 'INCIDENT',
    entityId: incId,
  });

  logAuditReq(req, 'INCIDENT_CREATED', 'INCIDENT', incId, { incident_code: code, category: d.category });
  emitEvent('incident:created', { id: incId, incident_code: code, title: d.title, severity: d.severity, check_post_name: cp.name });

  res.status(201).json({ id: incId, incident_code: code, message: 'Incident report generated.' });
});

// Assign incident (Senior Officer / Admin)
const assignSchema = z.object({
  assigned_to: z.number().int().positive(),
  notes: z.string().trim().max(500).optional().nullable(),
});

router.post('/:id/assign', requirePermissions('incidents:assign'), validateBody(assignSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const { assigned_to, notes } = req.validated;
  const db = getDb();
  const inc = db.prepare('SELECT * FROM incidents WHERE id = ?').get(id);
  if (!inc) return res.status(404).json({ error: 'Incident not found.' });
  const target = db.prepare('SELECT id, full_name FROM users WHERE id = ? AND is_active = 1').get(assigned_to);
  if (!target) return res.status(404).json({ error: 'Assigned officer not found.' });

  const nextStatus = ['NEW', 'REPORTED', 'ACKNOWLEDGED'].includes(inc.status) ? 'ASSIGNED' : inc.status;
  db.prepare("UPDATE incidents SET assigned_to = ?, status = ?, updated_at = datetime('now') WHERE id = ?").run(assigned_to, nextStatus, id);
  db.prepare('INSERT INTO incident_assignments (incident_id, assigned_to, assigned_by, notes) VALUES (?, ?, ?, ?)').run(
    id, assigned_to, req.user.id, notes || null
  );
  db.prepare(
    "INSERT INTO incident_action_history (incident_id, actor_id, action_type, from_status, to_status, notes) VALUES (?, ?, 'ASSIGNED', ?, ?, ?)"
  ).run(id, req.user.id, inc.status, nextStatus, `Assigned to ${target.full_name}. ${notes || ''}`.trim());

  createNotification({
    userId: assigned_to,
    title: `Incident Assigned: ${inc.incident_code}`,
    message: `${inc.title}. ${notes || 'Please acknowledge and investigate.'}`,
    severity: inc.severity === 'CRITICAL' ? 'CRITICAL' : 'WARNING',
    category: 'ASSIGNMENT',
    entityType: 'INCIDENT',
    entityId: id,
  });

  logAuditReq(req, 'INCIDENT_ASSIGNED', 'INCIDENT', id, { assigned_to: target.full_name });
  emitEvent('incident:updated', { id, incident_code: inc.incident_code, status: nextStatus, assigned_to_name: target.full_name });
  res.json({ message: `Incident assigned to ${target.full_name}.` });
});

// Status update & chronological action log
const statusSchema = z.object({
  status: z.enum(ALL_STATUSES),
  notes: z.string().trim().min(2).max(1000),
});

router.post('/:id/status', requirePermissions('incidents:update'), validateBody(statusSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const { status, notes } = req.validated;
  const db = getDb();
  const inc = db.prepare('SELECT * FROM incidents WHERE id = ?').get(id);
  if (!inc) return res.status(404).json({ error: 'Incident not found.' });

  if (status === 'CLOSED' && !req.user.permissions.includes('incidents:approve') && req.user.role_code !== 'ADMIN') {
    return res.status(403).json({ error: 'Only Senior Police Officers or Administrators can close an incident.' });
  }
  if (req.user.role_code === 'CHECKPOST_OFFICER' && !canAccessCheckPost(req.user, inc.check_post_id) && inc.assigned_to !== req.user.id && inc.reported_by !== req.user.id) {
    return res.status(403).json({ error: 'Not authorized to update this incident.' });
  }

  db.prepare(
    `UPDATE incidents
     SET status = ?,
         acknowledged_at = CASE WHEN ? = 'ACKNOWLEDGED' AND acknowledged_at IS NULL THEN datetime('now') ELSE acknowledged_at END,
         closed_at = CASE WHEN ? = 'CLOSED' THEN datetime('now') ELSE closed_at END,
         closure_notes = CASE WHEN ? = 'CLOSED' THEN ? ELSE closure_notes END,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(status, status, status, status, notes, id);

  db.prepare(
    "INSERT INTO incident_action_history (incident_id, actor_id, action_type, from_status, to_status, notes) VALUES (?, ?, 'STATUS_UPDATE', ?, ?, ?)"
  ).run(id, req.user.id, inc.status, status, notes);

  logAuditReq(req, 'INCIDENT_STATUS_UPDATED', 'INCIDENT', id, { from: inc.status, to: status });
  emitEvent('incident:updated', { id, incident_code: inc.incident_code, status });
  res.json({ message: `Incident status updated to ${status}.` });
});

// Supervisory Approval
const approvalSchema = z.object({
  decision: z.enum(['APPROVED', 'RETURNED_FOR_REVIEW', 'REJECTED', 'ESCALATED']),
  remarks: z.string().trim().min(3).max(800),
});

router.post('/:id/approvals', requirePermissions('incidents:approve'), validateBody(approvalSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const { decision, remarks } = req.validated;
  const db = getDb();
  const inc = db.prepare('SELECT * FROM incidents WHERE id = ?').get(id);
  if (!inc) return res.status(404).json({ error: 'Incident not found.' });

  db.prepare(
    "INSERT INTO supervisory_approvals (entity_type, entity_id, decision, remarks, approved_by) VALUES ('INCIDENT', ?, ?, ?, ?)"
  ).run(id, decision, remarks, req.user.id);

  db.prepare(
    "INSERT INTO incident_action_history (incident_id, actor_id, action_type, from_status, to_status, notes) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(id, req.user.id, `SUPERVISORY_${decision}`, inc.status, inc.status, remarks);

  logAuditReq(req, 'SUPERVISORY_APPROVAL', 'INCIDENT', id, { decision });
  emitEvent('incident:updated', { id, incident_code: inc.incident_code, approval: decision });
  res.status(201).json({ message: `Supervisory decision recorded: ${decision}.` });
});

module.exports = router;
