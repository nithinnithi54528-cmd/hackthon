const { getDb } = require('../db');
const { emitEvent, getActiveSocketCount } = require('./realtime');

const ACTIVE_CHECK_POST_STATUSES = ['ACTIVE', 'BUSY', 'LOW_STAFF'];
let syncTimer = null;
let processingQueue = false;

function nowSql() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function timePlusSeconds(seconds) {
  return new Date(Date.now() + seconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function backoffSeconds(attempts) {
  const ladder = [5, 15, 30, 60, 120, 300];
  return ladder[Math.min(Math.max(attempts - 1, 0), ladder.length - 1)];
}

function actorFromUser(user) {
  if (!user) return { id: null, name: null, role: null, badge: null };
  return {
    id: user.id ?? null,
    name: user.full_name ?? user.actor_name ?? null,
    role: user.role_code ?? user.actor_role ?? null,
    badge: user.badge_number ?? user.actor_badge ?? null,
  };
}

function buildInspectionSnapshot(db, inspectionId) {
  const inspection = db.prepare(`
    SELECT vi.*, v.registration_number, v.vehicle_type, v.make, v.model, v.color, v.owner_name,
           cp.code AS check_post_code, cp.name AS check_post_name, ps.name AS police_station_name,
           u.full_name AS inspecting_officer_name, u.badge_number AS inspecting_officer_badge,
           vu.full_name AS verified_by_name, vu.badge_number AS verified_by_badge
    FROM vehicle_inspections vi
    JOIN vehicles v ON v.id = vi.vehicle_id
    JOIN check_posts cp ON cp.id = vi.check_post_id
    LEFT JOIN police_stations ps ON ps.id = cp.police_station_id
    JOIN users u ON u.id = vi.inspecting_officer_id
    LEFT JOIN users vu ON vu.id = vi.verified_by
    WHERE vi.id = ?
  `).get(inspectionId);
  if (!inspection) return null;

  const driver = db.prepare(`
    SELECT full_name, id_type, id_number_masked, licence_number, licence_expiry, contact_masked, address_summary
    FROM drivers WHERE inspection_id = ? ORDER BY id LIMIT 1
  `).get(inspectionId) || null;
  const passengers = db.prepare(`
    SELECT full_name, relation_or_role, id_type, id_number_masked, contact_masked, remarks
    FROM passengers WHERE inspection_id = ? ORDER BY id
  `).all(inspectionId);
  const identityDocuments = db.prepare(`
    SELECT id, person_type, document_type, document_number, issuing_authority, expiry_date, verification_status, remarks
    FROM identity_documents WHERE inspection_id = ? ORDER BY id
  `).all(inspectionId);
  const vehicleDocuments = db.prepare(`
    SELECT id, document_type, document_number, issuing_authority, expiry_date, verification_status, remarks
    FROM vehicle_documents WHERE inspection_id = ? ORDER BY id
  `).all(inspectionId);
  const violations = db.prepare(`
    SELECT id, reference_no, category, severity, description, source, ai_note, review_status, case_status,
           supervisory_remarks, reviewed_by, reviewed_at, reported_by, created_at
    FROM violations WHERE inspection_id = ? ORDER BY id
  `).all(inspectionId);

  return {
    captured_at: new Date().toISOString(),
    inspection,
    driver,
    passengers,
    identity_documents: identityDocuments,
    vehicle_documents: vehicleDocuments,
    violations,
  };
}

function recordInspectionHistory(db, {
  inspectionId,
  eventType,
  fromStatus = null,
  toStatus = null,
  remarks = null,
  actor = null,
  snapshot = undefined,
  createdAt = null,
}) {
  const a = actorFromUser(actor);
  const snap = snapshot === undefined ? buildInspectionSnapshot(db, inspectionId) : snapshot;
  const result = db.prepare(`
    INSERT INTO inspection_history
      (inspection_id, event_type, from_status, to_status, remarks, actor_id, actor_name, actor_role, actor_badge, snapshot_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    inspectionId,
    eventType,
    fromStatus,
    toStatus,
    remarks,
    a.id,
    a.name,
    a.role,
    a.badge,
    snap ? JSON.stringify(snap) : null,
    createdAt || nowSql()
  );
  return Number(result.lastInsertRowid);
}

function getInspectionRealtimePayload(db, inspectionId) {
  const row = db.prepare(`
    SELECT vi.id, vi.reference_no, vi.vehicle_id, vi.check_post_id, vi.status, vi.sync_status,
           vi.verified_at, vi.verified_by, vi.verification_remarks, vi.previous_inspection_id,
           vi.inspecting_officer_id,
           v.registration_number, v.vehicle_type,
           cp.code AS check_post_code, cp.name AS check_post_name,
           u.full_name AS inspecting_officer_name,
           vu.full_name AS verified_by_name
    FROM vehicle_inspections vi
    JOIN vehicles v ON v.id = vi.vehicle_id
    JOIN check_posts cp ON cp.id = vi.check_post_id
    JOIN users u ON u.id = vi.inspecting_officer_id
    LEFT JOIN users vu ON vu.id = vi.verified_by
    WHERE vi.id = ?
  `).get(inspectionId);
  if (!row) return null;
  return { ...row, entity_type: 'INSPECTION', entity_id: row.id, timestamp: new Date().toISOString() };
}

function getViolationRealtimePayload(db, violationId) {
  const row = db.prepare(`
    SELECT vol.id, vol.reference_no, vol.inspection_id, vol.check_post_id, vol.category, vol.severity,
           vol.description, vol.review_status, vol.case_status, vol.supervisory_remarks,
           vol.reported_by, vol.created_at,
           cp.code AS check_post_code, cp.name AS check_post_name,
           vi.reference_no AS inspection_reference_no,
           v.registration_number,
           u.full_name AS reported_by_name
    FROM violations vol
    JOIN check_posts cp ON cp.id = vol.check_post_id
    JOIN vehicle_inspections vi ON vi.id = vol.inspection_id
    JOIN vehicles v ON v.id = vi.vehicle_id
    JOIN users u ON u.id = vol.reported_by
    WHERE vol.id = ?
  `).get(violationId);
  if (!row) return null;
  return { ...row, entity_type: 'VIOLATION', entity_id: row.id, timestamp: new Date().toISOString() };
}

function buildRealtimeEvent(db, entityType, entityId, eventType) {
  if (entityType === 'INSPECTION') {
    const payload = getInspectionRealtimePayload(db, entityId);
    if (!payload) return null;
    const eventName = eventType === 'INSPECTION_VERIFIED' ? 'inspection:verified' : 'inspection:updated';
    return { eventName, payload };
  }
  if (entityType === 'VIOLATION') {
    const payload = getViolationRealtimePayload(db, entityId);
    if (!payload) return null;
    const eventName = eventType === 'VIOLATION_REPORTED' ? 'violation:created' : 'violation:updated';
    return { eventName, payload };
  }
  return null;
}

function getTargetCheckPosts(db, originCheckPostId = null) {
  const posts = db.prepare(`
    SELECT id, code, name FROM check_posts
    WHERE operational_status IN ('ACTIVE', 'BUSY', 'LOW_STAFF')
    ORDER BY id
  `).all();
  return originCheckPostId ? posts.filter((p) => Number(p.id) !== Number(originCheckPostId)) : posts;
}

function getSyncSummary(db, entityType, entityId, eventType = null) {
  const filters = ['entity_type = ?', 'entity_id = ?'];
  const params = [entityType, entityId];
  if (eventType) {
    filters.push('event_type = ?');
    params.push(eventType);
  }
  const rows = db.prepare(`
    SELECT status, COUNT(*) AS count, MAX(synced_at) AS last_synced_at, MAX(next_retry_at) AS next_retry_at
    FROM synchronization_logs WHERE ${filters.join(' AND ')} GROUP BY status
  `).all(...params);
  const counts = { PENDING: 0, SYNCED: 0, FAILED: 0 };
  let lastSyncedAt = null;
  let nextRetryAt = null;
  for (const row of rows) {
    counts[row.status] = row.count;
    if (row.last_synced_at && (!lastSyncedAt || row.last_synced_at > lastSyncedAt)) lastSyncedAt = row.last_synced_at;
    if (row.next_retry_at && (!nextRetryAt || row.next_retry_at > nextRetryAt)) nextRetryAt = row.next_retry_at;
  }
  const total = counts.PENDING + counts.SYNCED + counts.FAILED;
  let syncStatus = 'NOT_APPLICABLE';
  if (total > 0) {
    if (counts.SYNCED === total) syncStatus = 'SYNCED';
    else if (counts.FAILED > 0 && counts.SYNCED === 0) syncStatus = 'FAILED';
    else if (counts.SYNCED > 0) syncStatus = 'PARTIAL';
    else syncStatus = 'PENDING';
  }
  return {
    entity_type: entityType,
    entity_id: entityId,
    total_targets: total,
    synced: counts.SYNCED,
    pending: counts.PENDING,
    failed: counts.FAILED,
    sync_status: syncStatus,
    last_synced_at: lastSyncedAt,
    next_retry_at: nextRetryAt,
  };
}

function updateInspectionSyncStatus(db, inspectionId, { actor = null, recordHistory = true } = {}) {
  const row = db.prepare(`
    SELECT vi.id, vi.reference_no, vi.status, vi.sync_status, cp.name AS check_post_name
    FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id
    WHERE vi.id = ?
  `).get(inspectionId);
  if (!row) return null;
  const summary = getSyncSummary(db, 'INSPECTION', inspectionId, 'INSPECTION_VERIFIED');
  let nextStatus = 'NOT_APPLICABLE';
  if (row.status === 'VERIFIED') {
    if (summary.total_targets === 0) nextStatus = 'SYNCED';
    else nextStatus = summary.sync_status;
  }
  const previous = row.sync_status;
  if (previous !== nextStatus) {
    db.prepare("UPDATE vehicle_inspections SET sync_status = ?, updated_at = datetime('now') WHERE id = ?").run(nextStatus, inspectionId);
    if (recordHistory && row.status === 'VERIFIED') {
      if (nextStatus === 'SYNCED') {
        recordInspectionHistory(db, {
          inspectionId,
          eventType: 'SYNC_COMPLETED',
          fromStatus: 'VERIFIED',
          toStatus: 'VERIFIED',
          remarks: summary.total_targets > 0
            ? `Verified inspection ${row.reference_no} synchronized to ${summary.synced} authorized check post(s).`
            : `Verified inspection ${row.reference_no} recorded centrally; no other active check post required delivery.`,
          actor: { full_name: 'Central Sync Service', role_code: 'SYSTEM' },
          snapshot: null,
        });
      } else if (nextStatus === 'FAILED' || nextStatus === 'PARTIAL' || nextStatus === 'PENDING') {
        recordInspectionHistory(db, {
          inspectionId,
          eventType: 'SYNC_FAILED',
          fromStatus: 'VERIFIED',
          toStatus: 'VERIFIED',
          remarks: `Synchronization ${nextStatus.toLowerCase()} for ${row.reference_no}: ${summary.synced} synced, ${summary.pending} pending, ${summary.failed} failed. Automatic retry scheduled.`,
          actor: { full_name: 'Central Sync Service', role_code: 'SYSTEM' },
          snapshot: null,
        });
      }
    }
  }
  return { ...summary, reference_no: row.reference_no, sync_status: nextStatus, previous_sync_status: previous };
}

function deliverEntity(db, entityType, entityId, { eventType = null, dueOnly = false } = {}) {
  const baseFilters = ["entity_type = ?", "entity_id = ?", "status IN ('PENDING', 'FAILED')"];
  const baseParams = [entityType, entityId];
  if (eventType) {
    baseFilters.push('event_type = ?');
    baseParams.push(eventType);
  }
  if (dueOnly) {
    baseFilters.push("(next_retry_at IS NULL OR next_retry_at <= datetime('now'))");
  }
  const eventTypes = db.prepare(
    `SELECT DISTINCT event_type FROM synchronization_logs WHERE ${baseFilters.join(' AND ')}`
  ).all(...baseParams).map((r) => r.event_type);

  let deliveredAny = false;
  for (const type of eventTypes) {
    const rows = db.prepare(
      `SELECT * FROM synchronization_logs WHERE ${baseFilters.join(' AND ')} AND event_type = ? ORDER BY id`
    ).all(...baseParams, type);
    if (!rows.length) continue;

    const event = buildRealtimeEvent(db, entityType, entityId, type);
    const success = Boolean(event && emitEvent(event.eventName, event.payload));
    const timestamp = nowSql();

    if (success) {
      deliveredAny = true;
      const markSynced = db.prepare(`
        UPDATE synchronization_logs
        SET status = 'SYNCED', attempts = attempts + 1, last_error = NULL, next_retry_at = NULL,
            synced_at = ?, updated_at = ?
        WHERE id = ?
      `);
      for (const row of rows) markSynced.run(timestamp, timestamp, row.id);
    } else {
      const markFailed = db.prepare(`
        UPDATE synchronization_logs
        SET status = 'FAILED', attempts = ?, last_error = ?, next_retry_at = ?, updated_at = ?
        WHERE id = ?
      `);
      for (const row of rows) {
        const attempts = Number(row.attempts) + 1;
        const delay = backoffSeconds(attempts);
        markFailed.run(
          attempts,
          'Real-time channel unavailable during delivery attempt.',
          timePlusSeconds(delay),
          timestamp,
          row.id
        );
      }
    }
  }

  const summary = entityType === 'INSPECTION'
    ? updateInspectionSyncStatus(db, entityId)
    : getSyncSummary(db, entityType, entityId, eventType);

  if (eventTypes.length > 0) {
    emitEvent('sync:status', {
      entity_type: entityType,
      entity_id: entityId,
      reference_no: summary?.reference_no || null,
      sync_status: summary?.sync_status || null,
      total_targets: summary?.total_targets ?? 0,
      synced: summary?.synced ?? 0,
      pending: summary?.pending ?? 0,
      failed: summary?.failed ?? 0,
      last_synced_at: summary?.last_synced_at || null,
      delivered: deliveredAny,
      timestamp: new Date().toISOString(),
    });
  }
  return { ...summary, delivered: deliveredAny };
}

function queueEntitySync(db, {
  entityType,
  entityId,
  referenceNo,
  originCheckPostId = null,
  originCheckPostName = null,
  eventType,
  actor = null,
}) {
  const targets = getTargetCheckPosts(db, originCheckPostId);
  const insertLog = db.prepare(`
    INSERT OR IGNORE INTO synchronization_logs
      (entity_type, entity_id, reference_no, origin_check_post_id, origin_check_post_name,
       target_check_post_id, target_check_post_name, event_type, status, attempts, next_retry_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, NULL, ?, ?)
  `);
  const timestamp = nowSql();
  let queued = 0;
  for (const target of targets) {
    const result = insertLog.run(
      entityType, entityId, referenceNo, originCheckPostId, originCheckPostName,
      target.id, target.name, eventType, timestamp, timestamp
    );
    queued += Number(result.changes);
  }

  if (entityType === 'INSPECTION') {
    db.prepare("UPDATE vehicle_inspections SET sync_status = 'PENDING', updated_at = datetime('now') WHERE id = ? AND status = 'VERIFIED'").run(entityId);
    if (queued > 0) {
      recordInspectionHistory(db, {
        inspectionId: entityId,
        eventType: 'SYNC_QUEUED',
        fromStatus: 'VERIFIED',
        toStatus: 'VERIFIED',
        remarks: `Queued synchronization of ${referenceNo} to ${targets.length} authorized check post(s).`,
        actor,
        snapshot: null,
      });
    }
  }

  if (targets.length === 0) {
    if (entityType === 'INSPECTION') return updateInspectionSyncStatus(db, entityId);
    return getSyncSummary(db, entityType, entityId, eventType);
  }

  return deliverEntity(db, entityType, entityId, { eventType });
}

function queueInspectionVerificationSync(db, inspectionId, actor = null) {
  const row = db.prepare(`
    SELECT vi.id, vi.reference_no, vi.check_post_id, cp.name AS check_post_name
    FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id
    WHERE vi.id = ?
  `).get(inspectionId);
  if (!row) return null;
  return queueEntitySync(db, {
    entityType: 'INSPECTION',
    entityId: row.id,
    referenceNo: row.reference_no,
    originCheckPostId: row.check_post_id,
    originCheckPostName: row.check_post_name,
    eventType: 'INSPECTION_VERIFIED',
    actor,
  });
}

function queueViolationReportedSync(db, violationId, actor = null) {
  const row = db.prepare(`
    SELECT vol.id, vol.reference_no, vol.check_post_id, cp.name AS check_post_name
    FROM violations vol JOIN check_posts cp ON cp.id = vol.check_post_id
    WHERE vol.id = ?
  `).get(violationId);
  if (!row) return null;
  return queueEntitySync(db, {
    entityType: 'VIOLATION',
    entityId: row.id,
    referenceNo: row.reference_no,
    originCheckPostId: row.check_post_id,
    originCheckPostName: row.check_post_name,
    eventType: 'VIOLATION_REPORTED',
    actor,
  });
}

function retryFailedSyncLogs({ entityType = null, entityId = null } = {}) {
  const db = getDb();
  const filters = ["status IN ('PENDING', 'FAILED')", "(next_retry_at IS NULL OR next_retry_at <= datetime('now'))"];
  const params = [];
  if (entityType) {
    filters.push('entity_type = ?');
    params.push(entityType);
  }
  if (entityId) {
    filters.push('entity_id = ?');
    params.push(entityId);
  }
  const due = db.prepare(
    `SELECT DISTINCT entity_type, entity_id FROM synchronization_logs WHERE ${filters.join(' AND ')} ORDER BY entity_id`
  ).all(...params);
  const results = [];
  for (const item of due) {
    results.push(deliverEntity(db, item.entity_type, item.entity_id, { dueOnly: true }));
  }
  return { attempted: due.length, results, socket_clients: getActiveSocketCount() };
}

function startSyncWorker(intervalMs = 5000) {
  if (syncTimer) return syncTimer;
  syncTimer = setInterval(() => {
    if (processingQueue) return;
    processingQueue = true;
    try {
      const result = retryFailedSyncLogs();
      if (result.attempted > 0) {
        console.log(`[SYNC] Retried ${result.attempted} pending/failed synchronization batch(es).`);
      }
    } catch (err) {
      console.error('[SYNC] Worker error:', err.message);
    } finally {
      processingQueue = false;
    }
  }, intervalMs);
  if (typeof syncTimer.unref === 'function') syncTimer.unref();
  return syncTimer;
}

function stopSyncWorker() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}

module.exports = {
  ACTIVE_CHECK_POST_STATUSES,
  normalizeReg: (reg) => String(reg || '').trim().toUpperCase(),
  buildInspectionSnapshot,
  recordInspectionHistory,
  getInspectionRealtimePayload,
  getViolationRealtimePayload,
  getSyncSummary,
  deliverEntity,
  queueInspectionVerificationSync,
  queueViolationReportedSync,
  retryFailedSyncLogs,
  startSyncWorker,
  stopSyncWorker,
  actorFromUser,
};
