const { getDb } = require('../db');

function logAudit({
  actorId = null,
  actorUsername = null,
  actorRole = null,
  action,
  entityType = null,
  entityId = null,
  details = null,
  ipAddress = null,
}) {
  try {
    const db = getDb();
    db.prepare(
      `INSERT INTO audit_logs
       (actor_id, actor_username, actor_role, action, entity_type, entity_id, details_json, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      actorId,
      actorUsername,
      actorRole,
      action,
      entityType,
      entityId !== null && entityId !== undefined ? String(entityId) : null,
      details ? JSON.stringify(details) : null,
      ipAddress
    );
  } catch (err) {
    console.error('[AUDIT ERROR]', err.message);
  }
}

function logAuditReq(req, action, entityType, entityId, details = null) {
  return logAudit({
    actorId: req.user?.id || null,
    actorUsername: req.user?.username || 'anonymous',
    actorRole: req.user?.role_code || 'UNKNOWN',
    action,
    entityType,
    entityId,
    details,
    ipAddress: req.ip || req.socket?.remoteAddress || null,
  });
}

module.exports = { logAudit, logAuditReq };
