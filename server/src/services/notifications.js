const { getDb } = require('../db');
const { emitEvent } = require('./realtime');

function createNotification({
  userId = null,
  targetRole = null,
  title,
  message,
  severity = 'INFO',
  category = 'SYSTEM',
  entityType = null,
  entityId = null,
}) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO notifications
       (user_id, target_role, title, message, severity, category, entity_type, entity_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(userId, targetRole, title, message, severity, category, entityType, entityId);

  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(res.lastInsertRowid);

  if (userId) {
    emitEvent('notification:new', row, [`user:${userId}`]);
  } else if (targetRole) {
    emitEvent('notification:new', row, [`role:${targetRole}`]);
  } else {
    emitEvent('notification:new', row);
  }

  return row;
}

function notifyCommandCenter(payload) {
  createNotification({ ...payload, targetRole: 'SENIOR_OFFICER' });
  createNotification({ ...payload, targetRole: 'ADMIN' });
}

function notifyUsersByRoles(roleCodes, payload, { excludeUserId = null } = {}) {
  const db = getDb();
  const placeholders = roleCodes.map(() => '?').join(', ');
  const users = db
    .prepare(
      `SELECT u.id FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.is_active = 1 AND r.code IN (${placeholders})`
    )
    .all(...roleCodes);
  const created = [];
  for (const u of users) {
    if (excludeUserId && u.id === Number(excludeUserId)) continue;
    created.push(createNotification({ ...payload, userId: u.id }));
  }
  return created;
}

module.exports = { createNotification, notifyCommandCenter, notifyUsersByRoles };
