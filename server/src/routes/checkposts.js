const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db');
const { authenticate, requirePermissions, requireRoles, canAccessCheckPost } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');
const { emitEvent } = require('../services/realtime');

const router = express.Router();
router.use(authenticate);

// Approximate Shivamogga District boundary & key connecting highway polylines (clearly labelled as approximate GIS overlay)
const SHIVAMOGGA_GIS_OVERLAYS = {
  is_approximate_demo_layer: true,
  note: 'District boundary and corridor polylines are simplified approximate GIS reference layers for hackathon visualization.',
  district_center: [13.98, 75.38],
  boundary: [
    [14.52, 74.98],
    [14.48, 75.26],
    [14.37, 75.49],
    [14.18, 75.69],
    [14.01, 75.85],
    [13.80, 75.83],
    [13.66, 75.64],
    [13.56, 75.36],
    [13.58, 75.08],
    [13.78, 74.90],
    [14.05, 74.76],
    [14.31, 74.82],
    [14.52, 74.98],
  ],
  routes: [
    {
      name: 'NH-69 Corridor (Bhadravathi – Shivamogga – Sagar – Jog)',
      color: '#2563eb',
      coords: [
        [13.8615, 75.7740],
        [13.8542, 75.6915],
        [13.9245, 75.5678],
        [14.0450, 75.3100],
        [14.1670, 75.0290],
        [14.1785, 74.9910],
      ],
    },
    {
      name: 'NH-169 / SH-1 (Shivamogga – Gajanur – Thirthahalli – Agumbe)',
      color: '#0d9488',
      coords: [
        [13.9245, 75.5678],
        [13.8510, 75.5120],
        [13.7550, 75.3600],
        [13.6889, 75.2454],
        [13.6625, 75.2090],
      ],
    },
    {
      name: 'Northern Border Link (Shivamogga – Shikaripura – Soraba)',
      color: '#6366f1',
      coords: [
        [13.9245, 75.5678],
        [14.1150, 75.4650],
        [14.2708, 75.3510],
        [14.2940, 75.3420],
        [14.3820, 75.0956],
        [14.4050, 75.0840],
      ],
    },
    {
      name: 'Malnad Ghat Link (Sagar – Hosanagara – Thirthahalli)',
      color: '#7c3aed',
      coords: [
        [14.1670, 75.0290],
        [13.9167, 75.0667],
        [13.9020, 75.0540],
        [13.6889, 75.2454],
      ],
    },
  ],
};

// Police Stations
router.get('/stations', (_req, res) => {
  const db = getDb();
  const stations = db.prepare('SELECT * FROM police_stations ORDER BY name').all();
  res.json({ stations });
});

const stationSchema = z.object({
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(3).max(150),
  taluk: z.string().trim().min(2).max(80),
  sub_division: z.string().trim().max(80).optional().nullable(),
  jurisdiction: z.string().trim().max(300).optional().nullable(),
  contact_number: z.string().trim().max(30).optional().nullable(),
  latitude: z.number().min(13.0).max(15.0).optional().nullable(),
  longitude: z.number().min(74.0).max(76.5).optional().nullable(),
});

router.post('/stations', requirePermissions('stations:manage'), validateBody(stationSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();
  try {
    const info = db
      .prepare(
        `INSERT INTO police_stations (code, name, taluk, sub_division, jurisdiction, contact_number, latitude, longitude, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
      )
      .run(d.code, d.name, d.taluk, d.sub_division || null, d.jurisdiction || null, d.contact_number || null, d.latitude || null, d.longitude || null);
    logAuditReq(req, 'STATION_CREATED', 'POLICE_STATION', info.lastInsertRowid, { code: d.code });
    res.status(201).json({ id: Number(info.lastInsertRowid), message: 'Police station registered.' });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'Police station code already exists.' });
    }
    throw err;
  }
});

// GIS Overlays
router.get('/gis-overlays', (_req, res) => {
  res.json(SHIVAMOGGA_GIS_OVERLAYS);
});

// List Check Posts with inspection & violation statistics + assigned officers
router.get('/', (req, res) => {
  const db = getDb();
  const { status, category, taluk, q } = req.query;

  const where = [];
  const params = [];

  if (req.user.role_code === 'CHECKPOST_OFFICER') {
    if (req.user.assignedCheckPostIds.length === 0) {
      return res.json({ check_posts: [] });
    }
    where.push(`cp.id IN (${req.user.assignedCheckPostIds.map(() => '?').join(',')})`);
    params.push(...req.user.assignedCheckPostIds);
  }
  if (status) {
    where.push('cp.operational_status = ?');
    params.push(status);
  }
  if (category) {
    where.push('cp.category = ?');
    params.push(category);
  }
  if (taluk) {
    where.push('cp.taluk = ?');
    params.push(taluk);
  }
  if (q) {
    where.push('(cp.name LIKE ? OR cp.code LIKE ? OR cp.location_desc LIKE ? OR cp.taluk LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }

  const sql = `
    SELECT cp.*,
           ps.name AS police_station_name, ps.code AS police_station_code,
           (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id) AS total_inspections,
           (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status = 'VERIFIED') AS verified_inspections,
           (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status = 'VERIFIED') AS completed_inspections,
           (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW')) AS pending_verifications,
           (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status IN ('DRAFT','SUBMITTED','UNDER_VERIFICATION','REJECTED','FLAGGED_FOR_REVIEW')) AS pending_inspections,
           (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status = 'VERIFIED' AND vi.sync_status = 'SYNCED') AS synchronized_inspections,
           (SELECT COUNT(*) FROM violations v WHERE v.check_post_id = cp.id) AS reported_violations,
           (SELECT COUNT(*) FROM violations v WHERE v.check_post_id = cp.id AND v.case_status NOT IN ('RESOLVED','DISMISSED')) AS unresolved_violations,
           (SELECT COUNT(*) FROM incidents i WHERE i.check_post_id = cp.id AND i.status != 'CLOSED') AS active_incidents
    FROM check_posts cp
    LEFT JOIN police_stations ps ON ps.id = cp.police_station_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY cp.name
  `;

  const rows = db.prepare(sql).all(...params);
  const assignStmt = db.prepare(
    `SELECT oa.id AS assignment_id, oa.user_id, oa.assignment_role, oa.shift,
            u.full_name, u.rank_title, u.badge_number, u.username
     FROM officer_assignments oa
     JOIN users u ON u.id = oa.user_id
     WHERE oa.check_post_id = ? AND oa.is_active = 1
     ORDER BY oa.id`
  );

  const enriched = rows.map((r) => ({
    ...r,
    is_sample_coords: Boolean(r.is_sample_coords),
    is_demo: Boolean(r.is_demo),
    assigned_officers: assignStmt.all(r.id),
  }));

  res.json({ check_posts: enriched });
});

const createCpSchema = z.object({
  code: z.string().trim().min(3).max(30),
  name: z.string().trim().min(3).max(150),
  category: z.enum(['INTER_DISTRICT_BORDER', 'HIGHWAY_MAJOR', 'RURAL_CONNECTOR', 'URBAN_ENTRY', 'SENSITIVE_ZONE']),
  importance_level: z.enum(['HIGH', 'MEDIUM', 'STANDARD']).default('STANDARD'),
  location_desc: z.string().trim().min(3).max(300),
  taluk: z.string().trim().min(2).max(80),
  jurisdiction: z.string().trim().min(2).max(200),
  latitude: z.number().min(13.0).max(15.0),
  longitude: z.number().min(74.0).max(76.5),
  police_station_id: z.number().int().positive().optional().nullable(),
  operational_status: z.enum(['ACTIVE', 'BUSY', 'FREE', 'INACTIVE', 'LOW_STAFF', 'TEMPORARILY_CLOSED', 'OFFLINE']).default('ACTIVE'),
  shift_timing: z.string().trim().max(100).optional().nullable(),
  remarks: z.string().trim().max(400).optional().nullable(),
  is_sample_coords: z.boolean().default(true),
});

router.post('/', requirePermissions('checkposts:manage'), validateBody(createCpSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();
  try {
    const info = db
      .prepare(
        `INSERT INTO check_posts
         (code, name, category, importance_level, location_desc, taluk, jurisdiction, latitude, longitude, police_station_id, operational_status, shift_timing, remarks, is_sample_coords, is_demo, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        d.code.toUpperCase(),
        d.name,
        d.category,
        d.importance_level,
        d.location_desc,
        d.taluk,
        d.jurisdiction,
        d.latitude,
        d.longitude,
        d.police_station_id || null,
        d.operational_status,
        d.shift_timing || '24x7 Rotating',
        d.remarks || null,
        d.is_sample_coords ? 1 : 0,
        req.user.id
      );

    const created = db.prepare('SELECT * FROM check_posts WHERE id = ?').get(info.lastInsertRowid);
    if (req.user.role_code === 'CHECKPOST_OFFICER') {
      db.prepare(
        `INSERT INTO officer_assignments (check_post_id, user_id, assignment_role, shift, is_active, assigned_by)
         VALUES (?, ?, 'POST_INCHARGE', 'ROTATING', 1, ?)`
      ).run(created.id, req.user.id, req.user.id);
    }
    logAuditReq(req, 'CHECKPOST_CREATED', 'CHECK_POST', info.lastInsertRowid, { code: created.code, name: created.name });
    emitEvent('checkpost:updated', { action: 'created', check_post: created });
    res.status(201).json({ check_post: created, message: 'Check post registered successfully.' });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'Check post code already exists.' });
    }
    throw err;
  }
});

const updateCpSchema = createCpSchema.partial();

router.patch('/:id', requirePermissions('checkposts:manage'), validateBody(updateCpSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const existing = db.prepare('SELECT * FROM check_posts WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Check post not found.' });
  if (req.user.role_code === 'CHECKPOST_OFFICER' && !canAccessCheckPost(req.user, id)) {
    return res.status(403).json({ error: 'You can only edit check posts assigned to you.' });
  }

  const d = req.validated;
  db.prepare(
    `UPDATE check_posts
     SET name = ?, category = ?, importance_level = ?, location_desc = ?, taluk = ?,
         jurisdiction = ?, latitude = ?, longitude = ?, police_station_id = ?,
         operational_status = ?, shift_timing = ?, remarks = ?, is_sample_coords = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    d.name ?? existing.name,
    d.category ?? existing.category,
    d.importance_level ?? existing.importance_level,
    d.location_desc ?? existing.location_desc,
    d.taluk ?? existing.taluk,
    d.jurisdiction ?? existing.jurisdiction,
    d.latitude ?? existing.latitude,
    d.longitude ?? existing.longitude,
    d.police_station_id === undefined ? existing.police_station_id : d.police_station_id,
    d.operational_status ?? existing.operational_status,
    d.shift_timing === undefined ? existing.shift_timing : d.shift_timing,
    d.remarks === undefined ? existing.remarks : d.remarks,
    d.is_sample_coords === undefined ? existing.is_sample_coords : d.is_sample_coords ? 1 : 0,
    id
  );
  const updated = db.prepare('SELECT * FROM check_posts WHERE id = ?').get(id);
  logAuditReq(req, 'CHECKPOST_UPDATED', 'CHECK_POST', id, { changes: Object.keys(d) });
  emitEvent('checkpost:updated', { action: 'updated', check_post: updated });
  res.json({ check_post: updated, message: 'Check post updated.' });
});

// Status update (Check Post Officers can update status for their assigned check post)
const statusSchema = z.object({
  operational_status: z.enum(['ACTIVE', 'BUSY', 'FREE', 'INACTIVE', 'LOW_STAFF', 'TEMPORARILY_CLOSED', 'OFFLINE']),
  remarks: z.string().trim().max(300).optional().nullable(),
});

router.patch('/:id/status', requirePermissions('checkposts:status'), validateBody(statusSchema), (req, res) => {
  const id = safeInt(req.params.id);
  if (!canAccessCheckPost(req.user, id)) {
    return res.status(403).json({ error: 'Not authorized to update status for this check post.' });
  }
  const db = getDb();
  const cp = db.prepare('SELECT * FROM check_posts WHERE id = ?').get(id);
  if (!cp) return res.status(404).json({ error: 'Check post not found.' });

  const { operational_status, remarks } = req.validated;
  db.prepare("UPDATE check_posts SET operational_status = ?, updated_at = datetime('now') WHERE id = ?").run(
    operational_status,
    id
  );

  db.prepare(
    `INSERT INTO operational_updates (check_post_id, submitted_by, update_type, status_snapshot, message, priority, is_simulated)
     VALUES (?, ?, 'STATUS_CHANGE', ?, ?, ?, 0)`
  ).run(
    id,
    req.user.id,
    operational_status,
    remarks || `Operational status changed from ${cp.operational_status} to ${operational_status}.`,
    ['LOW_STAFF', 'OFFLINE', 'TEMPORARILY_CLOSED'].includes(operational_status) ? 'HIGH' : 'NORMAL'
  );

  logAuditReq(req, 'CHECKPOST_STATUS_CHANGED', 'CHECK_POST', id, { from: cp.operational_status, to: operational_status });
  emitEvent('checkpost:status', { check_post_id: id, code: cp.code, operational_status, updated_by: req.user.full_name });
  res.json({ message: 'Operational status updated.' });
});

// Assign Officer to Check Post
const assignSchema = z.object({
  user_id: z.number().int().positive(),
  assignment_role: z.enum(['POST_INCHARGE', 'INSPECTING_OFFICER', 'SUPPORT_OFFICER']).default('INSPECTING_OFFICER'),
  shift: z.enum(['MORNING', 'EVENING', 'NIGHT', 'ROTATING']).default('MORNING'),
});

router.post('/:id/assignments', requireRoles('ADMIN', 'SENIOR_OFFICER'), validateBody(assignSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const d = req.validated;
  const db = getDb();
  const cp = db.prepare('SELECT id, name FROM check_posts WHERE id = ?').get(id);
  if (!cp) return res.status(404).json({ error: 'Check post not found.' });
  const officer = db.prepare('SELECT id, full_name FROM users WHERE id = ? AND is_active = 1').get(d.user_id);
  if (!officer) return res.status(404).json({ error: 'Active officer account not found.' });

  const info = db
    .prepare(
      `INSERT INTO officer_assignments (check_post_id, user_id, assignment_role, shift, is_active, assigned_by)
       VALUES (?, ?, ?, ?, 1, ?)`
    )
    .run(id, d.user_id, d.assignment_role, d.shift, req.user.id);

  logAuditReq(req, 'OFFICER_ASSIGNED', 'CHECK_POST', id, { user_id: d.user_id, officer: officer.full_name, shift: d.shift });
  emitEvent('checkpost:assigned', {
    action: 'assigned',
    officer_id: d.user_id,
    officer_name: officer.full_name,
    check_post_id: cp.id,
    check_post_name: cp.name,
    assignment_role: d.assignment_role,
    shift: d.shift,
  }, [`user:${d.user_id}`]);
  res.status(201).json({ id: Number(info.lastInsertRowid), message: `${officer.full_name} assigned to ${cp.name}.` });
});

router.delete('/:id/assignments/:assignmentId', requireRoles('ADMIN', 'SENIOR_OFFICER'), (req, res) => {
  const db = getDb();
  const assignment = db.prepare('SELECT user_id FROM officer_assignments WHERE id = ? AND check_post_id = ?').get(safeInt(req.params.assignmentId), safeInt(req.params.id));
  db.prepare("UPDATE officer_assignments SET is_active = 0, assigned_until = datetime('now') WHERE id = ? AND check_post_id = ?").run(
    safeInt(req.params.assignmentId),
    safeInt(req.params.id)
  );
  logAuditReq(req, 'OFFICER_UNASSIGNED', 'CHECK_POST', req.params.id, { assignmentId: req.params.assignmentId });
  if (assignment) {
    emitEvent('checkpost:assigned', {
      action: 'unassigned',
      officer_id: assignment.user_id,
      check_post_id: safeInt(req.params.id),
    }, [`user:${assignment.user_id}`]);
  }
  res.json({ message: 'Officer assignment removed.' });
});

module.exports = router;
