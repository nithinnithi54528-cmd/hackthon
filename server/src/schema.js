// Complete relational schema for ECPMS Shivamogga (34 tables covering all required entities + centralized verification history & sync logs)
// Mirrors database/postgres_postgis_schema.sql for zero-config local execution with node:sqlite.

const VEHICLE_INSPECTIONS_DDL = `CREATE TABLE IF NOT EXISTS vehicle_inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_no TEXT UNIQUE NOT NULL,
  vehicle_id INTEGER NOT NULL,
  check_post_id INTEGER NOT NULL,
  inspecting_officer_id INTEGER NOT NULL,
  inspection_date TEXT NOT NULL,
  inspection_time TEXT NOT NULL,
  inspected_at TEXT NOT NULL DEFAULT (datetime('now')),
  purpose_of_travel TEXT,
  origin_location TEXT,
  destination TEXT,
  passenger_count INTEGER NOT NULL DEFAULT 0,
  observations TEXT,
  observation_category TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','UNDER_VERIFICATION','VERIFIED','REJECTED','FLAGGED_FOR_REVIEW')),
  verification_remarks TEXT,
  submitted_at TEXT,
  verified_at TEXT,
  verified_by INTEGER,
  previous_inspection_id INTEGER,
  sync_status TEXT NOT NULL DEFAULT 'NOT_APPLICABLE' CHECK (sync_status IN ('NOT_APPLICABLE','PENDING','SYNCED','PARTIAL','FAILED')),
  possible_duplicate INTEGER NOT NULL DEFAULT 0,
  duplicate_of_id INTEGER,
  risk_review_note TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  FOREIGN KEY (check_post_id) REFERENCES check_posts(id),
  FOREIGN KEY (inspecting_officer_id) REFERENCES users(id),
  FOREIGN KEY (verified_by) REFERENCES users(id),
  FOREIGN KEY (duplicate_of_id) REFERENCES vehicle_inspections(id),
  FOREIGN KEY (previous_inspection_id) REFERENCES vehicle_inspections(id)
)`;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  module TEXT NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INTEGER NOT NULL,
  permission_id INTEGER NOT NULL,
  PRIMARY KEY (role_id, permission_id),
  FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS police_stations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  taluk TEXT NOT NULL,
  sub_division TEXT,
  jurisdiction TEXT,
  contact_number TEXT,
  latitude REAL,
  longitude REAL,
  is_demo INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  badge_number TEXT UNIQUE,
  rank_title TEXT,
  phone_encrypted TEXT,
  phone_masked TEXT,
  password_hash TEXT NOT NULL,
  role_id INTEGER NOT NULL,
  police_station_id INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (role_id) REFERENCES roles(id),
  FOREIGN KEY (police_station_id) REFERENCES police_stations(id)
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_jti TEXT UNIQUE NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS check_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('INTER_DISTRICT_BORDER','HIGHWAY_MAJOR','RURAL_CONNECTOR','URBAN_ENTRY','SENSITIVE_ZONE')),
  importance_level TEXT NOT NULL DEFAULT 'STANDARD' CHECK (importance_level IN ('HIGH','MEDIUM','STANDARD')),
  location_desc TEXT NOT NULL,
  taluk TEXT NOT NULL,
  jurisdiction TEXT NOT NULL,
  latitude REAL NOT NULL CHECK (latitude BETWEEN 13.0 AND 15.0),
  longitude REAL NOT NULL CHECK (longitude BETWEEN 74.0 AND 76.5),
  police_station_id INTEGER,
  operational_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (operational_status IN ('ACTIVE','BUSY','FREE','INACTIVE','LOW_STAFF','TEMPORARILY_CLOSED','OFFLINE')),
  shift_timing TEXT DEFAULT '24x7 Rotating',
  remarks TEXT,
  is_sample_coords INTEGER NOT NULL DEFAULT 1,
  is_demo INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (police_station_id) REFERENCES police_stations(id),
  FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS officer_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  check_post_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  assignment_role TEXT NOT NULL DEFAULT 'INSPECTING_OFFICER',
  shift TEXT DEFAULT 'MORNING',
  assigned_from TEXT NOT NULL DEFAULT (datetime('now')),
  assigned_until TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  assigned_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (check_post_id) REFERENCES check_posts(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  registration_number TEXT UNIQUE NOT NULL,
  vehicle_type TEXT NOT NULL,
  make TEXT,
  model TEXT,
  color TEXT,
  chassis_suffix TEXT,
  owner_name TEXT,
  registered_state TEXT,
  insurance_policy_no TEXT,
  insurance_provider TEXT,
  insurance_expiry TEXT,
  rc_number TEXT,
  permit_number TEXT,
  fitness_expiry TEXT,
  puc_expiry TEXT,
  photo_path TEXT,
  notes TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

${VEHICLE_INSPECTIONS_DDL};

CREATE TABLE IF NOT EXISTS inspection_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('CREATED','SUBMITTED','VERIFICATION_STARTED','VERIFIED','REJECTED','FLAGGED_FOR_REVIEW','UNDER_VERIFICATION','CORRECTION_ADDED','SYNC_QUEUED','SYNC_COMPLETED','SYNC_FAILED','LINKED','RESUBMITTED')),
  from_status TEXT,
  to_status TEXT,
  remarks TEXT,
  actor_id INTEGER,
  actor_name TEXT,
  actor_role TEXT,
  actor_badge TEXT,
  snapshot_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
  FOREIGN KEY (actor_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS synchronization_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL DEFAULT 'INSPECTION' CHECK (entity_type IN ('INSPECTION','VIOLATION')),
  entity_id INTEGER NOT NULL,
  reference_no TEXT NOT NULL,
  origin_check_post_id INTEGER,
  origin_check_post_name TEXT,
  target_check_post_id INTEGER NOT NULL,
  target_check_post_name TEXT NOT NULL,
  event_type TEXT NOT NULL DEFAULT 'INSPECTION_VERIFIED',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SYNCED','FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_retry_at TEXT,
  synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (entity_type, entity_id, target_check_post_id, event_type),
  FOREIGN KEY (target_check_post_id) REFERENCES check_posts(id),
  FOREIGN KEY (origin_check_post_id) REFERENCES check_posts(id)
);

CREATE TABLE IF NOT EXISTS drivers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  full_name TEXT NOT NULL,
  id_type TEXT,
  id_number_encrypted TEXT,
  id_number_masked TEXT,
  licence_number TEXT,
  licence_expiry TEXT,
  licence_issue_date TEXT,
  date_of_birth TEXT,
  blood_group TEXT,
  relation_name TEXT,
  contact_encrypted TEXT,
  contact_masked TEXT,
  address_summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS passengers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  full_name TEXT NOT NULL,
  relation_or_role TEXT,
  id_type TEXT,
  id_number_encrypted TEXT,
  id_number_masked TEXT,
  contact_encrypted TEXT,
  contact_masked TEXT,
  remarks TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS identity_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  person_type TEXT NOT NULL CHECK (person_type IN ('DRIVER','PASSENGER')),
  person_id INTEGER,
  document_type TEXT NOT NULL,
  document_number TEXT,
  holder_name TEXT,
  document_number_encrypted TEXT,
  issuing_authority TEXT,
  issue_date TEXT,
  expiry_date TEXT,
  stored_filename TEXT,
  original_filename TEXT,
  ocr_extracted_text TEXT,
  ocr_fields_json TEXT,
  verification_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (verification_status IN ('PENDING','VERIFIED','EXPIRED','MISSING','INCONSISTENT','REQUIRES_MANUAL_REVIEW')),
  remarks TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS vehicle_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  vehicle_id INTEGER NOT NULL,
  document_type TEXT NOT NULL,
  document_number TEXT,
  issuing_authority TEXT,
  issue_date TEXT,
  expiry_date TEXT,
  stored_filename TEXT,
  original_filename TEXT,
  ocr_extracted_text TEXT,
  ocr_fields_json TEXT,
  verification_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (verification_status IN ('PENDING','VERIFIED','EXPIRED','MISSING','INCONSISTENT','REQUIRES_MANUAL_REVIEW')),
  remarks TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
  FOREIGN KEY (vehicle_id) REFERENCES vehicles(id)
);

CREATE TABLE IF NOT EXISTS document_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  doc_category TEXT NOT NULL CHECK (doc_category IN ('IDENTITY','VEHICLE')),
  doc_record_id INTEGER NOT NULL,
  previous_status TEXT,
  status TEXT NOT NULL CHECK (status IN ('PENDING','VERIFIED','EXPIRED','MISSING','INCONSISTENT','REQUIRES_MANUAL_REVIEW')),
  method TEXT NOT NULL DEFAULT 'MANUAL_VISUAL_CHECK',
  external_api_used INTEGER NOT NULL DEFAULT 0,
  remarks TEXT,
  verified_by INTEGER NOT NULL,
  verified_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
  FOREIGN KEY (verified_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS identity_verification_passes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pass_code TEXT UNIQUE NOT NULL,
  document_id INTEGER NOT NULL,
  inspection_id INTEGER NOT NULL,
  person_type TEXT NOT NULL CHECK (person_type IN ('DRIVER','PASSENGER')),
  person_id INTEGER,
  person_name TEXT NOT NULL,
  aadhaar_masked TEXT NOT NULL,
  match_status TEXT NOT NULL DEFAULT 'MATCHED' CHECK (match_status IN ('MATCHED','MISMATCHED')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  issued_by INTEGER NOT NULL,
  issued_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT,
  FOREIGN KEY (document_id) REFERENCES identity_documents(id) ON DELETE CASCADE,
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
  FOREIGN KEY (issued_by) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_identity_passes_code ON identity_verification_passes(pass_code);
CREATE INDEX IF NOT EXISTS idx_identity_passes_doc ON identity_verification_passes(document_id);

CREATE TABLE IF NOT EXISTS cash_inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  declared_amount REAL NOT NULL DEFAULT 0,
  observed_amount REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  purpose TEXT,
  supporting_doc_ref TEXT,
  threshold_flagged INTEGER NOT NULL DEFAULT 0,
  remarks TEXT,
  recorded_by INTEGER NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
  FOREIGN KEY (recorded_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS goods_inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  goods_category TEXT NOT NULL,
  description TEXT NOT NULL,
  quantity TEXT NOT NULL,
  estimated_value REAL DEFAULT 0,
  commercial_details TEXT,
  purpose TEXT,
  supporting_doc_ref TEXT,
  remarks TEXT,
  recorded_by INTEGER NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
  FOREIGN KEY (recorded_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS prohibited_material_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('ILLEGAL_CASH','LIQUOR','DRUGS','WEAPONS','OTHER_PROHIBITED')),
  suspected_item TEXT NOT NULL,
  quantity TEXT,
  estimated_value REAL DEFAULT 0,
  remarks TEXT,
  review_note TEXT DEFAULT 'Suspected item recorded for authorized legal examination only; not proof of violation.',
  recorded_by INTEGER NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
  FOREIGN KEY (recorded_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS seizure_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_no TEXT UNIQUE NOT NULL,
  inspection_id INTEGER NOT NULL,
  action_type TEXT NOT NULL CHECK (action_type IN ('DETAINED','SEIZED','REFERRED_FOR_EXAMINATION')),
  item_description TEXT NOT NULL,
  quantity TEXT,
  estimated_value REAL DEFAULT 0,
  legal_procedure_ref TEXT,
  action_status TEXT NOT NULL DEFAULT 'PENDING_SUPERVISORY_APPROVAL',
  inspecting_officer INTEGER NOT NULL,
  approved_by INTEGER,
  approved_at TEXT,
  remarks TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id),
  FOREIGN KEY (inspecting_officer) REFERENCES users(id),
  FOREIGN KEY (approved_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS violations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_no TEXT UNIQUE NOT NULL,
  inspection_id INTEGER NOT NULL,
  check_post_id INTEGER NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  description TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'OFFICER_REPORTED',
  ai_note TEXT,
  review_status TEXT NOT NULL DEFAULT 'REPORTED_FOR_REVIEW',
  case_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW' CHECK (case_status IN ('PENDING_REVIEW','UNDER_REVIEW','CONFIRMED','RESOLVED','DISMISSED')),
  supervisory_remarks TEXT,
  reviewed_by INTEGER,
  reviewed_at TEXT,
  reported_by INTEGER NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id),
  FOREIGN KEY (check_post_id) REFERENCES check_posts(id),
  FOREIGN KEY (reported_by) REFERENCES users(id),
  FOREIGN KEY (reviewed_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_code TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  inspection_id INTEGER,
  violation_id INTEGER,
  check_post_id INTEGER NOT NULL,
  vehicle_reg TEXT,
  category TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  status TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','REPORTED','ACKNOWLEDGED','ASSIGNED','UNDER_INVESTIGATION','ACTION_TAKEN','PENDING_REVIEW','CLOSED')),
  description TEXT NOT NULL,
  location_desc TEXT,
  latitude REAL,
  longitude REAL,
  reported_by INTEGER NOT NULL,
  assigned_to INTEGER,
  acknowledged_at TEXT,
  closed_at TEXT,
  closure_notes TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id),
  FOREIGN KEY (violation_id) REFERENCES violations(id),
  FOREIGN KEY (check_post_id) REFERENCES check_posts(id),
  FOREIGN KEY (reported_by) REFERENCES users(id),
  FOREIGN KEY (assigned_to) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS incident_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL,
  assigned_to INTEGER NOT NULL,
  assigned_by INTEGER NOT NULL,
  notes TEXT,
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_to) REFERENCES users(id),
  FOREIGN KEY (assigned_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS incident_action_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL,
  actor_id INTEGER NOT NULL,
  action_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  notes TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE,
  FOREIGN KEY (actor_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS evidence_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_no TEXT UNIQUE NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('INSPECTION','DOCUMENT','CASH_GOODS','SEIZURE','VIOLATION','INCIDENT')),
  entity_id INTEGER NOT NULL,
  inspection_id INTEGER,
  incident_id INTEGER,
  evidence_type TEXT NOT NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT UNIQUE NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256_hash TEXT NOT NULL,
  description TEXT,
  is_locked INTEGER NOT NULL DEFAULT 1,
  uploaded_by INTEGER NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (inspection_id) REFERENCES vehicle_inspections(id),
  FOREIGN KEY (incident_id) REFERENCES incidents(id),
  FOREIGN KEY (uploaded_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS operational_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  check_post_id INTEGER NOT NULL,
  submitted_by INTEGER NOT NULL,
  update_type TEXT NOT NULL,
  status_snapshot TEXT,
  message TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  is_simulated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (check_post_id) REFERENCES check_posts(id),
  FOREIGN KEY (submitted_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS officer_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  officer_id INTEGER NOT NULL,
  check_post_id INTEGER,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  accuracy_meters REAL,
  arrival_status TEXT NOT NULL DEFAULT 'AWAY' CHECK (arrival_status IN ('AWAY','ARRIVED')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (officer_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (check_post_id) REFERENCES check_posts(id),
  UNIQUE(officer_id)
);

CREATE TABLE IF NOT EXISTS password_reset_requests (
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
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  target_role TEXT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'INFO',
  category TEXT NOT NULL DEFAULT 'SYSTEM',
  entity_type TEXT,
  entity_id INTEGER,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER,
  actor_username TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  details_json TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (actor_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS supervisory_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('INCIDENT','SEIZURE','VIOLATION','CHECK_POST')),
  entity_id INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('APPROVED','RETURNED_FOR_REVIEW','REJECTED','ESCALATED')),
  remarks TEXT NOT NULL,
  approved_by INTEGER NOT NULL,
  approved_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (approved_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS system_configs (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  description TEXT,
  updated_by INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (updated_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER NOT NULL,
  recipient_id INTEGER,
  check_post_id INTEGER,
  channel TEXT NOT NULL DEFAULT 'COMMAND',
  body TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (sender_id) REFERENCES users(id),
  FOREIGN KEY (recipient_id) REFERENCES users(id),
  FOREIGN KEY (check_post_id) REFERENCES check_posts(id)
);

CREATE TABLE IF NOT EXISTS backup_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256_hash TEXT NOT NULL,
  created_by INTEGER,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (created_by) REFERENCES users(id)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_check_posts_status ON check_posts(operational_status);
CREATE INDEX IF NOT EXISTS idx_vehicles_reg ON vehicles(registration_number);
CREATE INDEX IF NOT EXISTS idx_inspections_date ON vehicle_inspections(inspection_date);
CREATE INDEX IF NOT EXISTS idx_inspections_cp ON vehicle_inspections(check_post_id);
CREATE INDEX IF NOT EXISTS idx_inspections_vehicle ON vehicle_inspections(vehicle_id);
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
CREATE INDEX IF NOT EXISTS idx_incidents_cp ON incidents(check_post_id);
CREATE INDEX IF NOT EXISTS idx_violations_cp ON violations(check_post_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_sessions_jti ON user_sessions(token_jti);
CREATE INDEX IF NOT EXISTS idx_assignments_user ON officer_assignments(user_id, is_active);

-- Append-only audit and inspection history (cannot be updated or deleted)
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_inspection_history_no_update
BEFORE UPDATE ON inspection_history
BEGIN SELECT RAISE(ABORT, 'inspection_history is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_inspection_history_no_delete
BEFORE DELETE ON inspection_history
BEGIN SELECT RAISE(ABORT, 'inspection_history is append-only'); END;
`;

// Indexes that depend on columns added by the verification/sync migration.
const POST_MIGRATION_SQL = `
CREATE INDEX IF NOT EXISTS idx_violations_case ON violations(case_status);
CREATE INDEX IF NOT EXISTS idx_inspections_status ON vehicle_inspections(status);
CREATE INDEX IF NOT EXISTS idx_inspections_sync ON vehicle_inspections(sync_status);
CREATE INDEX IF NOT EXISTS idx_inspections_previous ON vehicle_inspections(previous_inspection_id);
CREATE INDEX IF NOT EXISTS idx_inspection_history_insp ON inspection_history(inspection_id);
CREATE INDEX IF NOT EXISTS idx_sync_logs_entity ON synchronization_logs(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_sync_logs_status ON synchronization_logs(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_sync_logs_target ON synchronization_logs(target_check_post_id);
`;

module.exports = { SCHEMA_SQL, POST_MIGRATION_SQL, VEHICLE_INSPECTIONS_DDL };
