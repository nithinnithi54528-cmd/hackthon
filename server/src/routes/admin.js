const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { z } = require('zod');
const config = require('../config');
const { getDb } = require('../db');
const { hashPassword, encryptField, maskValue, sha256File } = require('../security');
const { authenticate, requireRoles, requirePermissions } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');

const router = express.Router();

router.use(authenticate);

// List users (Admin full list, Senior Officer needs lightweight directory for incident assignment)
router.get('/officers-directory', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.badge_number, u.rank_title, u.is_active,
              r.code AS role_code, r.name AS role_name, ps.name AS police_station_name
       FROM users u
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN police_stations ps ON ps.id = u.police_station_id
       WHERE u.is_active = 1
       ORDER BY r.id, u.full_name`
    )
    .all();
  res.json({ officers: rows });
});

// Full user management (ADMIN only)
router.get('/password-reset-requests', requireRoles('ADMIN'), (_req, res) => {
  const db = getDb();
  const requests = db.prepare(`
    SELECT pr.*, u.full_name AS matched_user_name,
           ru.full_name AS reviewed_by_name
    FROM password_reset_requests pr
    LEFT JOIN users u ON u.id = pr.user_id
    LEFT JOIN users ru ON ru.id = pr.reviewed_by
    ORDER BY pr.id DESC
  `).all();
  res.json({ requests });
});

const resolveResetSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED', 'COMPLETED']),
  temporary_password: z.string().min(8).max(128).optional().nullable(),
  review_notes: z.string().trim().max(500).optional().nullable(),
});

router.patch('/password-reset-requests/:id', requireRoles('ADMIN'), validateBody(resolveResetSchema), (req, res) => {
  const db = getDb();
  const id = safeInt(req.params.id);
  const request = db.prepare('SELECT * FROM password_reset_requests WHERE id = ?').get(id);
  if (!request) return res.status(404).json({ error: 'Password reset request not found.' });
  if (!request.user_id) return res.status(400).json({ error: 'No matching user account is linked to this request.' });

  const d = req.validated;
  if (d.status === 'COMPLETED' && d.temporary_password) {
    db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?")
      .run(hashPassword(d.temporary_password), request.user_id);
    db.prepare("UPDATE user_sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL")
      .run(request.user_id);
  }

  db.prepare(`
    UPDATE password_reset_requests
    SET status = ?, reviewed_by = ?, review_notes = ?, resolved_at = datetime('now')
    WHERE id = ?
  `).run(d.status, req.user.id, d.review_notes || null, id);

  logAuditReq(req, 'PASSWORD_RESET_REQUEST_RESOLVED', 'PASSWORD_RESET', id, {
    status: d.status,
    username: request.username,
    temporary_password_assigned: d.status === 'COMPLETED' && Boolean(d.temporary_password),
  });

  res.json({ message: `Password reset request marked ${d.status}.` });
});

router.get('/users', requireRoles('ADMIN'), (_req, res) => {
  const db = getDb();
  const users = db
    .prepare(
      `SELECT u.id, u.username, u.email, u.full_name, u.badge_number, u.rank_title,
              u.phone_masked, u.is_active, u.last_login_at, u.is_demo, u.created_at,
              u.role_id, r.code AS role_code, r.name AS role_name,
              u.police_station_id, ps.name AS police_station_name
       FROM users u
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN police_stations ps ON ps.id = u.police_station_id
       ORDER BY u.id DESC`
    )
    .all();
  res.json({ users });
});

const createUserSchema = z.object({
  username: z.string().trim().min(3).max(60),
  email: z.string().trim().email(),
  full_name: z.string().trim().min(2).max(120),
  badge_number: z.string().trim().max(40).optional().nullable(),
  rank_title: z.string().trim().max(80).optional().nullable(),
  phone: z.string().trim().max(25).optional().nullable(),
  password: z.string().min(8).max(128),
  role_code: z.enum(['ADMIN', 'SENIOR_OFFICER', 'CHECKPOST_OFFICER']),
  police_station_id: z.number().int().positive().optional().nullable(),
});

router.post('/users', requireRoles('ADMIN'), validateBody(createUserSchema), (req, res) => {
  const db = getDb();
  const d = req.validated;
  const role = db.prepare('SELECT id FROM roles WHERE code = ?').get(d.role_code);
  if (!role) return res.status(400).json({ error: 'Invalid role.' });

  try {
    const result = db
      .prepare(
        `INSERT INTO users
         (username, email, full_name, badge_number, rank_title, phone_encrypted, phone_masked, password_hash, role_id, police_station_id, is_active, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`
      )
      .run(
        d.username,
        d.email,
        d.full_name,
        d.badge_number || null,
        d.rank_title || null,
        d.phone ? encryptField(d.phone) : null,
        d.phone ? maskValue(d.phone, 4) : null,
        hashPassword(d.password),
        role.id,
        d.police_station_id || null
      );
    logAuditReq(req, 'USER_CREATED', 'USER', result.lastInsertRowid, { username: d.username, role: d.role_code });
    return res.status(201).json({ id: Number(result.lastInsertRowid), message: 'User account created.' });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'Username, email, or badge number already exists.' });
    }
    throw err;
  }
});

const updateUserSchema = z.object({
  full_name: z.string().trim().min(2).max(120).optional(),
  rank_title: z.string().trim().max(80).optional().nullable(),
  role_code: z.enum(['ADMIN', 'SENIOR_OFFICER', 'CHECKPOST_OFFICER']).optional(),
  police_station_id: z.number().int().positive().optional().nullable(),
  is_active: z.boolean().optional(),
  password: z.string().min(8).max(128).optional(),
});

router.patch('/users/:id', requireRoles('ADMIN'), validateBody(updateUserSchema), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!target) return res.status(404).json({ error: 'User not found.' });

  const d = req.validated;
  let roleId = target.role_id;
  if (d.role_code) {
    const r = db.prepare('SELECT id FROM roles WHERE code = ?').get(d.role_code);
    if (r) roleId = r.id;
  }
  const newActive = d.is_active === undefined ? target.is_active : d.is_active ? 1 : 0;
  if (target.id === req.user.id && newActive === 0) {
    return res.status(400).json({ error: 'You cannot deactivate your own account.' });
  }

  db.prepare(
    `UPDATE users
     SET full_name = ?, rank_title = ?, role_id = ?, police_station_id = ?,
         is_active = ?, password_hash = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    d.full_name ?? target.full_name,
    d.rank_title === undefined ? target.rank_title : d.rank_title,
    roleId,
    d.police_station_id === undefined ? target.police_station_id : d.police_station_id,
    newActive,
    d.password ? hashPassword(d.password) : target.password_hash,
    id
  );

  if (newActive === 0) {
    db.prepare("UPDATE user_sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL").run(id);
  }

  logAuditReq(req, 'USER_UPDATED', 'USER', id, { changes: Object.keys(d) });
  return res.json({ message: 'User updated.' });
});

// Roles & Permissions matrix
router.get('/roles', requireRoles('ADMIN'), (_req, res) => {
  const db = getDb();
  const roles = db.prepare('SELECT * FROM roles ORDER BY id').all();
  const permissions = db.prepare('SELECT * FROM permissions ORDER BY module, code').all();
  const mappings = db.prepare('SELECT role_id, permission_id FROM role_permissions').all();
  res.json({ roles, permissions, mappings });
});

router.put('/roles/:roleId/permissions', requireRoles('ADMIN'), (req, res) => {
  const roleId = safeInt(req.params.roleId);
  const { permissionIds } = req.body || {};
  if (!roleId || !Array.isArray(permissionIds)) {
    return res.status(400).json({ error: 'Invalid role or permissionIds array.' });
  }
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(roleId);
    const ins = db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)');
    for (const pid of permissionIds) {
      if (Number.isInteger(pid)) ins.run(roleId, pid);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  logAuditReq(req, 'ROLE_PERMISSIONS_UPDATED', 'ROLE', roleId, { count: permissionIds.length });
  res.json({ message: 'Role permissions updated.' });
});

// System configs
router.get('/configs', requireRoles('ADMIN', 'SENIOR_OFFICER'), (_req, res) => {
  const db = getDb();
  const configs = db.prepare('SELECT * FROM system_configs ORDER BY key').all();
  res.json({ configs });
});

router.put('/configs/:key', requireRoles('ADMIN'), (req, res) => {
  const { key } = req.params;
  const { value, description } = req.body || {};
  if (value === undefined) return res.status(400).json({ error: 'value is required.' });
  const db = getDb();
  db.prepare(
    `INSERT INTO system_configs (key, value, description, updated_by, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, description = COALESCE(excluded.description, system_configs.description), updated_by = excluded.updated_by, updated_at = datetime('now')`
  ).run(key, String(value), description || null, req.user.id);
  logAuditReq(req, 'CONFIG_UPDATED', 'CONFIG', key, { value: String(value) });
  res.json({ message: 'Configuration saved.' });
});

// Audit logs (ADMIN only)
router.get('/audit-logs', requirePermissions('audit:read'), (req, res) => {
  const db = getDb();
  const limit = Math.min(safeInt(req.query.limit, 100), 500);
  const action = (req.query.action || '').trim();
  const q = (req.query.q || '').trim();

  const where = [];
  const params = [];
  if (action) {
    where.push('action LIKE ?');
    params.push(`%${action}%`);
  }
  if (q) {
    where.push('(actor_username LIKE ? OR entity_type LIKE ? OR entity_id LIKE ? OR details_json LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const sql = `SELECT * FROM audit_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
  params.push(limit);
  const logs = db.prepare(sql).all(...params);
  res.json({ logs });
});

// Backup & Recovery (ADMIN only)
router.get('/backups', requireRoles('ADMIN'), (_req, res) => {
  const db = getDb();
  const backups = db
    .prepare(
      `SELECT b.*, u.full_name AS created_by_name
       FROM backup_logs b
       LEFT JOIN users u ON u.id = b.created_by
       ORDER BY b.id DESC`
    )
    .all();
  res.json({ backups });
});

router.post('/backups', requireRoles('ADMIN'), (req, res) => {
  const db = getDb();
  const notes = (req.body?.notes || 'Manual administrator backup snapshot').slice(0, 300);
  if (!fs.existsSync(config.backupDir)) {
    fs.mkdirSync(config.backupDir, { recursive: true });
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `ecpms-backup-${ts}.db`;
  const targetPath = path.join(config.backupDir, filename);

  // Use SQLite VACUUM INTO for a consistent hot backup snapshot
  const escaped = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}';`);

  const stat = fs.statSync(targetPath);
  const hash = sha256File(targetPath);

  const info = db
    .prepare('INSERT INTO backup_logs (filename, size_bytes, sha256_hash, created_by, notes) VALUES (?, ?, ?, ?, ?)')
    .run(filename, stat.size, hash, req.user.id, notes);

  logAuditReq(req, 'BACKUP_CREATED', 'BACKUP', info.lastInsertRowid, { filename, size_bytes: stat.size, sha256: hash });
  res.status(201).json({
    id: Number(info.lastInsertRowid),
    filename,
    size_bytes: stat.size,
    sha256_hash: hash,
    message: 'Database backup snapshot created and verified with SHA-256.',
  });
});

router.post('/backups/:id/verify', requireRoles('ADMIN'), (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  const row = db.prepare('SELECT * FROM backup_logs WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Backup record not found.' });
  const filePath = path.join(config.backupDir, path.basename(row.filename));
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ verified: false, error: 'Backup file missing from storage.' });
  }
  const currentHash = sha256File(filePath);
  const verified = currentHash === row.sha256_hash;
  logAuditReq(req, 'BACKUP_VERIFIED', 'BACKUP', id, { verified });
  res.json({ verified, expected_hash: row.sha256_hash, actual_hash: currentHash });
});

module.exports = router;
