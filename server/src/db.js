const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { SCHEMA_SQL, POST_MIGRATION_SQL, VEHICLE_INSPECTIONS_DDL } = require('./schema');

let dbInstance = null;

function ensureDirectories() {
  for (const dir of [path.dirname(config.dbPath), config.uploadDir, config.backupDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function getTableSql(db, table) {
  return db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)?.sql || '';
}

function getColumns(db, table) {
  if (!getTableSql(db, table)) return [];
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

function mapLegacyStatus(status) {
  switch (status) {
    case 'COMPLETED':
      return 'VERIFIED';
    case 'IN_PROGRESS':
    case 'PENDING_DOCS':
      return 'DRAFT';
    case 'ESCALATED':
    case 'FLAGGED_FOR_REVIEW':
      return 'FLAGGED_FOR_REVIEW';
    case 'DRAFT':
    case 'SUBMITTED':
    case 'UNDER_VERIFICATION':
    case 'VERIFIED':
    case 'REJECTED':
      return status;
    default:
      return 'DRAFT';
  }
}

function findVerifyingOfficerId(db) {
  try {
    const row = db.prepare(`
      SELECT u.id FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE r.code IN ('SENIOR_OFFICER', 'ADMIN') AND u.is_active = 1
      ORDER BY CASE r.code WHEN 'SENIOR_OFFICER' THEN 0 ELSE 1 END, u.id
      LIMIT 1
    `).get();
    return row ? row.id : null;
  } catch {
    return null;
  }
}

function migrateVehicleInspections(db) {
  const sql = getTableSql(db, 'vehicle_inspections');
  if (!sql || sql.includes("'DRAFT'")) return;

  const seniorId = findVerifyingOfficerId(db);
  const rows = db.prepare('SELECT * FROM vehicle_inspections ORDER BY id').all();
  const previousByVehicle = new Map();

  const migrated = rows.map((row) => {
    const previous = previousByVehicle.has(row.vehicle_id) ? previousByVehicle.get(row.vehicle_id) : null;
    previousByVehicle.set(row.vehicle_id, row.id);
    const status = mapLegacyStatus(row.status);
    const verified = status === 'VERIFIED';
    const submitted = verified || ['SUBMITTED', 'UNDER_VERIFICATION', 'FLAGGED_FOR_REVIEW', 'REJECTED'].includes(status);
    return {
      id: row.id,
      reference_no: row.reference_no,
      vehicle_id: row.vehicle_id,
      check_post_id: row.check_post_id,
      inspecting_officer_id: row.inspecting_officer_id,
      inspection_date: row.inspection_date,
      inspection_time: row.inspection_time,
      inspected_at: row.inspected_at,
      purpose_of_travel: row.purpose_of_travel ?? null,
      origin_location: row.origin_location ?? null,
      destination: row.destination ?? null,
      passenger_count: row.passenger_count ?? 0,
      observations: row.observations ?? null,
      observation_category: row.observation_category ?? null,
      status,
      verification_remarks: verified ? 'Migrated from legacy COMPLETED status during centralized verification upgrade.' : null,
      submitted_at: submitted ? (row.updated_at || row.inspected_at || null) : null,
      verified_at: verified ? (row.updated_at || row.inspected_at || null) : null,
      verified_by: verified ? seniorId : null,
      previous_inspection_id: previous,
      sync_status: verified ? 'PENDING' : 'NOT_APPLICABLE',
      possible_duplicate: row.possible_duplicate ?? 0,
      duplicate_of_id: row.duplicate_of_id ?? null,
      risk_review_note: row.risk_review_note ?? null,
      is_demo: row.is_demo ?? 0,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });

  const v2Ddl = VEHICLE_INSPECTIONS_DDL.replace('IF NOT EXISTS vehicle_inspections', 'vehicle_inspections_v2');
  const columns = [
    'id', 'reference_no', 'vehicle_id', 'check_post_id', 'inspecting_officer_id', 'inspection_date',
    'inspection_time', 'inspected_at', 'purpose_of_travel', 'origin_location', 'destination',
    'passenger_count', 'observations', 'observation_category', 'status', 'verification_remarks',
    'submitted_at', 'verified_at', 'verified_by', 'previous_inspection_id', 'sync_status',
    'possible_duplicate', 'duplicate_of_id', 'risk_review_note', 'is_demo', 'created_at', 'updated_at',
  ];

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec('DROP TABLE IF EXISTS vehicle_inspections_v2;');
    db.exec(v2Ddl);
    const insert = db.prepare(
      `INSERT INTO vehicle_inspections_v2 (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
    );
    for (const row of migrated) {
      insert.run(...columns.map((c) => row[c]));
    }
    db.exec('DROP TABLE vehicle_inspections;');
    db.exec('ALTER TABLE vehicle_inspections_v2 RENAME TO vehicle_inspections;');
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    db.exec('PRAGMA foreign_keys = ON;');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON;');
  console.log(`[DB] Migrated ${migrated.length} inspection record(s) to the centralized verification schema.`);
}

function migrateViolations(db) {
  const sql = getTableSql(db, 'violations');
  if (!sql) return;
  const columns = getColumns(db, 'violations');
  if (!columns.includes('case_status')) {
    db.exec("ALTER TABLE violations ADD COLUMN case_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW'");
  }
  if (!columns.includes('supervisory_remarks')) {
    db.exec('ALTER TABLE violations ADD COLUMN supervisory_remarks TEXT');
  }
  if (!columns.includes('reviewed_by')) {
    db.exec('ALTER TABLE violations ADD COLUMN reviewed_by INTEGER REFERENCES users(id)');
  }
  if (!columns.includes('reviewed_at')) {
    db.exec('ALTER TABLE violations ADD COLUMN reviewed_at TEXT');
  }
  if (!columns.includes('updated_at')) {
    db.exec('ALTER TABLE violations ADD COLUMN updated_at TEXT');
  }
  db.exec(`
    UPDATE violations
    SET case_status = CASE
      WHEN review_status = 'ESCALATED_TO_INCIDENT' THEN 'UNDER_REVIEW'
      WHEN review_status = 'UNDER_REVIEW' THEN 'UNDER_REVIEW'
      WHEN review_status IN ('CONFIRMED', 'RESOLVED', 'DISMISSED') THEN review_status
      ELSE 'PENDING_REVIEW'
    END
    WHERE case_status IS NULL OR case_status = 'PENDING_REVIEW'
  `);
  db.exec('UPDATE violations SET updated_at = COALESCE(created_at, datetime(\'now\')) WHERE updated_at IS NULL');
}

function migrateCheckPostStatuses(db) {
  const sql = getTableSql(db, 'check_posts');
  if (!sql || sql.includes("'FREE','INACTIVE'")) return;

  const columns = getColumns(db, 'check_posts');
  if (columns.length === 0) return;

  const v2Sql = sql
    .replace(/^CREATE TABLE(?: IF NOT EXISTS)?\s+check_posts\s*\(/, 'CREATE TABLE check_posts_v2 (')
    .replace(
      "CHECK (operational_status IN ('ACTIVE','BUSY','LOW_STAFF','TEMPORARILY_CLOSED','OFFLINE'))",
      "CHECK (operational_status IN ('ACTIVE','BUSY','FREE','INACTIVE','LOW_STAFF','TEMPORARILY_CLOSED','OFFLINE'))"
    );

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec('DROP TABLE IF EXISTS check_posts_v2;');
    db.exec(v2Sql);
    const columnList = columns.join(', ');
    const placeholders = columns.map(() => '?').join(', ');
    const copy = db.prepare(`INSERT INTO check_posts_v2 (${columnList}) VALUES (${placeholders})`);
    const rows = db.prepare('SELECT * FROM check_posts').all();
    for (const row of rows) copy.run(...columns.map((column) => row[column]));
    db.exec('DROP TABLE check_posts;');
    db.exec('ALTER TABLE check_posts_v2 RENAME TO check_posts;');
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  console.log('[DB] Migrated check-post operational statuses to include FREE and INACTIVE.');
}

function ensureCentralPermissions(db) {
  const roleTable = getTableSql(db, 'roles');
  const permTable = getTableSql(db, 'permissions');
  if (!roleTable || !permTable) return;
  const adminRole = db.prepare("SELECT id FROM roles WHERE code = 'ADMIN'").get();
  const seniorRole = db.prepare("SELECT id FROM roles WHERE code = 'SENIOR_OFFICER'").get();
  if (!adminRole && !seniorRole) return;

  const permissions = [
    ['inspections:verify', 'inspections', 'Take up, verify, reject, flag, or add corrections to submitted inspections'],
    ['violations:review', 'violations', 'Record supervisory review, remarks, and case status for reported violations'],
    ['sync:manage', 'synchronization', 'Inspect synchronization logs and retry failed synchronization jobs'],
  ];
  for (const [code, module, description] of permissions) {
    db.prepare('INSERT OR IGNORE INTO permissions (code, module, description) VALUES (?, ?, ?)').run(code, module, description);
    const perm = db.prepare('SELECT id FROM permissions WHERE code = ?').get(code);
    for (const role of [adminRole, seniorRole]) {
      if (role) {
        db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)').run(role.id, perm.id);
      }
    }
  }

  // Allow Check Post Officers to register new check posts
  const officerRole = db.prepare("SELECT id FROM roles WHERE code = 'CHECKPOST_OFFICER'").get();
  if (officerRole) {
    db.prepare('INSERT OR IGNORE INTO permissions (code, module, description) VALUES (?, ?, ?)').run(
      'checkposts:manage',
      'checkposts',
      'Register and edit check posts and assignments'
    );
    const cpManage = db.prepare("SELECT id FROM permissions WHERE code = 'checkposts:manage'").get();
    db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)').run(officerRole.id, cpManage.id);
  }
}

function buildBackfillSnapshot(db, inspection) {
  const vehicle = db.prepare('SELECT registration_number, vehicle_type, make, model, color, owner_name FROM vehicles WHERE id = ?').get(inspection.vehicle_id);
  const driver = db.prepare('SELECT full_name, id_type, id_number_masked, licence_number, licence_expiry, contact_masked FROM drivers WHERE inspection_id = ? ORDER BY id LIMIT 1').get(inspection.id);
  const passengers = db.prepare('SELECT full_name, relation_or_role, id_type, id_number_masked, contact_masked, remarks FROM passengers WHERE inspection_id = ? ORDER BY id').all(inspection.id);
  const identityDocs = db.prepare('SELECT document_type, document_number, expiry_date, verification_status, remarks FROM identity_documents WHERE inspection_id = ? ORDER BY id').all(inspection.id);
  const vehicleDocs = db.prepare('SELECT document_type, document_number, expiry_date, verification_status, remarks FROM vehicle_documents WHERE inspection_id = ? ORDER BY id').all(inspection.id);
  const violations = db.prepare('SELECT reference_no, category, severity, description, case_status, supervisory_remarks FROM violations WHERE inspection_id = ? ORDER BY id').all(inspection.id);
  return JSON.stringify({
    captured_at: new Date().toISOString(),
    inspection: {
      id: inspection.id,
      reference_no: inspection.reference_no,
      status: inspection.status,
      check_post_id: inspection.check_post_id,
      inspecting_officer_id: inspection.inspecting_officer_id,
      inspection_date: inspection.inspection_date,
      inspection_time: inspection.inspection_time,
      observations: inspection.observations,
      verification_remarks: inspection.verification_remarks || null,
      verified_at: inspection.verified_at || null,
      verified_by: inspection.verified_by || null,
    },
    vehicle: vehicle || null,
    driver: driver || null,
    passengers,
    identity_documents: identityDocs,
    vehicle_documents: vehicleDocs,
    violations,
  });
}

function historyEventForStatus(status) {
  switch (status) {
    case 'SUBMITTED':
      return { event_type: 'SUBMITTED', to_status: 'SUBMITTED', remarks: 'Submitted for verification.' };
    case 'UNDER_VERIFICATION':
      return { event_type: 'VERIFICATION_STARTED', to_status: 'UNDER_VERIFICATION', remarks: 'Under verification by authorized officer.' };
    case 'VERIFIED':
      return { event_type: 'VERIFIED', to_status: 'VERIFIED', remarks: 'Inspection verified and authorized for centralized synchronization.' };
    case 'REJECTED':
      return { event_type: 'REJECTED', to_status: 'REJECTED', remarks: 'Returned as rejected during verification.' };
    case 'FLAGGED_FOR_REVIEW':
      return { event_type: 'FLAGGED_FOR_REVIEW', to_status: 'FLAGGED_FOR_REVIEW', remarks: 'Flagged for supervisory review.' };
    default:
      return null;
  }
}

function deriveSyncStatus(db, entityId) {
  const logs = db.prepare(
    "SELECT status, COUNT(*) AS count FROM synchronization_logs WHERE entity_type = 'INSPECTION' AND entity_id = ? AND event_type = 'INSPECTION_VERIFIED' GROUP BY status"
  ).all(entityId);
  if (!logs.length) return 'PENDING';
  const counts = Object.fromEntries(logs.map((l) => [l.status, l.count]));
  const synced = counts.SYNCED || 0;
  const pending = counts.PENDING || 0;
  const failed = counts.FAILED || 0;
  if (synced === 0 && failed > 0) return 'FAILED';
  if (synced > 0 && (pending > 0 || failed > 0)) return 'PARTIAL';
  if (pending > 0) return 'PENDING';
  return 'SYNCED';
}

function backfillCentralData(db) {
  if (!getTableSql(db, 'vehicle_inspections') || !getTableSql(db, 'inspection_history')) return;
  if (!getTableSql(db, 'check_posts')) return;

  const rows = db.prepare(`
    SELECT vi.*, cp.name AS check_post_name
    FROM vehicle_inspections vi
    LEFT JOIN check_posts cp ON cp.id = vi.check_post_id
    ORDER BY vi.id
  `).all();
  if (!rows.length) return;

  const missingHistory = rows.filter((row) => !db.prepare('SELECT 1 FROM inspection_history WHERE inspection_id = ? LIMIT 1').get(row.id));
  if (missingHistory.length) {
    const insertHistory = db.prepare(`
      INSERT INTO inspection_history (inspection_id, event_type, from_status, to_status, remarks, actor_id, actor_name, actor_role, actor_badge, snapshot_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const getUser = db.prepare(`
      SELECT u.full_name, u.badge_number, r.code AS role_code
      FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?
    `);
    for (const row of missingHistory) {
      const snapshot = buildBackfillSnapshot(db, row);
      const creator = getUser.get(row.inspecting_officer_id) || {};
      insertHistory.run(
        row.id, 'CREATED', null, 'DRAFT', 'Inspection record created.', row.inspecting_officer_id, creator.full_name || null,
        creator.role_code || 'CHECKPOST_OFFICER', creator.badge_number || null,
        snapshot, row.created_at || row.inspected_at || new Date().toISOString()
      );
      const progress = historyEventForStatus(row.status);
      if (progress) {
        const verifierId = row.status === 'VERIFIED' ? (row.verified_by || null) : null;
        const actor = verifierId ? (getUser.get(verifierId) || {}) : creator;
        insertHistory.run(
          row.id, progress.event_type, 'DRAFT', progress.to_status, row.verification_remarks || progress.remarks,
          verifierId || row.inspecting_officer_id, actor.full_name || null,
          verifierId ? (actor.role_code || 'SENIOR_OFFICER') : (creator.role_code || 'CHECKPOST_OFFICER'), actor.badge_number || null,
          snapshot, row.verified_at || row.updated_at || row.created_at || row.inspected_at || new Date().toISOString()
        );
      }
    }
  }

  const activePosts = db.prepare(
    "SELECT id, name FROM check_posts WHERE operational_status IN ('ACTIVE', 'BUSY', 'LOW_STAFF') ORDER BY id"
  ).all();
  const insertLog = db.prepare(`
    INSERT OR IGNORE INTO synchronization_logs
      (entity_type, entity_id, reference_no, origin_check_post_id, origin_check_post_name, target_check_post_id, target_check_post_name, event_type, status, attempts, synced_at, created_at, updated_at)
    VALUES ('INSPECTION', ?, ?, ?, ?, ?, ?, 'INSPECTION_VERIFIED', 'SYNCED', 1, ?, ?, ?)
  `);
  const insertSyncHistory = db.prepare(`
    INSERT INTO inspection_history (inspection_id, event_type, from_status, to_status, remarks, actor_name, actor_role, snapshot_json, created_at)
    VALUES (?, 'SYNC_COMPLETED', 'VERIFIED', 'VERIFIED', ?, 'Central Sync Service', 'SYSTEM', NULL, ?)
  `);

  for (const row of rows) {
    if (row.status !== 'VERIFIED') {
      if (row.sync_status !== 'NOT_APPLICABLE') {
        db.prepare("UPDATE vehicle_inspections SET sync_status = 'NOT_APPLICABLE' WHERE id = ?").run(row.id);
      }
      continue;
    }
    const existing = db.prepare(
      "SELECT COUNT(*) AS count FROM synchronization_logs WHERE entity_type = 'INSPECTION' AND entity_id = ? AND event_type = 'INSPECTION_VERIFIED'"
    ).get(row.id).count;
    if (existing === 0 && activePosts.length > 0) {
      const syncedAt = row.verified_at || row.updated_at || new Date().toISOString();
      let added = 0;
      for (const post of activePosts) {
        if (Number(post.id) === Number(row.check_post_id)) continue;
        const result = insertLog.run(row.id, row.reference_no, row.check_post_id, row.check_post_name, post.id, post.name, syncedAt, syncedAt, syncedAt);
        if (Number(result.changes) > 0) added += 1;
      }
      if (added > 0) {
        insertSyncHistory.run(
          row.id,
          `Verified inspection ${row.reference_no} synchronized to ${added} authorized check post(s).`,
          syncedAt
        );
      }
    }
    const syncStatus = deriveSyncStatus(db, row.id);
    if (row.sync_status !== syncStatus) {
      db.prepare('UPDATE vehicle_inspections SET sync_status = ? WHERE id = ?').run(syncStatus, row.id);
    }
  }
}

function initDb() {
  ensureDirectories();
  if (dbInstance) return dbInstance;
  const db = new DatabaseSync(config.dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    migrateVehicleInspections(db);
    db.exec(SCHEMA_SQL);
    migrateCheckPostStatuses(db);
    migrateViolations(db);
    if (!getTableSql(db, 'password_reset_requests')) {
      db.exec(`CREATE TABLE IF NOT EXISTS password_reset_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        email TEXT,
        badge_number TEXT,
        reason TEXT,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','COMPLETED')),
        user_id INTEGER,
        reviewed_by INTEGER,
        review_notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        resolved_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (reviewed_by) REFERENCES users(id)
      )`);
    }
    const driverColumns = getColumns(db, 'drivers');
    if (driverColumns.length) {
      if (!driverColumns.includes('licence_issue_date')) db.exec('ALTER TABLE drivers ADD COLUMN licence_issue_date TEXT');
      if (!driverColumns.includes('date_of_birth')) db.exec('ALTER TABLE drivers ADD COLUMN date_of_birth TEXT');
      if (!driverColumns.includes('blood_group')) db.exec('ALTER TABLE drivers ADD COLUMN blood_group TEXT');
      if (!driverColumns.includes('relation_name')) db.exec('ALTER TABLE drivers ADD COLUMN relation_name TEXT');
    }
    const identityDocColumns = getColumns(db, 'identity_documents');
    if (identityDocColumns.length) {
      if (!identityDocColumns.includes('holder_name')) db.exec('ALTER TABLE identity_documents ADD COLUMN holder_name TEXT');
      if (!identityDocColumns.includes('document_number_encrypted')) db.exec('ALTER TABLE identity_documents ADD COLUMN document_number_encrypted TEXT');
    }
    db.exec(POST_MIGRATION_SQL);
    ensureCentralPermissions(db);
    backfillCentralData(db);
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  const fkIssues = db.prepare('PRAGMA foreign_key_check').all();
  if (fkIssues.length) {
    console.warn(`[DB] foreign_key_check reported ${fkIssues.length} issue(s).`);
  }
  dbInstance = db;
  return dbInstance;
}

function getDb() {
  if (!dbInstance) return initDb();
  return dbInstance;
}

function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function withTransaction(fn) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { initDb, getDb, closeDb, withTransaction, backfillCentralData, ensureCentralPermissions };
