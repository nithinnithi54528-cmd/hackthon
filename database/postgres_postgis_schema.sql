-- ============================================================================
-- GIS-Enabled Election Check Post Management System - Shivamogga District Police
-- Production PostgreSQL 15+ with PostGIS 3+ Schema (Reference Migration)
-- Note: Local prototype runs identically on node:sqlite (server/src/schema.js)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. roles
CREATE TABLE roles (
    id              SERIAL PRIMARY KEY,
    code            VARCHAR(40) UNIQUE NOT NULL,
    name            VARCHAR(100) NOT NULL,
    description     TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. permissions
CREATE TABLE permissions (
    id              SERIAL PRIMARY KEY,
    code            VARCHAR(80) UNIQUE NOT NULL,
    module          VARCHAR(60) NOT NULL,
    description     TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE role_permissions (
    role_id         INT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id   INT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

-- 3. police_stations
CREATE TABLE police_stations (
    id              SERIAL PRIMARY KEY,
    code            VARCHAR(40) UNIQUE NOT NULL,
    name            VARCHAR(150) NOT NULL,
    taluk           VARCHAR(100) NOT NULL,
    sub_division    VARCHAR(100),
    jurisdiction    TEXT,
    contact_number  VARCHAR(30),
    location        GEOGRAPHY(POINT, 4326),
    is_demo         BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. users
CREATE TABLE users (
    id                  SERIAL PRIMARY KEY,
    username            VARCHAR(80) UNIQUE NOT NULL,
    email               VARCHAR(150) UNIQUE NOT NULL,
    full_name           VARCHAR(150) NOT NULL,
    badge_number        VARCHAR(50) UNIQUE,
    rank_title          VARCHAR(80),
    phone_encrypted     TEXT,
    password_hash       TEXT NOT NULL,
    role_id             INT NOT NULL REFERENCES roles(id),
    police_station_id   INT REFERENCES police_stations(id),
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at       TIMESTAMPTZ,
    failed_attempts     INT NOT NULL DEFAULT 0,
    locked_until        TIMESTAMPTZ,
    is_demo             BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE user_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_jti       VARCHAR(128) UNIQUE NOT NULL,
    ip_address      VARCHAR(64),
    user_agent      TEXT,
    expires_at      TIMESTAMPTZ NOT NULL,
    revoked_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. check_posts (with PostGIS spatial point)
CREATE TABLE check_posts (
    id                  SERIAL PRIMARY KEY,
    code                VARCHAR(40) UNIQUE NOT NULL,
    name                VARCHAR(150) NOT NULL,
    category            VARCHAR(40) NOT NULL CHECK (category IN ('INTER_DISTRICT_BORDER','HIGHWAY_MAJOR','RURAL_CONNECTOR','URBAN_ENTRY','SENSITIVE_ZONE')),
    importance_level    VARCHAR(20) NOT NULL CHECK (importance_level IN ('HIGH','MEDIUM','STANDARD')),
    location_desc       TEXT NOT NULL,
    taluk               VARCHAR(100) NOT NULL,
    jurisdiction        TEXT NOT NULL,
    latitude            DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN 13.0 AND 15.0),
    longitude           DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN 74.0 AND 76.5),
    geom                GEOGRAPHY(POINT, 4326) GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography) STORED,
    police_station_id   INT REFERENCES police_stations(id),
    operational_status  VARCHAR(30) NOT NULL DEFAULT 'ACTIVE' CHECK (operational_status IN ('ACTIVE','BUSY','LOW_STAFF','TEMPORARILY_CLOSED','OFFLINE')),
    shift_timing        VARCHAR(100) DEFAULT '24x7 Rotating',
    remarks             TEXT,
    is_sample_coords    BOOLEAN NOT NULL DEFAULT TRUE,
    is_demo             BOOLEAN NOT NULL DEFAULT TRUE,
    created_by          INT REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_check_posts_geom ON check_posts USING GIST (geom);

-- 6. officer_assignments
CREATE TABLE officer_assignments (
    id              SERIAL PRIMARY KEY,
    check_post_id   INT NOT NULL REFERENCES check_posts(id) ON DELETE CASCADE,
    user_id         INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    assignment_role VARCHAR(40) NOT NULL DEFAULT 'INSPECTING_OFFICER',
    shift           VARCHAR(40) DEFAULT 'MORNING',
    assigned_from   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    assigned_until  TIMESTAMPTZ,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    assigned_by     INT REFERENCES users(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. vehicles
CREATE TABLE vehicles (
    id                  SERIAL PRIMARY KEY,
    registration_number VARCHAR(30) UNIQUE NOT NULL,
    vehicle_type        VARCHAR(40) NOT NULL,
    make                VARCHAR(80),
    model               VARCHAR(80),
    color               VARCHAR(40),
    chassis_suffix      VARCHAR(30),
    owner_name          VARCHAR(150),
    registered_state    VARCHAR(40),
    notes               TEXT,
    is_demo             BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_vehicles_reg ON vehicles(registration_number);

-- 8. vehicle_inspections
CREATE TABLE vehicle_inspections (
    id                      SERIAL PRIMARY KEY,
    reference_no            VARCHAR(40) UNIQUE NOT NULL,
    vehicle_id              INT NOT NULL REFERENCES vehicles(id),
    check_post_id           INT NOT NULL REFERENCES check_posts(id),
    inspecting_officer_id   INT NOT NULL REFERENCES users(id),
    inspection_date         DATE NOT NULL DEFAULT CURRENT_DATE,
    inspection_time         TIME NOT NULL DEFAULT CURRENT_TIME,
    inspected_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    purpose_of_travel       TEXT,
    origin_location         VARCHAR(150),
    destination             VARCHAR(150),
    passenger_count         INT NOT NULL DEFAULT 0,
    observations            TEXT,
    observation_category    VARCHAR(60),
    status                  VARCHAR(30) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','UNDER_VERIFICATION','VERIFIED','REJECTED','FLAGGED_FOR_REVIEW')),
    verification_remarks    TEXT,
    submitted_at            TIMESTAMPTZ,
    verified_at             TIMESTAMPTZ,
    verified_by             INT REFERENCES users(id),
    previous_inspection_id  INT REFERENCES vehicle_inspections(id),
    sync_status             VARCHAR(20) NOT NULL DEFAULT 'NOT_APPLICABLE' CHECK (sync_status IN ('NOT_APPLICABLE','PENDING','SYNCED','PARTIAL','FAILED')),
    possible_duplicate      BOOLEAN NOT NULL DEFAULT FALSE,
    duplicate_of_id         INT REFERENCES vehicle_inspections(id),
    risk_review_note        TEXT,
    is_demo                 BOOLEAN NOT NULL DEFAULT FALSE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_inspections_cp_date ON vehicle_inspections(check_post_id, inspection_date);
CREATE INDEX idx_inspections_vehicle ON vehicle_inspections(vehicle_id);
CREATE INDEX idx_inspections_status ON vehicle_inspections(status);
CREATE INDEX idx_inspections_sync_status ON vehicle_inspections(sync_status);

-- 8a. inspection_history (append-only verification / correction timeline)
CREATE TABLE inspection_history (
    id              BIGSERIAL PRIMARY KEY,
    inspection_id   INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    event_type      VARCHAR(40) NOT NULL CHECK (event_type IN ('CREATED','SUBMITTED','VERIFICATION_STARTED','VERIFIED','REJECTED','FLAGGED_FOR_REVIEW','UNDER_VERIFICATION','CORRECTION_ADDED','SYNC_QUEUED','SYNC_COMPLETED','SYNC_FAILED','LINKED','RESUBMITTED')),
    from_status     VARCHAR(30),
    to_status       VARCHAR(30),
    remarks         TEXT,
    actor_id        INT REFERENCES users(id),
    actor_name      VARCHAR(150),
    actor_role      VARCHAR(40),
    actor_badge     VARCHAR(40),
    snapshot_json   JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_inspection_history_insp ON inspection_history(inspection_id);

-- 8b. synchronization_logs (per-target check post fan-out, retry, and delivery audit)
CREATE TABLE synchronization_logs (
    id                      BIGSERIAL PRIMARY KEY,
    entity_type             VARCHAR(20) NOT NULL DEFAULT 'INSPECTION' CHECK (entity_type IN ('INSPECTION','VIOLATION')),
    entity_id               INT NOT NULL,
    reference_no            VARCHAR(40) NOT NULL,
    origin_check_post_id    INT REFERENCES check_posts(id),
    origin_check_post_name  VARCHAR(200),
    target_check_post_id    INT NOT NULL REFERENCES check_posts(id),
    target_check_post_name  VARCHAR(200) NOT NULL,
    event_type              VARCHAR(40) NOT NULL DEFAULT 'INSPECTION_VERIFIED',
    status                  VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SYNCED','FAILED')),
    attempts                INT NOT NULL DEFAULT 0,
    last_error              TEXT,
    next_retry_at           TIMESTAMPTZ,
    synced_at               TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (entity_type, entity_id, target_check_post_id, event_type)
);
CREATE INDEX idx_sync_logs_entity ON synchronization_logs(entity_type, entity_id);
CREATE INDEX idx_sync_logs_status ON synchronization_logs(status, next_retry_at);
CREATE INDEX idx_sync_logs_target ON synchronization_logs(target_check_post_id);

-- 9. drivers
CREATE TABLE drivers (
    id                  SERIAL PRIMARY KEY,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    full_name           VARCHAR(150) NOT NULL,
    id_type             VARCHAR(50),
    id_number_encrypted TEXT,
    id_number_masked    VARCHAR(50),
    licence_number      VARCHAR(60),
    licence_expiry      DATE,
    contact_encrypted   TEXT,
    contact_masked      VARCHAR(40),
    address_summary     TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. passengers
CREATE TABLE passengers (
    id                  SERIAL PRIMARY KEY,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    full_name           VARCHAR(150) NOT NULL,
    relation_or_role    VARCHAR(80),
    id_type             VARCHAR(50),
    id_number_encrypted TEXT,
    id_number_masked    VARCHAR(50),
    contact_encrypted   TEXT,
    remarks             TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. identity_documents
CREATE TABLE identity_documents (
    id                  SERIAL PRIMARY KEY,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    person_type         VARCHAR(20) NOT NULL CHECK (person_type IN ('DRIVER','PASSENGER')),
    person_id           INT,
    document_type       VARCHAR(60) NOT NULL,
    document_number     VARCHAR(80),
    holder_name         VARCHAR(120),
    document_number_encrypted TEXT,
    issuing_authority   VARCHAR(120),
    issue_date          DATE,
    expiry_date         DATE,
    file_path           TEXT,
    ocr_extracted_text  TEXT,
    ocr_fields_json     JSONB,
    verification_status VARCHAR(40) NOT NULL DEFAULT 'PENDING',
    remarks             TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. vehicle_documents
CREATE TABLE vehicle_documents (
    id                  SERIAL PRIMARY KEY,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    vehicle_id          INT NOT NULL REFERENCES vehicles(id),
    document_type       VARCHAR(60) NOT NULL,
    document_number     VARCHAR(80),
    issuing_authority   VARCHAR(120),
    issue_date          DATE,
    expiry_date         DATE,
    file_path           TEXT,
    ocr_extracted_text  TEXT,
    ocr_fields_json     JSONB,
    verification_status VARCHAR(40) NOT NULL DEFAULT 'PENDING',
    remarks             TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. document_verifications
CREATE TABLE document_verifications (
    id                  SERIAL PRIMARY KEY,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    doc_category        VARCHAR(20) NOT NULL CHECK (doc_category IN ('IDENTITY','VEHICLE')),
    doc_record_id       INT NOT NULL,
    previous_status     VARCHAR(40),
    status              VARCHAR(40) NOT NULL CHECK (status IN ('PENDING','VERIFIED','EXPIRED','MISSING','INCONSISTENT','REQUIRES_MANUAL_REVIEW')),
    method              VARCHAR(40) NOT NULL DEFAULT 'MANUAL_VISUAL_CHECK',
    external_api_used   BOOLEAN NOT NULL DEFAULT FALSE,
    remarks             TEXT,
    verified_by         INT NOT NULL REFERENCES users(id),
    verified_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13a. identity_verification_passes (signed Aadhaar-match QR passes)
CREATE TABLE identity_verification_passes (
    id                  SERIAL PRIMARY KEY,
    pass_code           VARCHAR(40) NOT NULL UNIQUE,
    document_id         INT NOT NULL REFERENCES identity_documents(id) ON DELETE CASCADE,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    person_type         VARCHAR(20) NOT NULL CHECK (person_type IN ('DRIVER','PASSENGER')),
    person_id           INT,
    person_name         VARCHAR(120) NOT NULL,
    aadhaar_masked      VARCHAR(30) NOT NULL,
    match_status        VARCHAR(20) NOT NULL DEFAULT 'MATCHED' CHECK (match_status IN ('MATCHED','MISMATCHED')),
    status              VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
    issued_by           INT NOT NULL REFERENCES users(id),
    issued_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at          TIMESTAMPTZ
);
CREATE INDEX idx_identity_passes_code ON identity_verification_passes(pass_code);
CREATE INDEX idx_identity_passes_doc ON identity_verification_passes(document_id);

-- 14. cash_inspections
CREATE TABLE cash_inspections (
    id                  SERIAL PRIMARY KEY,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    declared_amount     NUMERIC(14,2) NOT NULL DEFAULT 0,
    observed_amount     NUMERIC(14,2) NOT NULL DEFAULT 0,
    currency            VARCHAR(10) NOT NULL DEFAULT 'INR',
    purpose             TEXT,
    supporting_doc_ref  VARCHAR(120),
    threshold_flagged   BOOLEAN NOT NULL DEFAULT FALSE,
    remarks             TEXT,
    recorded_by         INT NOT NULL REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15. goods_inspections
CREATE TABLE goods_inspections (
    id                  SERIAL PRIMARY KEY,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    goods_category      VARCHAR(80) NOT NULL,
    description         TEXT NOT NULL,
    quantity            VARCHAR(60) NOT NULL,
    estimated_value     NUMERIC(14,2) DEFAULT 0,
    commercial_details  TEXT,
    purpose             TEXT,
    supporting_doc_ref  VARCHAR(120),
    remarks             TEXT,
    recorded_by         INT NOT NULL REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. prohibited_material_records
CREATE TABLE prohibited_material_records (
    id                  SERIAL PRIMARY KEY,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    category            VARCHAR(40) NOT NULL CHECK (category IN ('ILLEGAL_CASH','LIQUOR','DRUGS','WEAPONS','OTHER_PROHIBITED')),
    suspected_item      TEXT NOT NULL,
    quantity            VARCHAR(80),
    estimated_value     NUMERIC(14,2) DEFAULT 0,
    remarks             TEXT,
    review_note         TEXT DEFAULT 'Suspected item recorded for authorized legal examination only; not proof of violation.',
    recorded_by         INT NOT NULL REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 17. seizure_records
CREATE TABLE seizure_records (
    id                  SERIAL PRIMARY KEY,
    reference_no        VARCHAR(40) UNIQUE NOT NULL,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id),
    action_type         VARCHAR(40) NOT NULL CHECK (action_type IN ('DETAINED','SEIZED','REFERRED_FOR_EXAMINATION')),
    item_description    TEXT NOT NULL,
    quantity            VARCHAR(80),
    estimated_value     NUMERIC(14,2) DEFAULT 0,
    legal_procedure_ref VARCHAR(120),
    action_status       VARCHAR(40) NOT NULL DEFAULT 'PENDING_SUPERVISORY_APPROVAL',
    inspecting_officer  INT NOT NULL REFERENCES users(id),
    approved_by         INT REFERENCES users(id),
    approved_at         TIMESTAMPTZ,
    remarks             TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 18. violations
CREATE TABLE violations (
    id                  SERIAL PRIMARY KEY,
    reference_no        VARCHAR(40) UNIQUE NOT NULL,
    inspection_id       INT NOT NULL REFERENCES vehicle_inspections(id),
    check_post_id       INT NOT NULL REFERENCES check_posts(id),
    category            VARCHAR(60) NOT NULL,
    severity            VARCHAR(20) NOT NULL CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
    description         TEXT NOT NULL,
    source              VARCHAR(30) NOT NULL DEFAULT 'OFFICER_REPORTED',
    ai_note             TEXT,
    review_status       VARCHAR(30) NOT NULL DEFAULT 'REPORTED_FOR_REVIEW',
    case_status         VARCHAR(30) NOT NULL DEFAULT 'PENDING_REVIEW' CHECK (case_status IN ('PENDING_REVIEW','UNDER_REVIEW','CONFIRMED','RESOLVED','DISMISSED')),
    supervisory_remarks TEXT,
    reviewed_by         INT REFERENCES users(id),
    reviewed_at         TIMESTAMPTZ,
    reported_by         INT NOT NULL REFERENCES users(id),
    is_demo             BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_violations_case_status ON violations(case_status);

-- 19. incidents
CREATE TABLE incidents (
    id                  SERIAL PRIMARY KEY,
    incident_code       VARCHAR(40) UNIQUE NOT NULL,
    title               VARCHAR(200) NOT NULL,
    inspection_id       INT REFERENCES vehicle_inspections(id),
    violation_id        INT REFERENCES violations(id),
    check_post_id       INT NOT NULL REFERENCES check_posts(id),
    vehicle_reg         VARCHAR(30),
    category            VARCHAR(60) NOT NULL,
    severity            VARCHAR(20) NOT NULL DEFAULT 'MEDIUM',
    status              VARCHAR(30) NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','REPORTED','ACKNOWLEDGED','ASSIGNED','UNDER_INVESTIGATION','ACTION_TAKEN','PENDING_REVIEW','CLOSED')),
    description         TEXT NOT NULL,
    location_desc       TEXT,
    latitude            DOUBLE PRECISION,
    longitude           DOUBLE PRECISION,
    reported_by         INT NOT NULL REFERENCES users(id),
    assigned_to         INT REFERENCES users(id),
    acknowledged_at     TIMESTAMPTZ,
    closed_at           TIMESTAMPTZ,
    closure_notes       TEXT,
    is_demo             BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 20. incident_assignments
CREATE TABLE incident_assignments (
    id              SERIAL PRIMARY KEY,
    incident_id     INT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    assigned_to     INT NOT NULL REFERENCES users(id),
    assigned_by     INT NOT NULL REFERENCES users(id),
    notes           TEXT,
    assigned_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 21. incident_action_history
CREATE TABLE incident_action_history (
    id              SERIAL PRIMARY KEY,
    incident_id     INT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    actor_id        INT NOT NULL REFERENCES users(id),
    action_type     VARCHAR(50) NOT NULL,
    from_status     VARCHAR(30),
    to_status       VARCHAR(30),
    notes           TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 22. evidence_files
CREATE TABLE evidence_files (
    id              SERIAL PRIMARY KEY,
    reference_no    VARCHAR(40) UNIQUE NOT NULL,
    entity_type     VARCHAR(30) NOT NULL CHECK (entity_type IN ('INSPECTION','DOCUMENT','CASH_GOODS','SEIZURE','VIOLATION','INCIDENT')),
    entity_id       INT NOT NULL,
    inspection_id   INT REFERENCES vehicle_inspections(id),
    incident_id     INT REFERENCES incidents(id),
    evidence_type   VARCHAR(40) NOT NULL,
    original_name   VARCHAR(255) NOT NULL,
    stored_name     VARCHAR(255) UNIQUE NOT NULL,
    mime_type       VARCHAR(100) NOT NULL,
    size_bytes      BIGINT NOT NULL,
    sha256_hash     CHAR(64) NOT NULL,
    description     TEXT,
    is_locked       BOOLEAN NOT NULL DEFAULT TRUE,
    uploaded_by     INT NOT NULL REFERENCES users(id),
    uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 23. operational_updates
CREATE TABLE operational_updates (
    id              SERIAL PRIMARY KEY,
    check_post_id   INT NOT NULL REFERENCES check_posts(id),
    submitted_by    INT NOT NULL REFERENCES users(id),
    update_type     VARCHAR(40) NOT NULL,
    status_snapshot VARCHAR(30),
    message         TEXT NOT NULL,
    priority        VARCHAR(20) NOT NULL DEFAULT 'NORMAL',
    is_simulated    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 24. notifications
CREATE TABLE notifications (
    id              SERIAL PRIMARY KEY,
    user_id         INT REFERENCES users(id) ON DELETE CASCADE,
    target_role     VARCHAR(40),
    title           VARCHAR(200) NOT NULL,
    message         TEXT NOT NULL,
    severity        VARCHAR(20) NOT NULL DEFAULT 'INFO',
    category        VARCHAR(40) NOT NULL DEFAULT 'SYSTEM',
    entity_type     VARCHAR(30),
    entity_id       INT,
    is_read         BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 25. audit_logs
CREATE TABLE audit_logs (
    id              BIGSERIAL PRIMARY KEY,
    actor_id        INT REFERENCES users(id),
    actor_username  VARCHAR(80),
    actor_role      VARCHAR(40),
    action          VARCHAR(80) NOT NULL,
    entity_type     VARCHAR(50),
    entity_id       VARCHAR(60),
    details_json    JSONB,
    ip_address      VARCHAR(64),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 26. supervisory_approvals
CREATE TABLE supervisory_approvals (
    id              SERIAL PRIMARY KEY,
    entity_type     VARCHAR(30) NOT NULL CHECK (entity_type IN ('INCIDENT','SEIZURE','VIOLATION','CHECK_POST')),
    entity_id       INT NOT NULL,
    decision        VARCHAR(30) NOT NULL CHECK (decision IN ('APPROVED','RETURNED_FOR_REVIEW','REJECTED','ESCALATED')),
    remarks         TEXT NOT NULL,
    approved_by     INT NOT NULL REFERENCES users(id),
    approved_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Supporting tables
CREATE TABLE system_configs (
    key             VARCHAR(80) PRIMARY KEY,
    value           TEXT NOT NULL,
    description     TEXT,
    updated_by      INT REFERENCES users(id),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE messages (
    id              SERIAL PRIMARY KEY,
    sender_id       INT NOT NULL REFERENCES users(id),
    recipient_id    INT REFERENCES users(id),
    check_post_id   INT REFERENCES check_posts(id),
    channel         VARCHAR(40) NOT NULL DEFAULT 'COMMAND',
    body            TEXT NOT NULL,
    is_read         BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE backup_logs (
    id              SERIAL PRIMARY KEY,
    filename        VARCHAR(255) NOT NULL,
    size_bytes      BIGINT NOT NULL,
    sha256_hash     CHAR(64) NOT NULL,
    created_by      INT REFERENCES users(id),
    notes           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Append-only protection for audit_logs and inspection_history
CREATE OR REPLACE FUNCTION ecpms_block_mutation() RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION ecpms_block_mutation();

CREATE TRIGGER trg_inspection_history_immutable
BEFORE UPDATE OR DELETE ON inspection_history
FOR EACH ROW EXECUTE FUNCTION ecpms_block_mutation();

-- Centralized verification permissions (grant to ADMIN and SENIOR_OFFICER roles)
INSERT INTO permissions (code, module, description) VALUES
  ('inspections:verify', 'INSPECTIONS', 'Take up, verify, reject, flag, or add corrections to submitted inspections'),
  ('violations:review', 'VIOLATIONS', 'Record supervisory review, remarks, and case status for reported violations'),
  ('sync:manage', 'SYNCHRONIZATION', 'Inspect synchronization logs and retry failed synchronization jobs')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('inspections:verify','violations:review','sync:manage')
WHERE r.code IN ('ADMIN','SENIOR_OFFICER')
ON CONFLICT DO NOTHING;

-- Check Post Officers can register new check posts (creator is auto-assigned as Post In-Charge)
INSERT INTO permissions (code, module, description) VALUES
  ('checkposts:manage', 'CHECKPOSTS', 'Register and edit check posts and assignments')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'checkposts:manage'
WHERE r.code = 'CHECKPOST_OFFICER'
ON CONFLICT DO NOTHING;

-- Supabase API hardening for this prototype's custom Express authentication.
-- The browser's publishable key must not read or write operational records
-- directly. The Express server should connect using a server-side PostgreSQL
-- connection and continue to enforce its existing JWT/RBAC checks.
DO $$
DECLARE
    table_row RECORD;
    sequence_row RECORD;
BEGIN
    FOR table_row IN
        SELECT tablename
        FROM pg_tables
        WHERE schemaname = 'public'
          AND tableowner = current_user
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_row.tablename);
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', table_row.tablename);
    END LOOP;

    -- Skip extension-owned sequences for the same reason as extension tables.
    FOR sequence_row IN
        SELECT c.relname AS sequencename
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'S'
          AND pg_get_userbyid(c.relowner) = current_user
    LOOP
        EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM anon, authenticated', sequence_row.sequencename);
    END LOOP;
END;
$$;
