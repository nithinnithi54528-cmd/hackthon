const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db');
const { authenticate, requirePermissions } = require('../middleware/auth');
const { validateBody, safeInt } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');
const { getActiveSocketCount } = require('../services/realtime');
const { retryFailedSyncLogs } = require('../services/centralSync');

const router = express.Router();
router.use(authenticate);

router.get('/summary', requirePermissions('inspections:read'), (_req, res) => {
  const db = getDb();
  const logCounts = db.prepare(`
    SELECT
      COUNT(*) AS total_targets,
      SUM(CASE WHEN status = 'SYNCED' THEN 1 ELSE 0 END) AS synced_targets,
      SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_targets,
      SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed_targets,
      MAX(synced_at) AS last_successful_sync
    FROM synchronization_logs
  `).get();
  const inspections = db.prepare(`
    SELECT
      COUNT(*) AS total_inspections,
      SUM(CASE WHEN status = 'VERIFIED' THEN 1 ELSE 0 END) AS verified_inspections,
      SUM(CASE WHEN status = 'VERIFIED' AND sync_status = 'SYNCED' THEN 1 ELSE 0 END) AS synchronized_records,
      SUM(CASE WHEN status = 'VERIFIED' AND sync_status = 'FAILED' THEN 1 ELSE 0 END) AS failed_records,
      SUM(CASE WHEN status = 'VERIFIED' AND sync_status IN ('PENDING', 'PARTIAL') THEN 1 ELSE 0 END) AS retrying_records
    FROM vehicle_inspections
  `).get();
  res.json({
    logs: {
      total_targets: logCounts.total_targets || 0,
      synced_targets: logCounts.synced_targets || 0,
      pending_targets: logCounts.pending_targets || 0,
      failed_targets: logCounts.failed_targets || 0,
      last_successful_sync: logCounts.last_successful_sync || null,
    },
    inspections: {
      total_inspections: inspections.total_inspections || 0,
      verified_inspections: inspections.verified_inspections || 0,
      synchronized_records: inspections.synchronized_records || 0,
      failed_records: inspections.failed_records || 0,
      retrying_records: inspections.retrying_records || 0,
    },
    connected_socket_clients: getActiveSocketCount(),
    worker_interval_seconds: 5,
    timestamp: new Date().toISOString(),
  });
});

router.get('/logs', requirePermissions('inspections:read'), (req, res) => {
  const db = getDb();
  const { entity_type, status, check_post_id, inspection_id, q, limit } = req.query;
  const where = [];
  const params = [];
  if (entity_type) {
    where.push('entity_type = ?');
    params.push(entity_type);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (inspection_id) {
    where.push("entity_type = 'INSPECTION' AND entity_id = ?");
    params.push(safeInt(inspection_id));
  }
  if (check_post_id) {
    where.push('(origin_check_post_id = ? OR target_check_post_id = ?)');
    params.push(safeInt(check_post_id), safeInt(check_post_id));
  }
  if (q) {
    where.push('(reference_no LIKE ? OR target_check_post_name LIKE ? OR origin_check_post_name LIKE ? OR last_error LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const logs = db.prepare(`
    SELECT * FROM synchronization_logs
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE status WHEN 'FAILED' THEN 0 WHEN 'PENDING' THEN 1 ELSE 2 END, id DESC
    LIMIT ${lim}
  `).all(...params);

  const counts = db.prepare(`
    SELECT status, COUNT(*) AS count FROM synchronization_logs GROUP BY status
  `).all();
  const statusCounts = { PENDING: 0, SYNCED: 0, FAILED: 0 };
  for (const row of counts) statusCounts[row.status] = row.count;
  res.json({
    logs,
    summary: {
      total: statusCounts.PENDING + statusCounts.SYNCED + statusCounts.FAILED,
      ...statusCounts,
    },
    connected_socket_clients: getActiveSocketCount(),
  });
});

const retrySchema = z.object({
  entity_type: z.enum(['INSPECTION', 'VIOLATION']).optional().nullable(),
  entity_id: z.number().int().positive().optional().nullable(),
  inspection_id: z.number().int().positive().optional().nullable(),
});

router.post('/retry', requirePermissions('sync:manage'), validateBody(retrySchema), (req, res) => {
  const db = getDb();
  const entityType = req.validated.entity_type || (req.validated.inspection_id ? 'INSPECTION' : null);
  const entityId = req.validated.entity_id || req.validated.inspection_id || null;

  const filters = ["status IN ('PENDING', 'FAILED')"];
  const params = [];
  if (entityType) {
    filters.push('entity_type = ?');
    params.push(entityType);
  }
  if (entityId) {
    filters.push('entity_id = ?');
    params.push(entityId);
  }
  const reset = db.prepare(`
    UPDATE synchronization_logs SET next_retry_at = NULL, updated_at = datetime('now')
    WHERE ${filters.join(' AND ')}
  `).run(...params);

  const result = retryFailedSyncLogs({ entityType, entityId });
  logAuditReq(req, 'SYNC_MANUAL_RETRY', 'SYNCHRONIZATION', entityId ? String(entityId) : 'ALL', {
    entity_type: entityType || 'ALL',
    entity_id: entityId,
    reset_logs: Number(reset.changes),
    attempted_batches: result.attempted,
    connected_socket_clients: getActiveSocketCount(),
  });

  res.json({
    reset_logs: Number(reset.changes),
    attempted_batches: result.attempted,
    results: result.results,
    connected_socket_clients: result.socket_clients,
    message: result.attempted > 0
      ? `Retried ${result.attempted} synchronization batch(es) immediately.`
      : 'No pending or failed synchronization entries matched the retry request.',
  });
});

module.exports = router;
