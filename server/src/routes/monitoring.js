const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db');
const { generateRefNo } = require('../security');
const { authenticate, requirePermissions, canAccessCheckPost } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { emitEvent } = require('../services/realtime');
const { logAuditReq } = require('../services/audit');

const router = express.Router();
router.use(authenticate);

// Live monitoring snapshot
router.get('/snapshot', requirePermissions('monitoring:read'), (req, res) => {
  const db = getDb();
  const checkPosts = db
    .prepare(
      `SELECT cp.id, cp.code, cp.name, cp.taluk, cp.category, cp.operational_status, cp.shift_timing, cp.is_sample_coords,
              ps.name AS police_station_name,
              (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id) AS total_inspections,
              (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status = 'VERIFIED') AS verified_inspections,
              (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status = 'VERIFIED') AS completed_inspections,
              (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW')) AS pending_verifications,
              (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status IN ('DRAFT','SUBMITTED','UNDER_VERIFICATION','REJECTED','FLAGGED_FOR_REVIEW')) AS pending_inspections,
              (SELECT COUNT(*) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id AND vi.status = 'VERIFIED' AND vi.sync_status = 'SYNCED') AS synchronized_inspections,
              (SELECT COUNT(*) FROM violations v WHERE v.check_post_id = cp.id) AS reported_violations,
              (SELECT COUNT(*) FROM violations v WHERE v.check_post_id = cp.id AND v.case_status NOT IN ('RESOLVED','DISMISSED')) AS unresolved_violations,
              (SELECT COUNT(*) FROM incidents i WHERE i.check_post_id = cp.id AND i.status != 'CLOSED') AS pending_cases,
              (SELECT MAX(vi.inspected_at) FROM vehicle_inspections vi WHERE vi.check_post_id = cp.id) AS last_activity_at
       FROM check_posts cp
       LEFT JOIN police_stations ps ON ps.id = cp.police_station_id
       ORDER BY cp.name`
    )
    .all();

  const updates = db
    .prepare(
      `SELECT ou.*, cp.name AS check_post_name, cp.code AS check_post_code, u.full_name AS submitted_by_name, u.rank_title
       FROM operational_updates ou
       JOIN check_posts cp ON cp.id = ou.check_post_id
       JOIN users u ON u.id = ou.submitted_by
       ORDER BY ou.id DESC LIMIT 40`
    )
    .all();

  const messages = db
    .prepare(
      `SELECT m.*, s.full_name AS sender_name, r.code AS sender_role, cp.name AS check_post_name
       FROM messages m
       JOIN users s ON s.id = m.sender_id
       JOIN roles r ON r.id = s.role_id
       LEFT JOIN check_posts cp ON cp.id = m.check_post_id
       ORDER BY m.id DESC LIMIT 50`
    )
    .all()
    .reverse();

  const recentIncidents = db
    .prepare(
      `SELECT i.id, i.incident_code, i.title, i.severity, i.status, i.category, i.vehicle_reg, i.created_at,
              cp.name AS check_post_name
       FROM incidents i
       JOIN check_posts cp ON cp.id = i.check_post_id
       ORDER BY i.id DESC LIMIT 12`
    )
    .all();

  res.json({
    server_time: new Date().toISOString(),
    check_posts: checkPosts,
    updates,
    messages,
    recent_incidents: recentIncidents,
  });
});

const updateSchema = z.object({
  check_post_id: z.number().int().positive(),
  update_type: z.enum(['SHIFT_HANDOVER', 'TRAFFIC_ALERT', 'STAFFING_UPDATE', 'INCIDENT_UPDATE', 'ROUTINE_STATUS', 'EQUIPMENT_NOTE']).default('ROUTINE_STATUS'),
  priority: z.enum(['NORMAL', 'HIGH', 'URGENT']).default('NORMAL'),
  message: z.string().trim().min(3).max(600),
  status_snapshot: z.enum(['ACTIVE', 'BUSY', 'LOW_STAFF', 'TEMPORARILY_CLOSED', 'OFFLINE']).optional().nullable(),
});

router.post('/updates', requirePermissions('monitoring:write'), validateBody(updateSchema), (req, res) => {
  const d = req.validated;
  if (!canAccessCheckPost(req.user, d.check_post_id)) {
    return res.status(403).json({ error: 'Not authorized to post updates for this check post.' });
  }
  const db = getDb();
  const cp = db.prepare('SELECT id, name, code, operational_status FROM check_posts WHERE id = ?').get(d.check_post_id);
  if (!cp) return res.status(404).json({ error: 'Check post not found.' });

  if (d.status_snapshot) {
    db.prepare("UPDATE check_posts SET operational_status = ?, updated_at = datetime('now') WHERE id = ?").run(
      d.status_snapshot,
      d.check_post_id
    );
  }

  const info = db
    .prepare(
      `INSERT INTO operational_updates (check_post_id, submitted_by, update_type, status_snapshot, message, priority, is_simulated)
       VALUES (?, ?, ?, ?, ?, ?, 0)`
    )
    .run(d.check_post_id, req.user.id, d.update_type, d.status_snapshot || cp.operational_status, d.message, d.priority);

  const row = {
    id: Number(info.lastInsertRowid),
    check_post_id: cp.id,
    check_post_name: cp.name,
    check_post_code: cp.code,
    submitted_by_name: req.user.full_name,
    rank_title: req.user.rank_title,
    update_type: d.update_type,
    status_snapshot: d.status_snapshot || cp.operational_status,
    message: d.message,
    priority: d.priority,
    is_simulated: 0,
    created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
  };
  emitEvent('monitoring:update', row);
  res.status(201).json({ update: row, message: 'Operational update broadcast to command center.' });
});

const msgSchema = z.object({
  check_post_id: z.number().int().positive().optional().nullable(),
  body: z.string().trim().min(1).max(800),
});

const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy_meters: z.number().min(0).max(100000).optional().nullable(),
  check_post_id: z.number().int().positive().optional().nullable(),
});

function distanceMeters(lat1, lon1, lat2, lon2) {
  const earthRadius = 6371000;
  const toRadians = (value) => value * Math.PI / 180;
  const deltaLat = toRadians(lat2 - lat1);
  const deltaLon = toRadians(lon2 - lon1);
  const a = Math.sin(deltaLat / 2) ** 2
    + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(deltaLon / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

router.post('/location', requirePermissions('monitoring:write'), validateBody(locationSchema), (req, res) => {
  const d = req.validated;
  const db = getDb();

  let checkPostId = d.check_post_id ? Number(d.check_post_id) : null;
  if (checkPostId && !canAccessCheckPost(req.user, checkPostId)) {
    return res.status(403).json({ error: 'Not authorized to report location for this check post.' });
  }

  if (!checkPostId && req.user.assignedCheckPostIds.length > 0) {
    checkPostId = req.user.assignedCheckPostIds[0];
  }

  const checkPost = checkPostId
    ? db.prepare('SELECT id, code, name, latitude, longitude FROM check_posts WHERE id = ?').get(checkPostId)
    : null;

  let arrivalStatus = 'AWAY';
  let distanceMetersToPost = null;
  if (checkPost) {
    distanceMetersToPost = Math.round(distanceMeters(d.latitude, d.longitude, checkPost.latitude, checkPost.longitude));
    arrivalStatus = distanceMetersToPost <= 500 ? 'ARRIVED' : 'AWAY';
  }

  db.prepare(`
    INSERT INTO officer_locations (officer_id, check_post_id, latitude, longitude, accuracy_meters, arrival_status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(officer_id) DO UPDATE SET
      check_post_id = excluded.check_post_id,
      latitude = excluded.latitude,
      longitude = excluded.longitude,
      accuracy_meters = excluded.accuracy_meters,
      arrival_status = excluded.arrival_status,
      updated_at = datetime('now')
  `).run(req.user.id, checkPost?.id || null, d.latitude, d.longitude, d.accuracy_meters || null, arrivalStatus);

  const location = {
    officer_id: req.user.id,
    officer_name: req.user.full_name,
    rank_title: req.user.rank_title,
    check_post_id: checkPost?.id || null,
    check_post_name: checkPost?.name || null,
    check_post_code: checkPost?.code || null,
    latitude: d.latitude,
    longitude: d.longitude,
    accuracy_meters: d.accuracy_meters || null,
    arrival_status: arrivalStatus,
    distance_meters: distanceMetersToPost,
    updated_at: new Date().toISOString(),
  };

  emitEvent('officer:location', location);
  res.json({ location, message: arrivalStatus === 'ARRIVED' ? 'Arrival detected at assigned check post.' : 'Live location updated.' });
});

router.get('/locations', requirePermissions('monitoring:read'), (req, res) => {
  const db = getDb();
  let where = '';
  const params = [];

  if (req.user.role_code === 'CHECKPOST_OFFICER') {
    const ids = req.user.assignedCheckPostIds;
    if (ids.length === 0) {
      return res.json({ locations: [] });
    }
    where = `WHERE ol.check_post_id IN (${ids.map(() => '?').join(',')}) OR ol.officer_id = ?`;
    params.push(...ids, req.user.id);
  }

  const locations = db.prepare(`
    SELECT ol.*, u.full_name AS officer_name, u.rank_title,
           cp.name AS check_post_name, cp.code AS check_post_code
    FROM officer_locations ol
    JOIN users u ON u.id = ol.officer_id
    LEFT JOIN check_posts cp ON cp.id = ol.check_post_id
    ${where}
    ORDER BY ol.updated_at DESC
  `).all(...params);

  res.json({ locations });
});

router.post('/messages', requirePermissions('monitoring:write'), validateBody(msgSchema), (req, res) => {
  const { check_post_id, body } = req.validated;
  const db = getDb();
  const info = db
    .prepare("INSERT INTO messages (sender_id, check_post_id, channel, body) VALUES (?, ?, 'COMMAND', ?)")
    .run(req.user.id, check_post_id || null, body);

  const cp = check_post_id ? db.prepare('SELECT name FROM check_posts WHERE id = ?').get(check_post_id) : null;
  const msg = {
    id: Number(info.lastInsertRowid),
    sender_id: req.user.id,
    sender_name: req.user.full_name,
    sender_role: req.user.role_code,
    check_post_id: check_post_id || null,
    check_post_name: cp?.name || 'All Posts',
    channel: 'COMMAND',
    body,
    created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
  };
  emitEvent('monitoring:message', msg);
  res.status(201).json({ message_item: msg });
});

// Explicit hackathon simulation event (clearly marked is_demo = 1 / is_simulated = 1)
router.post('/simulate-pulse', requirePermissions('monitoring:read'), (req, res) => {
  if (req.user.role_code === 'CHECKPOST_OFFICER') {
    return res.status(403).json({ error: 'Only Senior Officers or Admins can trigger simulated demo traffic.' });
  }
  const db = getDb();
  const cps = db.prepare("SELECT id, name, code FROM check_posts WHERE operational_status IN ('ACTIVE','BUSY')").all();
  if (cps.length === 0) return res.status(400).json({ error: 'No active check posts found.' });
  const cp = cps[Math.floor(Math.random() * cps.length)];
  const sampleTypes = ['Car', 'SUV', 'Two-Wheeler', 'LCV', 'Truck'];
  const vType = sampleTypes[Math.floor(Math.random() * sampleTypes.length)];
  const num = Math.floor(1000 + Math.random() * 8999);
  const reg = `KA-14-SIM-${num}`;
  const ref = generateRefNo('SIM');

  const vRes = db
    .prepare('INSERT INTO vehicles (registration_number, vehicle_type, make, color, registered_state, is_demo) VALUES (?, ?, ?, ?, ?, 1)')
    .run(reg, vType, 'Simulated Test Vehicle', 'White', 'KA');
  const now = new Date();
  const dStr = now.toISOString().slice(0, 10);
  const tStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const iRes = db
    .prepare(
      `INSERT INTO vehicle_inspections
       (reference_no, vehicle_id, check_post_id, inspecting_officer_id, inspection_date, inspection_time, purpose_of_travel, destination, passenger_count, observations, observation_category, status, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, 'Simulated Demo Transit', 'Shivamogga', ?, 'SIMULATED test entry generated from Live Monitoring panel.', 'ROUTINE_CLEAR', 'DRAFT', 1)`
    )
    .run(ref, vRes.lastInsertRowid, cp.id, req.user.id, dStr, tStr, 1 + Math.floor(Math.random() * 3));

  db.prepare(
    `INSERT INTO operational_updates (check_post_id, submitted_by, update_type, status_snapshot, message, priority, is_simulated)
     VALUES (?, ?, 'SIMULATED_CHECK', 'ACTIVE', ?, 'NORMAL', 1)`
  ).run(cp.id, req.user.id, `[SIMULATED DEMO] ${vType} ${reg} cleared routine inspection (${ref}).`);

  logAuditReq(req, 'SIMULATED_DEMO_INSPECTION', 'INSPECTION', iRes.lastInsertRowid, { check_post: cp.code, reg });
  try {
    const { recordInspectionHistory } = require('../services/centralSync');
    recordInspectionHistory(db, {
      inspectionId: Number(iRes.lastInsertRowid),
      eventType: 'CREATED',
      toStatus: 'DRAFT',
      remarks: 'Simulated demo inspection created from Live Monitoring panel (DRAFT; awaits verification workflow).',
      actor: req.user,
    });
  } catch (err) {
    console.error('[MONITORING] Failed to record simulated inspection history:', err.message);
  }
  emitEvent('inspection:created', {
    id: Number(iRes.lastInsertRowid),
    reference_no: ref,
    registration_number: reg,
    check_post_id: cp.id,
    check_post_name: cp.name,
    status: 'DRAFT',
    is_simulated: true,
    timestamp: now.toISOString(),
  });
  emitEvent('monitoring:update', {
    check_post_id: cp.id,
    check_post_name: cp.name,
    check_post_code: cp.code,
    submitted_by_name: req.user.full_name,
    update_type: 'SIMULATED_CHECK',
    status_snapshot: 'ACTIVE',
    message: `[SIMULATED DEMO] ${vType} ${reg} cleared routine inspection (${ref}).`,
    priority: 'NORMAL',
    is_simulated: 1,
    created_at: now.toISOString().slice(0, 19).replace('T', ' '),
  });

  res.status(201).json({
    reference_no: ref,
    check_post_name: cp.name,
    vehicle: reg,
    is_simulated: true,
    message: `Simulated demo inspection ${ref} logged at ${cp.name}.`,
  });
});

module.exports = router;
