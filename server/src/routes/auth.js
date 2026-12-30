const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db');
const { verifyPassword, hashPassword, signSessionToken } = require('../security');
const { authenticate, getRolePermissions, getAssignedCheckPostIds } = require('../middleware/auth');
const { validateBody } = require('../middleware/validate');
const { logAudit, logAuditReq } = require('../services/audit');

const router = express.Router();

const resetRequestSchema = z.object({
  username: z.string().trim().min(2).max(100),
  email: z.string().trim().email().optional().nullable(),
  badge_number: z.string().trim().max(40).optional().nullable(),
  reason: z.string().trim().min(5).max(300),
});

router.post('/forgot-password', validateBody(resetRequestSchema), (req, res) => {
  const db = getDb();
  const d = req.validated;
  const user = db.prepare('SELECT id, username FROM users WHERE username = ?').get(d.username);
  const info = db.prepare(`
    INSERT INTO password_reset_requests (username, email, badge_number, reason, status, user_id)
    VALUES (?, ?, ?, ?, 'PENDING', ?)
  `).run(d.username, d.email || null, d.badge_number || null, d.reason, user?.id || null);

  logAudit({
    actorId: user?.id || null,
    actorUsername: d.username,
    actorRole: null,
    action: 'PASSWORD_RESET_REQUESTED',
    entityType: 'PASSWORD_RESET',
    entityId: String(info.lastInsertRowid),
    ipAddress: req.ip,
  });

  res.status(202).json({
    message: 'If the account exists, an administrator will review this request. Do not share passwords in this form.',
  });
});

const loginSchema = z.object({
  username: z.string().trim().min(2).max(100),
  password: z.string().min(4).max(128),
});

router.post('/login', validateBody(loginSchema), (req, res) => {
  const { username, password } = req.validated;
  const db = getDb();

  const user = db
    .prepare(
      `SELECT u.*, r.code AS role_code, r.name AS role_name, ps.name AS police_station_name
       FROM users u
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN police_stations ps ON ps.id = u.police_station_id
       WHERE lower(u.username) = lower(?) OR lower(u.email) = lower(?)`
    )
    .get(username, username);

  if (!user) {
    logAudit({ actorUsername: username, action: 'LOGIN_FAILED', entityType: 'AUTH', details: { reason: 'unknown_user' }, ipAddress: req.ip });
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  if (!user.is_active) {
    return res.status(403).json({ error: 'Account has been deactivated. Contact Administrator.' });
  }

  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    return res.status(423).json({ error: 'Account temporarily locked due to repeated failed attempts. Try again later.' });
  }

  const ok = verifyPassword(password, user.password_hash);
  if (!ok) {
    const attempts = (user.failed_attempts || 0) + 1;
    const lockedUntil = attempts >= 5 ? new Date(Date.now() + 10 * 60 * 1000).toISOString() : null;
    db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run(attempts, lockedUntil, user.id);
    logAudit({ actorId: user.id, actorUsername: user.username, actorRole: user.role_code, action: 'LOGIN_FAILED', entityType: 'AUTH', entityId: user.id, details: { attempts }, ipAddress: req.ip });
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  db.prepare("UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = datetime('now') WHERE id = ?").run(user.id);

  const { token, jti, expiresAt } = signSessionToken({
    userId: user.id,
    username: user.username,
    role: user.role_code,
  });

  db.prepare(
    `INSERT INTO user_sessions (user_id, token_jti, ip_address, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(user.id, jti, req.ip || null, req.headers['user-agent'] || null, expiresAt);

  const permissions = getRolePermissions(user.role_code);
  const assignedCheckPostIds = getAssignedCheckPostIds(user.id);
  const assignedCheckPosts = assignedCheckPostIds.length
    ? db
        .prepare(
          `SELECT id, code, name, operational_status, taluk
           FROM check_posts WHERE id IN (${assignedCheckPostIds.map(() => '?').join(',')})`
        )
        .all(...assignedCheckPostIds)
    : [];

  logAudit({
    actorId: user.id,
    actorUsername: user.username,
    actorRole: user.role_code,
    action: 'LOGIN_SUCCESS',
    entityType: 'AUTH',
    entityId: user.id,
    ipAddress: req.ip,
  });

  return res.json({
    token,
    expiresAt,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      full_name: user.full_name,
      badge_number: user.badge_number,
      rank_title: user.rank_title,
      role_code: user.role_code,
      role_name: user.role_name,
      police_station_id: user.police_station_id,
      police_station_name: user.police_station_name,
      is_demo: Boolean(user.is_demo),
      permissions,
      assignedCheckPostIds,
      assignedCheckPosts,
    },
  });
});

router.post('/logout', authenticate, (req, res) => {
  const db = getDb();
  db.prepare("UPDATE user_sessions SET revoked_at = datetime('now') WHERE token_jti = ?").run(req.user.jti);
  logAuditReq(req, 'LOGOUT', 'AUTH', req.user.id);
  return res.json({ message: 'Logged out successfully.' });
});

router.get('/me', authenticate, (req, res) => {
  const db = getDb();
  const assignedCheckPosts = req.user.assignedCheckPostIds.length
    ? db
        .prepare(
          `SELECT id, code, name, operational_status, taluk
           FROM check_posts WHERE id IN (${req.user.assignedCheckPostIds.map(() => '?').join(',')})`
        )
        .all(...req.user.assignedCheckPostIds)
    : [];
  return res.json({
    user: {
      id: req.user.id,
      username: req.user.username,
      email: req.user.email,
      full_name: req.user.full_name,
      badge_number: req.user.badge_number,
      rank_title: req.user.rank_title,
      role_code: req.user.role_code,
      role_name: req.user.role_name,
      police_station_id: req.user.police_station_id,
      police_station_name: req.user.police_station_name,
      is_demo: Boolean(req.user.is_demo),
      permissions: req.user.permissions,
      assignedCheckPostIds: req.user.assignedCheckPostIds,
      assignedCheckPosts,
    },
  });
});

const changePwdSchema = z.object({
  currentPassword: z.string().min(4),
  newPassword: z.string().min(8).max(128),
});

router.post('/change-password', authenticate, validateBody(changePwdSchema), (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!row || !verifyPassword(req.validated.currentPassword, row.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect.' });
  }
  db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
    hashPassword(req.validated.newPassword),
    req.user.id
  );
  logAuditReq(req, 'PASSWORD_CHANGED', 'USER', req.user.id);
  return res.json({ message: 'Password updated successfully.' });
});

module.exports = router;
