const { getDb } = require('../db');
const { verifyJwtToken } = require('../security');

function getRolePermissions(roleCode) {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT p.code
       FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE r.code = ?`
    )
    .all(roleCode);
  return rows.map((r) => r.code);
}

function getAssignedCheckPostIds(userId) {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT check_post_id
       FROM officer_assignments
       WHERE user_id = ? AND is_active = 1`
    )
    .all(userId);
  return rows.map((r) => r.check_post_id);
}

function extractToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.query && typeof req.query.token === 'string' && req.query.token.trim()) {
    // Allowed strictly for authenticated file download links opened via browser tab if needed
    return req.query.token.trim();
  }
  return null;
}

function authenticate(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }
    const decoded = verifyJwtToken(token);
    const db = getDb();

    const session = db
      .prepare(
        `SELECT id, revoked_at, expires_at
         FROM user_sessions
         WHERE token_jti = ? AND user_id = ?`
      )
      .get(decoded.jti, decoded.sub);

    if (!session || session.revoked_at || new Date(session.expires_at) < new Date()) {
      return res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    }

    const user = db
      .prepare(
        `SELECT u.id, u.username, u.email, u.full_name, u.badge_number, u.rank_title,
                u.phone_masked, u.is_active, u.police_station_id, u.is_demo,
                r.code AS role_code, r.name AS role_name,
                ps.name AS police_station_name
         FROM users u
         JOIN roles r ON r.id = u.role_id
         LEFT JOIN police_stations ps ON ps.id = u.police_station_id
         WHERE u.id = ?`
      )
      .get(decoded.sub);

    if (!user || !user.is_active) {
      return res.status(403).json({ error: 'Account is deactivated or unavailable.' });
    }

    const permissions = getRolePermissions(user.role_code);
    const assignedCheckPostIds = getAssignedCheckPostIds(user.id);

    req.user = {
      ...user,
      jti: decoded.jti,
      permissions,
      assignedCheckPostIds,
    };
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!allowedRoles.includes(req.user.role_code)) {
      return res.status(403).json({
        error: `Access denied. Required role: ${allowedRoles.join(' or ')}.`,
      });
    }
    return next();
  };
}

function requirePermissions(...requiredPerms) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (req.user.role_code === 'ADMIN') {
      return next();
    }
    const missing = requiredPerms.filter((p) => !req.user.permissions.includes(p));
    if (missing.length > 0) {
      return res.status(403).json({
        error: `Insufficient permissions. Missing: ${missing.join(', ')}.`,
      });
    }
    return next();
  };
}

function canAccessCheckPost(user, checkPostId) {
  if (!user) return false;
  if (user.role_code === 'ADMIN' || user.role_code === 'SENIOR_OFFICER') return true;
  return user.assignedCheckPostIds.includes(Number(checkPostId));
}

function canViewFullPii(user) {
  return user && (user.role_code === 'ADMIN' || user.role_code === 'SENIOR_OFFICER');
}

module.exports = {
  authenticate,
  requireRoles,
  requirePermissions,
  getRolePermissions,
  getAssignedCheckPostIds,
  canAccessCheckPost,
  canViewFullPii,
};
