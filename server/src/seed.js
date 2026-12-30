const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');
const { SCHEMA_SQL } = require('./schema');
const { initDb, getDb, withTransaction, backfillCentralData } = require('./db');
const { hashPassword, encryptField, maskValue, sha256File } = require('./security');

function createSampleEvidenceFile(storedName, content) {
  const fullPath = path.join(config.uploadDir, storedName);
  if (!fs.existsSync(config.uploadDir)) {
    fs.mkdirSync(config.uploadDir, { recursive: true });
  }
  fs.writeFileSync(fullPath, content, 'utf8');
  return {
    sizeBytes: fs.statSync(fullPath).size,
    sha256: sha256File(fullPath),
  };
}

function dateDaysAgo(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

function isoDaysAgo(daysAgo, hour = 10, min = 30) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, min, 0, 0);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function ensureOfficerRoster(db) {
  const rOfficer = db.prepare("SELECT id FROM roles WHERE code = 'CHECKPOST_OFFICER'").get()?.id;
  if (!rOfficer) return;

  const rSenior = db.prepare("SELECT id FROM roles WHERE code = 'SENIOR_OFFICER'").get()?.id;
  const rAdmin = db.prepare("SELECT id FROM roles WHERE code = 'ADMIN'").get()?.id;

  db.prepare("UPDATE users SET full_name = 'Ramesh Kulkarni' WHERE username = 'admin'").run();
  db.prepare("UPDATE users SET full_name = 'Dr. Ananya Rao, IPS' WHERE username = 'sp.shivamogga'").run();
  db.prepare("UPDATE users SET full_name = 'Prakash Gowda' WHERE username = 'dysp.sagar'").run();
  const rSeniorForSync = db.prepare("SELECT id FROM roles WHERE code = 'SENIOR_OFFICER'").get()?.id;
  const smgStationForSync = db.prepare("SELECT id FROM police_stations WHERE code = 'SMG-CITY'").get()?.id;
  if (rSeniorForSync && smgStationForSync) {
    const existing = db.prepare("SELECT id FROM users WHERE username = 'senior.arjun'").get();
    if (existing) {
      db.prepare("UPDATE users SET full_name = ?, badge_number = ?, rank_title = ?, phone_encrypted = ?, phone_masked = ?, role_id = ?, police_station_id = ?, is_active = 1, is_demo = 1 WHERE id = ?")
        .run('Arjun Kumar', 'KA-SP-208', 'Senior Police Officer (Test)', encryptField('9845000012'), maskValue('9845000012', 4), rSeniorForSync, smgStationForSync, existing.id);
    } else {
      db.prepare(`INSERT INTO users (username, email, full_name, badge_number, rank_title, phone_encrypted, phone_masked, password_hash, role_id, police_station_id, is_active, is_demo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`)
        .run('senior.arjun', 'senior.arjun.test@ecpms.local', 'Arjun Kumar', 'KA-SP-208', 'Senior Police Officer (Test)', encryptField('9845000012'), maskValue('9845000012', 4), hashPassword('Senior@2026'), rSeniorForSync, smgStationForSync);
    }
  }

  const roster = [
    ['officer.tunga', 'Aarav Kulkarni', 'KA-SI-311', 'Sub-Inspector of Police', '9845000101', 'SMG-CITY', 'CP-SMG-01', 'POST_INCHARGE', 'MORNING'],
    ['officer.sagar', 'Meera Joshi', 'KA-PSI-312', 'Police Sub-Inspector', '9845000102', 'SMG-SGR', 'CP-SGR-04', 'POST_INCHARGE', 'MORNING'],
    ['officer.bhadravathi', 'Rohan Shetty', 'KA-ASI-313', 'Assistant Sub-Inspector', '9845000103', 'SMG-BDV', 'CP-SMG-02', 'POST_INCHARGE', 'MORNING'],
    ['officer.shivamogga', 'Nikhil Desai', 'KA-SI-314', 'Sub-Inspector of Police', '9845000104', 'SMG-CITY', 'CP-SMG-03', 'INSPECTING_OFFICER', 'EVENING'],
    ['officer.agumbe', 'Priya Hegde', 'KA-PSI-315', 'Police Sub-Inspector', '9845000105', 'SMG-TTH', 'CP-TTH-05', 'POST_INCHARGE', 'MORNING'],
    ['officer.shikaripura', 'Sagar Patil', 'KA-ASI-316', 'Assistant Sub-Inspector', '9845000106', 'SMG-SKP', 'CP-SKP-06', 'POST_INCHARGE', 'ROTATING'],
    ['officer.soraba', 'Kavya Rao', 'KA-SI-317', 'Sub-Inspector of Police', '9845000107', 'SMG-SRB', 'CP-SRB-07', 'POST_INCHARGE', 'EVENING'],
    ['officer.hosanagara', 'Manish Gowda', 'KA-PSI-318', 'Police Sub-Inspector', '9845000108', 'SMG-HSN', 'CP-HSN-08', 'POST_INCHARGE', 'NIGHT'],
    ['officer.channagiri', 'Divya Nayak', 'KA-ASI-319', 'Assistant Sub-Inspector', '9845000109', 'SMG-BDV', 'CP-BDV-09', 'INSPECTING_OFFICER', 'EVENING'],
    ['officer.harige', 'Akash Naik', 'KA-SI-320', 'Sub-Inspector of Police', '9845000110', 'SMG-CITY', 'CP-SMG-10', 'INSPECTING_OFFICER', 'ROTATING'],
  ];

  const insertUser = db.prepare(`
    INSERT INTO users
      (username, email, full_name, badge_number, rank_title, phone_encrypted, phone_masked, password_hash, role_id, police_station_id, is_active, is_demo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)
  `);

  for (let index = 0; index < roster.length; index += 1) {
    const [username, fullName, badge, rank, phone, stationCode, cpCode, assignmentRole, shift] = roster[index];
    const station = db.prepare('SELECT id FROM police_stations WHERE code = ?').get(stationCode);
    if (!station) continue;

    let user = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (user) {
      db.prepare('UPDATE users SET full_name = ?, badge_number = ?, rank_title = ?, phone_encrypted = ?, phone_masked = ?, is_active = 1, is_demo = 1 WHERE id = ?')
        .run(fullName, badge, rank, encryptField(phone), maskValue(phone, 4), user.id);
    } else {
      user = {
        id: Number(insertUser.run(
          username,
          `${username}.test@ecpms.local`,
          fullName,
          badge,
          rank,
          encryptField(phone),
          maskValue(phone, 4),
          hashPassword('Officer@2026'),
          rOfficer,
          station.id
        ).lastInsertRowid),
      };
    }

    const cp = db.prepare('SELECT id FROM check_posts WHERE code = ?').get(cpCode);
    if (!cp) continue;
    const activeAssignment = db.prepare('SELECT id FROM officer_assignments WHERE check_post_id = ? AND user_id = ? AND is_active = 1').get(cp.id, user.id);
    if (!activeAssignment) {
      db.prepare(`
        INSERT INTO officer_assignments (check_post_id, user_id, assignment_role, shift, is_active, assigned_by)
        VALUES (?, ?, ?, ?, 1, ?)
      `).run(cp.id, user.id, assignmentRole, shift, rSenior || rAdmin || null);
    }
  }
}

function seed({ force = false }) {
  initDb();
  const db = getDb();

  const existingUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (existingUsers > 0 && !force) {
    ensureOfficerRoster(db);
    console.log('[SEED] Existing database synchronized with the 10 test officer roster.');
    return false;
  }

  console.log('[SEED] Populating ECPMS Shivamogga DEMO dataset...');

  withTransaction(() => {
    if (force) {
      // Append-only tables enforce immutability via triggers; temporarily lift them for a clean re-seed.
      db.exec('DROP TRIGGER IF EXISTS trg_audit_logs_no_update;');
      db.exec('DROP TRIGGER IF EXISTS trg_audit_logs_no_delete;');
      db.exec('DROP TRIGGER IF EXISTS trg_inspection_history_no_update;');
      db.exec('DROP TRIGGER IF EXISTS trg_inspection_history_no_delete;');
      const tables = [
        'backup_logs','messages','system_configs','supervisory_approvals','audit_logs',
        'notifications','operational_updates','evidence_files','incident_action_history',
        'incident_assignments','incidents','violations','seizure_records',
        'prohibited_material_records','goods_inspections','cash_inspections',
        'document_verifications','identity_verification_passes','vehicle_documents','identity_documents',
        'passengers','drivers','inspection_history','synchronization_logs',
        'vehicle_inspections','vehicles','officer_assignments',
        'check_posts','user_sessions','users','police_stations','role_permissions',
        'permissions','roles',
      ];
      for (const t of tables) {
        db.exec(`DELETE FROM ${t};`);
      }
      db.exec('DELETE FROM sqlite_sequence;');
      db.exec(SCHEMA_SQL);
    }

    // 1. Roles
    const insertRole = db.prepare(
      'INSERT INTO roles (code, name, description) VALUES (?, ?, ?)'
    );
    const rAdmin = Number(
      insertRole.run('ADMIN', 'System Administrator', 'Full system administration, users, roles, audit logs, and backups').lastInsertRowid
    );
    const rSenior = Number(
      insertRole.run('SENIOR_OFFICER', 'Senior Police Officer', 'District command dashboard, GIS oversight, incident assignment, approvals, analytics').lastInsertRowid
    );
    const rOfficer = Number(
      insertRole.run('CHECKPOST_OFFICER', 'Check Post Officer', 'Assigned check post inspections, verification, cash/goods logging, incident reporting').lastInsertRowid
    );

    // 2. Permissions
    const permDefs = [
      ['users:manage', 'ADMIN', 'Create, edit, deactivate user accounts'],
      ['roles:manage', 'ADMIN', 'Manage role definitions and permission matrix'],
      ['config:manage', 'ADMIN', 'Modify system configuration parameters'],
      ['audit:read', 'ADMIN', 'View system audit logs'],
      ['backup:manage', 'ADMIN', 'Create and verify database backups'],
      ['stations:manage', 'STATIONS', 'Create and update police stations'],
      ['checkposts:read', 'CHECKPOSTS', 'View check posts and GIS map'],
      ['checkposts:manage', 'CHECKPOSTS', 'Register and edit check posts and assignments'],
      ['checkposts:status', 'CHECKPOSTS', 'Update assigned check post operational status'],
      ['inspections:read', 'INSPECTIONS', 'View vehicle inspections within scope'],
      ['inspections:create', 'INSPECTIONS', 'Record vehicle inspections'],
      ['inspections:update', 'INSPECTIONS', 'Update inspection records'],
      ['inspections:verify', 'INSPECTIONS', 'Take up, verify, reject, flag, or add corrections to submitted inspections'],
      ['sync:manage', 'SYNCHRONIZATION', 'Inspect synchronization logs and retry failed synchronization jobs'],
      ['persons:read', 'PERSONS', 'View driver and passenger records'],
      ['persons:write', 'PERSONS', 'Record driver and passenger details'],
      ['documents:verify', 'DOCUMENTS', 'Upload and manually verify documents'],
      ['cashgoods:manage', 'CASH_GOODS', 'Record cash, goods, prohibited materials, and detentions'],
      ['seizures:approve', 'CASH_GOODS', 'Approve detention/seizure referrals'],
      ['violations:read', 'VIOLATIONS', 'View reported suspected violations across all check posts'],
      ['violations:create', 'VIOLATIONS', 'Report suspected violations'],
      ['violations:review', 'VIOLATIONS', 'Record supervisory review, remarks, and case status for reported violations'],
      ['incidents:read', 'INCIDENTS', 'View incidents within authorized scope'],
      ['incidents:create', 'INCIDENTS', 'Create digital incident reports'],
      ['incidents:assign', 'INCIDENTS', 'Assign incidents to designated officers'],
      ['incidents:update', 'INCIDENTS', 'Update incident investigation status & history'],
      ['incidents:approve', 'INCIDENTS', 'Record supervisory approvals and close cases'],
      ['evidence:upload', 'EVIDENCE', 'Upload protected evidence files'],
      ['evidence:read', 'EVIDENCE', 'View/download authorized evidence files'],
      ['monitoring:read', 'MONITORING', 'View live monitoring & operational updates'],
      ['monitoring:write', 'MONITORING', 'Submit operational updates and messages'],
      ['reports:read', 'REPORTS', 'View dashboards and analytical reports'],
      ['reports:export', 'REPORTS', 'Export analytical reports (CSV/JSON)'],
      ['pii:full', 'PRIVACY', 'View unmasked sensitive personal identification fields'],
    ];

    const insertPerm = db.prepare(
      'INSERT INTO permissions (code, module, description) VALUES (?, ?, ?)'
    );
    const permIds = {};
    for (const [code, mod, desc] of permDefs) {
      permIds[code] = Number(insertPerm.run(code, mod, desc).lastInsertRowid);
    }

    const insertRP = db.prepare(
      'INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)'
    );
    // Admin gets all permissions
    for (const pId of Object.values(permIds)) {
      insertRP.run(rAdmin, pId);
    }
    // Senior Officer permissions
    const seniorPerms = [
      'stations:manage','checkposts:read','checkposts:manage','checkposts:status',
      'inspections:read','inspections:update','inspections:verify','sync:manage','persons:read','documents:verify',
      'cashgoods:manage','seizures:approve','violations:read','violations:create','violations:review',
      'incidents:read','incidents:create','incidents:assign','incidents:update','incidents:approve',
      'evidence:read','evidence:upload','monitoring:read','monitoring:write',
      'reports:read','reports:export','pii:full',
    ];
    for (const code of seniorPerms) insertRP.run(rSenior, permIds[code]);

    // Check Post Officer permissions
    const officerPerms = [
      'checkposts:read','checkposts:manage','checkposts:status','inspections:read','inspections:create','inspections:update',
      'persons:read','persons:write','documents:verify','cashgoods:manage',
      'violations:read','violations:create','incidents:read','incidents:create','incidents:update',
      'evidence:upload','evidence:read','monitoring:read','monitoring:write','reports:read',
    ];
    for (const code of officerPerms) insertRP.run(rOfficer, permIds[code]);

    // 3. Police Stations (Shivamogga District - Sample Demo Records)
    const insertStation = db.prepare(
      `INSERT INTO police_stations (code, name, taluk, sub_division, jurisdiction, contact_number, latitude, longitude, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );
    const psData = [
      ['SMG-CITY', 'Shivamogga City Control Police Station (Sample)', 'Shivamogga', 'Shivamogga Urban', 'Shivamogga city limits and ring road approaches', '08182-220100', 13.9299, 75.5681],
      ['SMG-BDV', 'Bhadravathi Town Police Station (Sample)', 'Bhadravathi', 'Bhadravathi', 'Bhadravathi urban and NH-69 industrial corridor', '08282-266100', 13.8485, 75.7021],
      ['SMG-SGR', 'Sagar Town Police Station (Sample)', 'Sagar', 'Sagar', 'Sagar taluk, Jog corridor and western approach roads', '08183-226100', 14.1670, 75.0290],
      ['SMG-TTH', 'Thirthahalli Police Station (Sample)', 'Thirthahalli', 'Thirthahalli', 'Thirthahalli taluk and Malnad/Agumbe highway stretch', '08181-228100', 13.6889, 75.2454],
      ['SMG-SKP', 'Shikaripura Police Station (Sample)', 'Shikaripura', 'Shikaripura', 'Shikaripura town and northern district border links', '08187-222100', 14.2708, 75.3510],
      ['SMG-SRB', 'Soraba Police Station (Sample)', 'Soraba', 'Sagar', 'Soraba taluk and Uttara Kannada/Haveri connecting roads', '08184-272100', 14.3820, 75.0956],
      ['SMG-HSN', 'Hosanagara Police Station (Sample)', 'Hosanagara', 'Thirthahalli', 'Hosanagara ghat corridors and rural connectors', '08185-221100', 13.9167, 75.0667],
    ];
    const stationIds = {};
    for (const row of psData) {
      stationIds[row[0]] = Number(insertStation.run(...row).lastInsertRowid);
    }

    // 4. Users (Demo Credentials documented clearly on Login Screen)
    const insertUser = db.prepare(
      `INSERT INTO users
       (username, email, full_name, badge_number, rank_title, phone_encrypted, phone_masked, password_hash, role_id, police_station_id, is_active, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`
    );
    const uAdmin = Number(
      insertUser.run(
        'admin',
        'admin.demo@ecpms-shivamogga.local',
        'Ramesh Kulkarni',
        'KA-ADM-001',
        'System Administrator',
        encryptField('9845000001'),
        maskValue('9845000001', 4),
        hashPassword('Admin@2026'),
        rAdmin,
        stationIds['SMG-CITY']
      ).lastInsertRowid
    );
    const uSp = Number(
      insertUser.run(
        'sp.shivamogga',
        'sp.demo@ecpms-shivamogga.local',
        'Dr. Ananya Rao, IPS',
        'KA-IPS-104',
        'Superintendent of Police (Supervisory)',
        encryptField('9845000010'),
        maskValue('9845000010', 4),
        hashPassword('Senior@2026'),
        rSenior,
        stationIds['SMG-CITY']
      ).lastInsertRowid
    );
    const uDysp = Number(
      insertUser.run(
        'dysp.sagar',
        'dysp.sagar.demo@ecpms-shivamogga.local',
        'Prakash Gowda',
        'KA-DYSP-207',
        'Deputy Superintendent of Police',
        encryptField('9845000011'),
        maskValue('9845000011', 4),
        hashPassword('Senior@2026'),
        rSenior,
        stationIds['SMG-SGR']
      ).lastInsertRowid
    );
    const uSeniorNew = Number(
      insertUser.run(
        'senior.arjun',
        'senior.arjun.test@ecpms.local',
        'Arjun Kumar',
        'KA-SP-208',
        'Senior Police Officer (Test)',
        encryptField('9845000012'),
        maskValue('9845000012', 4),
        hashPassword('Senior@2026'),
        rSenior,
        stationIds['SMG-CITY']
      ).lastInsertRowid
    );
    const uOff1 = Number(
      insertUser.run(
        'officer.tunga',
        'officer.tunga.demo@ecpms-shivamogga.local',
        'Aarav Kulkarni',
        'KA-SI-311',
        'Sub-Inspector of Police',
        encryptField('9845000101'),
        maskValue('9845000101', 4),
        hashPassword('Officer@2026'),
        rOfficer,
        stationIds['SMG-CITY']
      ).lastInsertRowid
    );
    const uOff2 = Number(
      insertUser.run(
        'officer.sagar',
        'officer.sagar.demo@ecpms-shivamogga.local',
        'Meera Joshi',
        'KA-PSI-312',
        'Police Sub-Inspector',
        encryptField('9845000102'),
        maskValue('9845000102', 4),
        hashPassword('Officer@2026'),
        rOfficer,
        stationIds['SMG-SGR']
      ).lastInsertRowid
    );
    const uOff3 = Number(
      insertUser.run(
        'officer.bhadravathi',
        'officer.bdv.demo@ecpms-shivamogga.local',
        'Rohan Shetty',
        'KA-ASI-313',
        'Assistant Sub-Inspector',
        encryptField('9845000103'),
        maskValue('9845000103', 4),
        hashPassword('Officer@2026'),
        rOfficer,
        stationIds['SMG-BDV']
      ).lastInsertRowid
    );

    // 5. Check Posts (Clearly labelled SAMPLE locations across Shivamogga District)
    const insertCp = db.prepare(
      `INSERT INTO check_posts
       (code, name, category, importance_level, location_desc, taluk, jurisdiction, latitude, longitude, police_station_id, operational_status, shift_timing, remarks, is_sample_coords, is_demo, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)`
    );
    const cpDefs = [
      ['CP-SMG-01', 'Tunga Bridge Approach Check Post (Sample)', 'URBAN_ENTRY', 'HIGH', 'Near Tunga Bridge Approach Road, Shivamogga', 'Shivamogga', 'Shivamogga Urban East', 13.9245, 75.5678, stationIds['SMG-CITY'], 'ACTIVE', '24x7 (3 Shifts)', 'Sample demonstration coordinates — not official location.'],
      ['CP-SMG-02', 'Bhadravathi NH-69 Corridor Post (Sample)', 'HIGHWAY_MAJOR', 'HIGH', 'NH-69 Bypass Junction near Bhadravathi', 'Bhadravathi', 'Bhadravathi Sub-Division', 13.8542, 75.6915, stationIds['SMG-BDV'], 'BUSY', '24x7 (3 Shifts)', 'High commercial freight volume. Sample location.'],
      ['CP-SMG-03', 'Gajanur Dam Road Post (Sample)', 'RURAL_CONNECTOR', 'MEDIUM', 'Thirthahalli Highway near Gajanur', 'Shivamogga', 'Shivamogga Rural', 13.8510, 75.5120, stationIds['SMG-CITY'], 'ACTIVE', '06:00–22:00', 'Sample demonstration coordinates.'],
      ['CP-SGR-04', 'Sagar Jog Corridor Post (Sample)', 'INTER_DISTRICT_BORDER', 'HIGH', 'NH-206/69 West Approach, Sagar', 'Sagar', 'Sagar Sub-Division', 14.1785, 74.9910, stationIds['SMG-SGR'], 'ACTIVE', '24x7 (3 Shifts)', 'Monitors Uttara Kannada approach. Sample location.'],
      ['CP-TTH-05', 'Agumbe Ghat Approach Post (Sample)', 'INTER_DISTRICT_BORDER', 'HIGH', 'SH-1 / NH-169A Approach, Thirthahalli', 'Thirthahalli', 'Thirthahalli Sub-Division', 13.6625, 75.2090, stationIds['SMG-TTH'], 'ACTIVE', '24x7 (3 Shifts)', 'Udupi border connector. Sample location.'],
      ['CP-SKP-06', 'Shikaripura–Shiralkoppa Border Post (Sample)', 'INTER_DISTRICT_BORDER', 'MEDIUM', 'Northern connector near Shikaripura', 'Shikaripura', 'Shikaripura Sub-Division', 14.2940, 75.3420, stationIds['SMG-SKP'], 'LOW_STAFF', '24x7 (2 Shifts)', 'Haveri district approach. Sample location.'],
      ['CP-SRB-07', 'Soraba North Entry Post (Sample)', 'INTER_DISTRICT_BORDER', 'MEDIUM', 'SH-62 Approach, Soraba', 'Soraba', 'Sagar Sub-Division', 14.4050, 75.0840, stationIds['SMG-SRB'], 'ACTIVE', '06:00–22:00', 'Sample demonstration coordinates.'],
      ['CP-HSN-08', 'Hosanagara Ghat Junction Post (Sample)', 'SENSITIVE_ZONE', 'HIGH', 'Hosanagara–Nagara Road Junction', 'Hosanagara', 'Thirthahalli Sub-Division', 13.9020, 75.0540, stationIds['SMG-HSN'], 'ACTIVE', '24x7 (3 Shifts)', 'Ghat connector monitoring. Sample location.'],
      ['CP-BDV-09', 'Channagiri Connector Post (Sample)', 'INTER_DISTRICT_BORDER', 'MEDIUM', 'East Connector near Bhadravathi', 'Bhadravathi', 'Bhadravathi Sub-Division', 13.8615, 75.7740, stationIds['SMG-BDV'], 'ACTIVE', '06:00–22:00', 'Davanagere corridor. Sample location.'],
      ['CP-SMG-10', 'Harige Industrial Bypass Post (Sample)', 'URBAN_ENTRY', 'STANDARD', 'Outer Ring Approach, Shivamogga South', 'Shivamogga', 'Shivamogga Urban', 13.9490, 75.5980, stationIds['SMG-CITY'], 'TEMPORARILY_CLOSED', 'Maintenance Pause', 'Demo post showing non-active status.'],
    ];
    const cpIds = {};
    for (const row of cpDefs) {
      cpIds[row[0]] = Number(insertCp.run(...row, uSp).lastInsertRowid);
    }

    // 6. Officer Assignments
    const insertAssign = db.prepare(
      `INSERT INTO officer_assignments (check_post_id, user_id, assignment_role, shift, is_active, assigned_by)
       VALUES (?, ?, ?, ?, 1, ?)`
    );
    insertAssign.run(cpIds['CP-SMG-01'], uOff1, 'POST_INCHARGE', 'MORNING', uSp);
    insertAssign.run(cpIds['CP-SMG-03'], uOff1, 'SUPPORT_OFFICER', 'EVENING', uSp);
    insertAssign.run(cpIds['CP-SGR-04'], uOff2, 'POST_INCHARGE', 'MORNING', uSp);
    insertAssign.run(cpIds['CP-SRB-07'], uOff2, 'SUPPORT_OFFICER', 'NIGHT', uSp);
    insertAssign.run(cpIds['CP-SMG-02'], uOff3, 'POST_INCHARGE', 'MORNING', uSp);
    insertAssign.run(cpIds['CP-BDV-09'], uOff3, 'SUPPORT_OFFICER', 'EVENING', uSp);

    // 7. Vehicles
    const insertVeh = db.prepare(
      `INSERT INTO vehicles (registration_number, vehicle_type, make, model, color, chassis_suffix, owner_name, registered_state, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );
    const vehDefs = [
      ['KA-14-M-4821', 'SUV', 'Toyota', 'Innova Crysta', 'White', '4821X', 'Demo Transport Pvt Ltd', 'KA'],
      ['KA-14-C-7710', 'LCV', 'Tata', 'Ace Gold', 'Silver', '7710A', 'Malnad Traders (Demo)', 'KA'],
      ['KA-17-AB-3390', 'Car', 'Maruti Suzuki', 'Dzire', 'Grey', '3390K', 'Suresh Demo', 'KA'],
      ['KA-14-E-2091', 'Two-Wheeler', 'Honda', 'Activa 6G', 'Blue', '2091M', 'Vinay Demo', 'KA'],
      ['KA-20-D-8842', 'Truck', 'Ashok Leyland', 'Ecomet', 'Yellow', '8842T', 'Coastal Cargo (Demo)', 'KA'],
      ['KA-14-G-1156', 'SUV', 'Mahindra', 'Scorpio-N', 'Black', '1156B', 'Nagaraj Demo', 'KA'],
      ['KA-01-MG-9012', 'Car', 'Hyundai', 'Creta', 'White', '9012H', 'Metro Leasing (Demo)', 'KA'],
      ['KA-15-B-4405', 'Bus', 'Volvo', 'B8R', 'White/Blue', '4405V', 'Sahyadri Travels (Demo)', 'KA'],
      ['KA-14-A-6103', 'Auto', 'Bajaj', 'RE Compact', 'Green/Yellow', '6103R', 'Shankar Demo', 'KA'],
      ['KA-27-Z-5518', 'LCV', 'Mahindra', 'Bolero Pik-Up', 'White', '5518P', 'Agro Supply (Demo)', 'KA'],
      ['MH-12-PQ-7284', 'SUV', 'Toyota', 'Fortuner', 'Silver', '7284F', 'Interstate Fleet (Demo)', 'MH'],
      ['KA-14-N-3029', 'Car', 'Honda', 'City', 'Red', '3029C', 'Deepak Demo', 'KA'],
      ['KA-30-C-6612', 'Truck', 'Tata', '407', 'Brown', '6612L', 'Karwar Freight (Demo)', 'KA'],
      ['KA-14-K-9934', 'Two-Wheeler', 'TVS', 'Jupiter', 'Grey', '9934J', 'Ravi Demo', 'KA'],
    ];
    const vehIds = {};
    for (const v of vehDefs) {
      vehIds[v[0]] = Number(insertVeh.run(...v).lastInsertRowid);
    }

    // 8. Vehicle Inspections (22 realistic records across 7 days)
    const insertInsp = db.prepare(
      `INSERT INTO vehicle_inspections
       (reference_no, vehicle_id, check_post_id, inspecting_officer_id, inspection_date, inspection_time, inspected_at, purpose_of_travel, origin_location, destination, passenger_count, observations, observation_category, status, possible_duplicate, duplicate_of_id, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );

    const inspSpecs = [
      ['INSP-2026-0001', 'KA-14-M-4821', 'CP-SMG-01', uOff1, 0, '09:15', 'Business travel', 'Bhadravathi', 'Shivamogga', 3, 'Declared ₹1,80,000 cash for showroom settlement; supporting bank slip incomplete.', 'CASH_OBSERVATION', 'FLAGGED_FOR_REVIEW', 0, null],
      ['INSP-2026-0002', 'KA-14-C-7710', 'CP-SMG-02', uOff3, 0, '10:05', 'Commercial goods delivery', 'Channagiri', 'Bhadravathi', 1, '45 unmarked cartons containing textile kits and printed flyers without complete GST invoice.', 'GOODS_CAMPAIGN_MATERIAL', 'FLAGGED_FOR_REVIEW', 0, null],
      ['INSP-2026-0003', 'KA-20-D-8842', 'CP-SGR-04', uOff2, 0, '11:20', 'Freight transit', 'Karwar', 'Shivamogga', 2, 'Suspected sealed liquor cartons stored behind grocery crates; referred for excise inspection.', 'LIQUOR_PROHIBITED_CHECK', 'FLAGGED_FOR_REVIEW', 0, null],
      ['INSP-2026-0004', 'KA-17-AB-3390', 'CP-SMG-01', uOff1, 0, '12:40', 'Family visit', 'Davanagere', 'Sagar', 4, 'Routine inspection completed. Documents checked visually.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0005', 'KA-14-E-2091', 'CP-SMG-03', uOff1, 0, '13:10', 'Local commute', 'Gajanur', 'Shivamogga', 1, 'Insurance certificate appears expired. Officer requested manual verification.', 'DOCUMENT_IRREGULARITY', 'DRAFT', 0, null],
      ['INSP-2026-0006', 'KA-14-M-4821', 'CP-SMG-01', uOff1, 0, '14:22', 'Return trip', 'Shivamogga', 'Bhadravathi', 2, 'Same SUV spotted returning through Tunga Bridge check post.', 'BEHAVIOR_ROUTE_NOTE', 'DRAFT', 1, 1],
      ['INSP-2026-0007', 'KA-01-MG-9012', 'CP-TTH-05', uOff2, 1, '22:45', 'Official meeting', 'Udupi', 'Shivamogga', 2, 'Late-night transit carrying ₹75,000 cash; invoice partially matching.', 'CASH_OBSERVATION', 'FLAGGED_FOR_REVIEW', 0, null],
      ['INSP-2026-0008', 'KA-14-G-1156', 'CP-SKP-06', uOff1, 1, '16:15', 'Private travel', 'Haveri', 'Shikaripura', 3, 'All documents verified manually; no prohibited material noticed.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0009', 'KA-15-B-4405', 'CP-SGR-04', uOff2, 1, '08:30', 'Passenger service', 'Sagar', 'Bengaluru', 28, 'Routine passenger bus check. Luggage bay inspected.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0010', 'MH-12-PQ-7284', 'CP-HSN-08', uOff2, 2, '23:10', 'Interstate transit', 'Mangaluru', 'Shivamogga', 3, 'Out-of-state SUV carrying ₹2,40,000 cash; driver stated real-estate advance without bank receipt.', 'CASH_OBSERVATION', 'FLAGGED_FOR_REVIEW', 0, null],
      ['INSP-2026-0011', 'KA-27-Z-5518', 'CP-BDV-09', uOff3, 2, '15:00', 'Agricultural supply', 'Channagiri', 'Tarikere', 1, 'Routine goods check — fertilizers and seeds with valid invoice.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0012', 'KA-14-A-6103', 'CP-SMG-01', uOff1, 2, '11:45', 'Local passenger drop', 'Shivamogga', 'Harige', 2, 'RC photocopy mismatched color note; marked for manual review.', 'DOCUMENT_IRREGULARITY', 'UNDER_VERIFICATION', 0, null],
      ['INSP-2026-0013', 'KA-30-C-6612', 'CP-SRB-07', uOff2, 3, '19:30', 'Commercial transport', 'Sirsi', 'Soraba', 2, 'Mixed commercial parcels checked; 6 boxes lacked consignor label.', 'GOODS_CAMPAIGN_MATERIAL', 'FLAGGED_FOR_REVIEW', 0, null],
      ['INSP-2026-0014', 'KA-14-N-3029', 'CP-SMG-02', uOff3, 3, '14:05', 'Medical appointment', 'Bhadravathi', 'Shivamogga', 2, 'Routine clear inspection.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0015', 'KA-14-K-9934', 'CP-SMG-03', uOff1, 3, '17:50', 'Local errand', 'Shivamogga', 'Gajanur', 1, 'Routine clear.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0016', 'KA-14-C-7710', 'CP-SMG-01', uOff1, 4, '09:50', 'Commercial delivery', 'Bhadravathi', 'Sagar', 2, 'Cross-post repeat movement noted.', 'GOODS_CAMPAIGN_MATERIAL', 'SUBMITTED', 0, null],
      ['INSP-2026-0017', 'KA-17-AB-3390', 'CP-BDV-09', uOff3, 4, '16:40', 'Personal travel', 'Bhadravathi', 'Davanagere', 3, 'Routine clear.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0018', 'KA-20-D-8842', 'CP-TTH-05', uOff2, 5, '04:15', 'Night freight', 'Mangaluru', 'Thirthahalli', 2, 'Routine freight pass; sealed container verified via manifest.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0019', 'KA-14-G-1156', 'CP-SGR-04', uOff2, 5, '13:20', 'Business trip', 'Sagar', 'Shivamogga', 2, 'Routine clear.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0020', 'KA-14-M-4821', 'CP-SKP-06', uOff1, 6, '10:30', 'Election logistics check', 'Shikaripura', 'Shivamogga', 3, 'Routine clear check; earlier sighting noted.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
      ['INSP-2026-0021', 'KA-01-MG-9012', 'CP-SMG-02', uOff3, 6, '18:05', 'Office travel', 'Bengaluru', 'Shivamogga', 2, 'Routine clear.', 'ROUTINE_CLEAR', 'SUBMITTED', 0, null],
      ['INSP-2026-0022', 'KA-14-N-3029', 'CP-HSN-08', uOff2, 1, '12:00', 'Personal visit', 'Hosanagara', 'Shivamogga', 3, 'Routine clear.', 'ROUTINE_CLEAR', 'VERIFIED', 0, null],
    ];

    const inspIds = {};
    const inspMeta = {};
    for (const s of inspSpecs) {
      const [ref, reg, cpCode, offId, daysAgo, timeStr, purpose, orig, dest, pCount, obs, cat, status, dup, dupOf] = s;
      const dStr = dateDaysAgo(daysAgo);
      const [hh, mm] = timeStr.split(':').map(Number);
      const resolvedDupOf = dupOf ? inspIds['INSP-2026-0001'] || null : null;
      inspIds[ref] = Number(
        insertInsp.run(
          ref, vehIds[reg], cpIds[cpCode], offId, dStr, timeStr, isoDaysAgo(daysAgo, hh, mm),
          purpose, orig, dest, pCount, obs, cat, status, dup, resolvedDupOf
        ).lastInsertRowid
      );
      inspMeta[ref] = { id: inspIds[ref], daysAgo, hh, mm, status, offId };
    }

    // Verification metadata for seeded inspections (draft -> submitted -> under verification -> verified workflow)
    const updateInspVerification = db.prepare(`
      UPDATE vehicle_inspections
      SET verification_remarks = ?, submitted_at = ?, verified_at = ?, verified_by = ?, updated_at = ?
      WHERE id = ?
    `);
    for (const ref of Object.keys(inspMeta)) {
      const m = inspMeta[ref];
      const createdAt = isoDaysAgo(m.daysAgo, m.hh, m.mm);
      const submittedAt = ['SUBMITTED', 'UNDER_VERIFICATION', 'VERIFIED', 'REJECTED', 'FLAGGED_FOR_REVIEW'].includes(m.status)
        ? isoDaysAgo(m.daysAgo, m.hh, Math.min(59, m.mm + 8))
        : null;
      const isVerified = m.status === 'VERIFIED';
      const verifiedAt = isVerified ? isoDaysAgo(m.daysAgo, m.hh, Math.min(59, m.mm + 20)) : null;
      let remarks = null;
      if (isVerified) remarks = 'Verified by supervisory officer after review of vehicle, driver and document records. Authorized for centralized synchronization.';
      else if (m.status === 'FLAGGED_FOR_REVIEW' && ref === 'INSP-2026-0001') remarks = 'Flagged for supervisory review due to cash discrepancy; not a confirmed violation.';
      else if (m.status === 'FLAGGED_FOR_REVIEW') remarks = 'Flagged for supervisory review pending document/statutory examination. Suspected only, not confirmed.';
      else if (m.status === 'UNDER_VERIFICATION') remarks = 'Verification in progress; document inconsistency flagged for manual review.';
      updateInspVerification.run(
        remarks, submittedAt, verifiedAt, isVerified ? uSp : null,
        verifiedAt || submittedAt || createdAt, m.id
      );
    }

    // 9. Drivers & Passengers
    const insertDriver = db.prepare(
      `INSERT INTO drivers
       (inspection_id, full_name, id_type, id_number_encrypted, id_number_masked, licence_number, licence_expiry, contact_encrypted, contact_masked, address_summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertPassenger = db.prepare(
      `INSERT INTO passengers
       (inspection_id, full_name, relation_or_role, id_type, id_number_encrypted, id_number_masked, contact_encrypted, contact_masked, remarks)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const driverSeeds = [
      ['INSP-2026-0001', 'Santosh Kumar (Demo)', 'Voter ID', 'KRN1234567', 'KA14 20180001234', '2029-05-12', '9900112201', 'Bhadravathi Taluk'],
      ['INSP-2026-0002', 'Manjunath B (Demo)', 'Driving Licence', 'KA14 20160098211', 'KA14 20160098211', '2028-11-30', '9900112202', 'Channagiri Road'],
      ['INSP-2026-0003', 'Harish Prabhu (Demo)', 'Voter ID', 'KRN9988776', 'KA20 20140044112', '2026-01-15', '9900112203', 'Karwar Highway'],
      ['INSP-2026-0004', 'Kiran Shetty (Demo)', 'Driving Licence', 'KA17 20190012345', 'KA17 20190012345', '2030-08-20', '9900112204', 'Davanagere Urban'],
      ['INSP-2026-0005', 'Vinay H (Demo)', 'Driving Licence', 'KA14 20200066554', 'KA14 20200066554', '2027-02-18', '9900112205', 'Gajanur Village'],
      ['INSP-2026-0007', 'Raghavendra M (Demo)', 'Voter ID', 'KRN4455661', 'KA01 20150077889', '2031-04-09', '9900112207', 'Udupi Town'],
      ['INSP-2026-0010', 'Vikram Deshmukh (Demo)', 'Passport', 'Z1234567', 'MH12 20170033445', '2029-09-25', '9900112210', 'Pune / Interstate'],
      ['INSP-2026-0012', 'Shankar N (Demo)', 'Voter ID', 'KRN7788990', 'KA14 20120088123', '2025-10-01', '9900112212', 'Harige Layout'],
      ['INSP-2026-0013', 'Ganesh Bhat (Demo)', 'Driving Licence', 'KA30 20180055221', 'KA30 20180055221', '2028-06-14', '9900112213', 'Sirsi Road'],
    ];
    for (const [ref, name, idType, idNum, dl, exp, phone, addr] of driverSeeds) {
      insertDriver.run(
        inspIds[ref], name, idType, encryptField(idNum), maskValue(idNum, 4), dl, exp,
        encryptField(phone), maskValue(phone, 4), addr
      );
    }

    insertPassenger.run(inspIds['INSP-2026-0001'], 'Arjun Nair (Demo)', 'Associate', 'Voter ID', encryptField('KRN2233445'), maskValue('KRN2233445', 4), encryptField('9900221101'), maskValue('9900221101', 4), 'Accompanying cash transit');
    insertPassenger.run(inspIds['INSP-2026-0001'], 'Mohan Das (Demo)', 'Co-passenger', 'ID Card', encryptField('DEMO8899001'), maskValue('DEMO8899001', 4), null, null, 'Routine entry');
    insertPassenger.run(inspIds['INSP-2026-0003'], 'Sudheer K (Demo)', 'Helper', 'Driving Licence', encryptField('KA20 202100111'), maskValue('KA20 202100111', 4), encryptField('9900221102'), maskValue('9900221102', 4), 'Cargo helper');
    insertPassenger.run(inspIds['INSP-2026-0010'], 'Ajay Kulkarni (Demo)', 'Associate', 'Voter ID', encryptField('MH12000123'), maskValue('MH12000123', 4), encryptField('9900221103'), maskValue('9900221103', 4), 'Traveling from Mangaluru');
    insertPassenger.run(inspIds['INSP-2026-0010'], 'Deepa Kulkarni (Demo)', 'Co-passenger', 'ID Card', encryptField('MH12000456'), maskValue('MH12000456', 4), null, null, 'Co-passenger');

    // 10. Identity & Vehicle Documents + Verifications
    const insertIdDoc = db.prepare(
      `INSERT INTO identity_documents
       (inspection_id, person_type, document_type, document_number, issuing_authority, issue_date, expiry_date, verification_status, remarks)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertVehDoc = db.prepare(
      `INSERT INTO vehicle_documents
       (inspection_id, vehicle_id, document_type, document_number, issuing_authority, issue_date, expiry_date, verification_status, remarks)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertVerif = db.prepare(
      `INSERT INTO document_verifications
       (inspection_id, doc_category, doc_record_id, previous_status, status, method, external_api_used, remarks, verified_by, verified_at)
       VALUES (?, ?, ?, ?, ?, 'MANUAL_VISUAL_CHECK', 0, ?, ?, ?)`
    );

    const d1 = Number(insertIdDoc.run(inspIds['INSP-2026-0001'], 'DRIVER', 'Driving Licence', 'KA14-2018-0001234', 'RTO Shivamogga (Demo)', '2018-05-12', '2029-05-12', 'VERIFIED', 'Checked physically; manual verification only.').lastInsertRowid);
    const d2 = Number(insertIdDoc.run(inspIds['INSP-2026-0003'], 'DRIVER', 'Driving Licence', 'KA20-2014-0044112', 'RTO Karwar (Demo)', '2014-01-15', '2026-01-15', 'EXPIRED', 'Expiry date has elapsed — flagged for review.').lastInsertRowid);
    const d3 = Number(insertIdDoc.run(inspIds['INSP-2026-0010'], 'DRIVER', 'Identity Document', 'DEMO-ID-7284', 'Issuing Office (Demo)', '2019-06-01', null, 'REQUIRES_MANUAL_REVIEW', 'Name spelling variation across cash slip.').lastInsertRowid);
    const d4 = Number(insertIdDoc.run(inspIds['INSP-2026-0012'], 'DRIVER', 'Driving Licence', 'KA14-2012-0088123', 'RTO Shivamogga (Demo)', '2012-10-01', '2025-10-01', 'EXPIRED', 'Expired licence noted.').lastInsertRowid);

    const vd1 = Number(insertVehDoc.run(inspIds['INSP-2026-0001'], vehIds['KA-14-M-4821'], 'RC', 'RC-KA14M4821', 'RTO Shivamogga', '2022-03-10', '2037-03-09', 'VERIFIED', 'Matches vehicle plate and color.').lastInsertRowid);
    const vd2 = Number(insertVehDoc.run(inspIds['INSP-2026-0001'], vehIds['KA-14-M-4821'], 'Insurance', 'POL-88991122', 'Sample Insurer', '2026-03-01', '2027-02-28', 'VERIFIED', 'Policy active (visual check).').lastInsertRowid);
    const vd3 = Number(insertVehDoc.run(inspIds['INSP-2026-0005'], vehIds['KA-14-E-2091'], 'Insurance', 'POL-2091-OLD', 'Sample Insurer', '2024-08-01', '2025-07-31', 'EXPIRED', 'Expired insurance copy presented.').lastInsertRowid);
    const vd4 = Number(insertVehDoc.run(inspIds['INSP-2026-0012'], vehIds['KA-14-A-6103'], 'RC', 'RC-KA14A6103', 'RTO Shivamogga', '2020-02-01', '2035-01-31', 'INCONSISTENT', 'Listed color differs from physical vehicle.').lastInsertRowid);
    const vd5 = Number(insertVehDoc.run(inspIds['INSP-2026-0002'], vehIds['KA-14-C-7710'], 'Goods Permit', 'GP-7710', 'RTO Bhadravathi', '2025-01-01', '2026-12-31', 'MISSING', 'Supporting commercial invoice/permit copy unavailable at check post.').lastInsertRowid);
    const vd6 = Number(insertVehDoc.run(inspIds['INSP-2026-0004'], vehIds['KA-17-AB-3390'], 'RC', 'RC-KA17AB3390', 'RTO Davanagere', '2021-05-01', '2036-04-30', 'VERIFIED', 'Checked manually.').lastInsertRowid);

    insertVerif.run(inspIds['INSP-2026-0001'], 'IDENTITY', d1, 'PENDING', 'VERIFIED', 'Manually verified physical licence.', uOff1, isoDaysAgo(0, 9, 25));
    insertVerif.run(inspIds['INSP-2026-0003'], 'IDENTITY', d2, 'PENDING', 'EXPIRED', 'Licence expiry date passed.', uOff2, isoDaysAgo(0, 11, 30));
    insertVerif.run(inspIds['INSP-2026-0010'], 'IDENTITY', d3, 'PENDING', 'REQUIRES_MANUAL_REVIEW', 'Requires secondary document match.', uOff2, isoDaysAgo(2, 23, 25));
    insertVerif.run(inspIds['INSP-2026-0001'], 'VEHICLE', vd1, 'PENDING', 'VERIFIED', 'Visual RC check complete.', uOff1, isoDaysAgo(0, 9, 27));
    insertVerif.run(inspIds['INSP-2026-0005'], 'VEHICLE', vd3, 'PENDING', 'EXPIRED', 'Insurance lapsed.', uOff1, isoDaysAgo(0, 13, 18));
    insertVerif.run(inspIds['INSP-2026-0012'], 'VEHICLE', vd4, 'PENDING', 'INCONSISTENT', 'Color mismatch recorded for review.', uOff1, isoDaysAgo(2, 11, 55));
    insertVerif.run(inspIds['INSP-2026-0002'], 'VEHICLE', vd5, 'PENDING', 'MISSING', 'Commercial permit missing.', uOff3, isoDaysAgo(0, 10, 18));

    // 11. Cash Inspections, Goods Inspections, Prohibited Material, Seizure Records
    const insertCash = db.prepare(
      `INSERT INTO cash_inspections (inspection_id, declared_amount, observed_amount, purpose, supporting_doc_ref, threshold_flagged, remarks, recorded_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );
    insertCash.run(inspIds['INSP-2026-0001'], 180000, 215000, 'Business settlement (stated)', 'SLIP-DEMO-4821 (Incomplete)', 1, 'Observed ₹35,000 above declared figure. Referred for authorized review.', uOff1);
    insertCash.run(inspIds['INSP-2026-0007'], 75000, 75000, 'Office imprest (stated)', 'VCH-DEMO-9012', 1, 'Late-hours transit exceeding ₹50,000 monitoring threshold.', uOff2);
    insertCash.run(inspIds['INSP-2026-0010'], 240000, 240000, 'Property advance (stated)', '', 1, 'No bank withdrawal slip or supporting document presented.', uOff2);

    const insertGoods = db.prepare(
      `INSERT INTO goods_inspections (inspection_id, goods_category, description, quantity, estimated_value, commercial_details, purpose, supporting_doc_ref, remarks, recorded_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );
    insertGoods.run(inspIds['INSP-2026-0002'], 'Campaign / Distribution Material', 'Unmarked textile kits and printed flyers in sealed cartons', '45 Cartons', 185000, 'Consignor name missing on carton labels', 'Retail stock (stated)', '', 'Referred for supervisory review and invoice verification.', uOff3);
    insertGoods.run(inspIds['INSP-2026-0013'], 'Commercial Parcels', 'Assorted electronics/household boxes', '6 Unlabelled Boxes', 64000, 'Partial manifest from Sirsi', 'Commercial transit', 'INV-DEMO-6612', 'Consignor details requested.', uOff2);
    insertGoods.run(inspIds['INSP-2026-0011'], 'Agricultural Supplies', 'Certified seed bags and fertilizer sacks', '30 Bags', 42000, 'Agro Supply Depot', 'Agricultural delivery', 'GST-DEMO-5518', 'Cleared after invoice check.', uOff3);

    const insertProh = db.prepare(
      `INSERT INTO prohibited_material_records (inspection_id, category, suspected_item, quantity, estimated_value, remarks, recorded_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    );
    insertProh.run(inspIds['INSP-2026-0003'], 'LIQUOR', 'Suspected sealed liquor cartons concealed behind grocery crates', '12 Cartons (Est.)', 58000, 'Excise department informed for legal verification. Not confirmed until official test.', uOff2);
    insertProh.run(inspIds['INSP-2026-0010'], 'ILLEGAL_CASH', 'Suspected undocumented election-related cash bundles', '₹2,40,000', 240000, 'Recorded for statutory SST/FSTM examination following due process.', uOff2);

    const insertSeizure = db.prepare(
      `INSERT INTO seizure_records (reference_no, inspection_id, action_type, item_description, quantity, estimated_value, legal_procedure_ref, action_status, inspecting_officer, approved_by, approved_at, remarks, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );
    insertSeizure.run('SZR-2026-001', inspIds['INSP-2026-0003'], 'DETAINED', 'Suspected sealed liquor cartons pending excise examination', '12 Cartons', 58000, 'Demo-Panchnama-003 (Ref Excise Act)', 'PENDING_SUPERVISORY_APPROVAL', uOff2, null, null, 'Sealed in presence of witnesses; awaiting supervisory sign-off.');
    insertSeizure.run('SZR-2026-002', inspIds['INSP-2026-0002'], 'REFERRED_FOR_EXAMINATION', '45 unmarked cartons of textile kits & flyers', '45 Cartons', 185000, 'Demo-MCC-Ref-002', 'UNDER_EXAMINATION', uOff3, uSp, isoDaysAgo(0, 11, 10), 'Referred to Flying Squad Team (FST) for verification.');
    insertSeizure.run('SZR-2026-003', inspIds['INSP-2026-0010'], 'SEIZED', 'Undocumented cash ₹2,40,000 handed over for treasury deposit (demo)', '1 Bundle', 240000, 'Demo-Seizure-Memo-010', 'APPROVED', uOff2, uSp, isoDaysAgo(2, 9, 15), 'Supervisory approval recorded in system.');

    // 12. Violations
    const insertViol = db.prepare(
      `INSERT INTO violations (reference_no, inspection_id, check_post_id, category, severity, description, source, ai_note, review_status, reported_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );
    const v1 = Number(insertViol.run('VIO-2026-0001', inspIds['INSP-2026-0001'], cpIds['CP-SMG-01'], 'Suspected Illegal Cash Transportation', 'HIGH', 'Observed ₹2,15,000 vs ₹1,80,000 declared without complete supporting slip.', 'OFFICER_REPORTED', 'Decision-support: Cash discrepancy of ₹35,000 flagged for manual verification.', 'ESCALATED_TO_INCIDENT', uOff1).lastInsertRowid);
    const v2 = Number(insertViol.run('VIO-2026-0002', inspIds['INSP-2026-0002'], cpIds['CP-SMG-02'], 'Other Election-Related Violations', 'HIGH', '45 unmarked textile cartons and flyers lacking valid consignor invoice.', 'OFFICER_REPORTED', 'Decision-support: Goods keywords matched campaign distribution check.', 'ESCALATED_TO_INCIDENT', uOff3).lastInsertRowid);
    const v3 = Number(insertViol.run('VIO-2026-0003', inspIds['INSP-2026-0003'], cpIds['CP-SGR-04'], 'Suspected Liquor Transportation', 'CRITICAL', '12 suspected liquor cartons found concealed in cargo bay.', 'OFFICER_REPORTED', 'Decision-support: Referred for statutory excise inspection.', 'ESCALATED_TO_INCIDENT', uOff2).lastInsertRowid);
    const v4 = Number(insertViol.run('VIO-2026-0004', inspIds['INSP-2026-0005'], cpIds['CP-SMG-03'], 'Document Irregularities', 'LOW', 'Expired insurance certificate presented during routine inspection.', 'OFFICER_REPORTED', 'Decision-support: Expiry date prior to inspection date.', 'REPORTED_FOR_REVIEW', uOff1).lastInsertRowid);
    const v5 = Number(insertViol.run('VIO-2026-0005', inspIds['INSP-2026-0010'], cpIds['CP-HSN-08'], 'Suspected Illegal Cash Transportation', 'CRITICAL', '₹2,40,000 cash transported late night without supporting bank receipt.', 'OFFICER_REPORTED', 'Decision-support: Off-hours high-cash observation.', 'ESCALATED_TO_INCIDENT', uOff2).lastInsertRowid);
    const v6 = Number(insertViol.run('VIO-2026-0006', inspIds['INSP-2026-0012'], cpIds['CP-SMG-01'], 'Document Irregularities', 'MEDIUM', 'RC photocopy vehicle color inconsistent with physical auto-rickshaw; expired DL.', 'OFFICER_REPORTED', 'Decision-support: Document inconsistency detected.', 'UNDER_REVIEW', uOff1).lastInsertRowid);
    const v7 = Number(insertViol.run('VIO-2026-0007', inspIds['INSP-2026-0013'], cpIds['CP-SRB-07'], 'Other Election-Related Violations', 'MEDIUM', '6 commercial parcel boxes missing consignor metadata.', 'OFFICER_REPORTED', 'Decision-support: Goods documentation check advised.', 'REPORTED_FOR_REVIEW', uOff2).lastInsertRowid);

    // Centralized suspected-violation case tracking (never auto-confirmed; only supervisory review changes case_status)
    const updateViolationCase = db.prepare(`
      UPDATE violations
      SET case_status = ?, review_status = ?, supervisory_remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
      WHERE id = ?
    `);
    updateViolationCase.run('UNDER_REVIEW', 'ESCALATED_TO_INCIDENT', 'Incident generated for statutory examination. Suspected violation only; not confirmed.', uSp, isoDaysAgo(0, 9, 50), isoDaysAgo(0, 9, 50), v1);
    updateViolationCase.run('UNDER_REVIEW', 'ESCALATED_TO_INCIDENT', 'Referred to FST for consignor invoice verification. Not confirmed.', uSp, isoDaysAgo(0, 10, 35), isoDaysAgo(0, 10, 35), v2);
    updateViolationCase.run('UNDER_REVIEW', 'ESCALATED_TO_INCIDENT', 'Excise team notified for legal verification. Not confirmed until official test.', uSp, isoDaysAgo(0, 11, 45), isoDaysAgo(0, 11, 45), v3);
    updateViolationCase.run('UNDER_REVIEW', 'ESCALATED_TO_INCIDENT', 'Seizure/deposit procedure under supervisory review; statutory confirmation pending.', uDysp, isoDaysAgo(1, 14, 20), isoDaysAgo(1, 14, 20), v5);
    updateViolationCase.run('UNDER_REVIEW', 'UNDER_REVIEW', 'Submitted for supervisory review; owner affidavit received. Not confirmed.', uDysp, isoDaysAgo(1, 10, 20), isoDaysAgo(1, 10, 20), v6);
    updateViolationCase.run('RESOLVED', 'REPORTED_FOR_REVIEW', 'Reconciled with transporter manifest and consignor GST invoice; not a confirmed violation.', uSp, isoDaysAgo(2, 16, 5), isoDaysAgo(2, 16, 5), v7);

    // 13. Incidents (covering full workflow spectrum)
    const insertInc = db.prepare(
      `INSERT INTO incidents
       (incident_code, title, inspection_id, violation_id, check_post_id, vehicle_reg, category, severity, status, description, location_desc, latitude, longitude, reported_by, assigned_to, acknowledged_at, closed_at, closure_notes, is_demo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    );
    const insertIncAssign = db.prepare(
      `INSERT INTO incident_assignments (incident_id, assigned_to, assigned_by, notes, assigned_at) VALUES (?, ?, ?, ?, ?)`
    );
    const insertIncHist = db.prepare(
      `INSERT INTO incident_action_history (incident_id, actor_id, action_type, from_status, to_status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const insertApproval = db.prepare(
      `INSERT INTO supervisory_approvals (entity_type, entity_id, decision, remarks, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?)`
    );

    const inc1 = Number(insertInc.run(
      'INC-2026-0001', 'Suspected excess cash at Tunga Bridge Post', inspIds['INSP-2026-0001'], v1, cpIds['CP-SMG-01'], 'KA-14-M-4821',
      'Suspected Illegal Cash Transportation', 'HIGH', 'REPORTED',
      'Driver declared ₹1,80,000; officer observed ₹2,15,000 during inspection. Bank withdrawal slip incomplete.',
      'Tunga Bridge Approach Check Post (Sample)', 13.9245, 75.5678, uOff1, null, null, null, null,
      isoDaysAgo(0, 9, 35), isoDaysAgo(0, 9, 35)
    ).lastInsertRowid);
    insertIncHist.run(inc1, uOff1, 'CREATED', null, 'REPORTED', 'Incident report generated from inspection INSP-2026-0001.', isoDaysAgo(0, 9, 35));

    const inc2 = Number(insertInc.run(
      'INC-2026-0002', 'Unmarked textile cartons & flyers — Bhadravathi NH-69', inspIds['INSP-2026-0002'], v2, cpIds['CP-SMG-02'], 'KA-14-C-7710',
      'Other Election-Related Violations', 'HIGH', 'ASSIGNED',
      '45 unmarked cartons inspected; consignor invoice missing. Referred for FST examination.',
      'Bhadravathi NH-69 Corridor Post (Sample)', 13.8542, 75.6915, uOff3, uDysp, isoDaysAgo(0, 10, 30), null, null,
      isoDaysAgo(0, 10, 22), isoDaysAgo(0, 10, 45)
    ).lastInsertRowid);
    insertIncAssign.run(inc2, uDysp, uSp, 'Verify consignor invoice and coordinate with local FST team.', isoDaysAgo(0, 10, 45));
    insertIncHist.run(inc2, uOff3, 'CREATED', null, 'REPORTED', 'Submitted by ASI Suresh Shetty.', isoDaysAgo(0, 10, 22));
    insertIncHist.run(inc2, uSp, 'ACKNOWLEDGED', 'REPORTED', 'ACKNOWLEDGED', 'Acknowledged at District Command Center.', isoDaysAgo(0, 10, 30));
    insertIncHist.run(inc2, uSp, 'ASSIGNED', 'ACKNOWLEDGED', 'ASSIGNED', 'Assigned to DySP Sagar for oversight.', isoDaysAgo(0, 10, 45));

    const inc3 = Number(insertInc.run(
      'INC-2026-0003', 'Suspected liquor cartons concealed in cargo — Sagar', inspIds['INSP-2026-0003'], v3, cpIds['CP-SGR-04'], 'KA-20-D-8842',
      'Suspected Liquor Transportation', 'CRITICAL', 'UNDER_INVESTIGATION',
      '12 cartons suspected to contain liquor behind grocery crates. Excise team notified.',
      'Sagar Jog Corridor Post (Sample)', 14.1785, 74.9910, uOff2, uDysp, isoDaysAgo(0, 11, 35), null, null,
      isoDaysAgo(0, 11, 28), isoDaysAgo(0, 12, 10)
    ).lastInsertRowid);
    insertIncAssign.run(inc3, uDysp, uSp, 'Coordinate joint verification with Excise Inspector.', isoDaysAgo(0, 11, 45));
    insertIncHist.run(inc3, uOff2, 'CREATED', null, 'REPORTED', 'Reported from Sagar Jog Corridor check post.', isoDaysAgo(0, 11, 28));
    insertIncHist.run(inc3, uSp, 'ACKNOWLEDGED', 'REPORTED', 'ACKNOWLEDGED', 'Marked high priority.', isoDaysAgo(0, 11, 35));
    insertIncHist.run(inc3, uSp, 'ASSIGNED', 'ACKNOWLEDGED', 'ASSIGNED', 'Assigned to DySP Sagar.', isoDaysAgo(0, 11, 45));
    insertIncHist.run(inc3, uDysp, 'STATUS_UPDATE', 'ASSIGNED', 'UNDER_INVESTIGATION', 'Joint inspection initiated with excise officer; sample inventory in progress.', isoDaysAgo(0, 12, 10));

    const inc4 = Number(insertInc.run(
      'INC-2026-0004', 'Late-night cash transit ₹2.4L — Hosanagara Ghat', inspIds['INSP-2026-0010'], v5, cpIds['CP-HSN-08'], 'MH-12-PQ-7284',
      'Suspected Illegal Cash Transportation', 'CRITICAL', 'ACTION_TAKEN',
      '₹2,40,000 undocumented cash detected during night inspection. Deposited per statutory demo procedure.',
      'Hosanagara Ghat Junction Post (Sample)', 13.9020, 75.0540, uOff2, uDysp, isoDaysAgo(2, 23, 30), null, null,
      isoDaysAgo(2, 23, 20), isoDaysAgo(1, 14, 0)
    ).lastInsertRowid);
    insertIncAssign.run(inc4, uDysp, uSp, 'Oversee statutory cash deposit and documentation.', isoDaysAgo(2, 23, 40));
    insertIncHist.run(inc4, uOff2, 'CREATED', null, 'REPORTED', 'Night shift report logged.', isoDaysAgo(2, 23, 20));
    insertIncHist.run(inc4, uSp, 'ACKNOWLEDGED', 'REPORTED', 'ACKNOWLEDGED', 'Command alerted immediately.', isoDaysAgo(2, 23, 30));
    insertIncHist.run(inc4, uDysp, 'STATUS_UPDATE', 'UNDER_INVESTIGATION', 'ACTION_TAKEN', 'Seizure memo SZR-2026-003 completed and treasury receipt filed (demo).', isoDaysAgo(1, 14, 0));
    insertApproval.run('INCIDENT', inc4, 'APPROVED', 'Statutory procedure documentation verified for demo record.', uSp, isoDaysAgo(1, 15, 20));

    const inc5 = Number(insertInc.run(
      'INC-2026-0005', 'Vehicle color & RC mismatch — Tunga Bridge', inspIds['INSP-2026-0012'], v6, cpIds['CP-SMG-01'], 'KA-14-A-6103',
      'Document Irregularities', 'MEDIUM', 'PENDING_REVIEW',
      'Auto-rickshaw RC copy reflects different color; driver licence expired.',
      'Tunga Bridge Approach Check Post (Sample)', 13.9245, 75.5678, uOff1, uOff1, isoDaysAgo(2, 12, 15), null, null,
      isoDaysAgo(2, 12, 0), isoDaysAgo(1, 10, 0)
    ).lastInsertRowid);
    insertIncHist.run(inc5, uOff1, 'CREATED', null, 'REPORTED', 'Document inconsistency incident logged.', isoDaysAgo(2, 12, 0));
    insertIncHist.run(inc5, uOff1, 'STATUS_UPDATE', 'UNDER_INVESTIGATION', 'PENDING_REVIEW', 'Owner submitted repaint affidavit; awaiting supervisory review.', isoDaysAgo(1, 10, 0));

    const inc6 = Number(insertInc.run(
      'INC-2026-0006', 'Unlabelled commercial parcels — Soraba Post', inspIds['INSP-2026-0013'], v7, cpIds['CP-SRB-07'], 'KA-30-C-6612',
      'Other Election-Related Violations', 'MEDIUM', 'CLOSED',
      '6 commercial parcel boxes lacked consignor label. Later reconciled with transporter manifest.',
      'Soraba North Entry Post (Sample)', 14.4050, 75.0840, uOff2, uDysp, isoDaysAgo(3, 19, 50), isoDaysAgo(2, 16, 0),
      'Verified original transporter waybill and consignor GST invoice; routine commercial shipment cleared.',
      isoDaysAgo(3, 19, 45), isoDaysAgo(2, 16, 0)
    ).lastInsertRowid);
    insertIncHist.run(inc6, uOff2, 'CREATED', null, 'REPORTED', 'Parcel discrepancy logged.', isoDaysAgo(3, 19, 45));
    insertIncHist.run(inc6, uSp, 'CLOSED', 'PENDING_REVIEW', 'CLOSED', 'Closed after invoice verification.', isoDaysAgo(2, 16, 0));
    insertApproval.run('INCIDENT', inc6, 'APPROVED', 'Closure approved; supporting invoice verified.', uSp, isoDaysAgo(2, 16, 5));

    const inc7 = Number(insertInc.run(
      'INC-2026-0007', 'Late-night cash transit verification — Agumbe Post', inspIds['INSP-2026-0007'], null, cpIds['CP-TTH-05'], 'KA-01-MG-9012',
      'Suspected Illegal Cash Transportation', 'MEDIUM', 'NEW',
      '₹75,000 cash observed during late-night routine inspection. Voucher requires secondary confirmation.',
      'Agumbe Ghat Approach Post (Sample)', 13.6625, 75.2090, uOff2, null, null, null, null,
      isoDaysAgo(1, 22, 55), isoDaysAgo(1, 22, 55)
    ).lastInsertRowid);
    insertIncHist.run(inc7, uOff2, 'CREATED', null, 'NEW', 'Auto-logged for command triage.', isoDaysAgo(1, 22, 55));

    // 14. Evidence Files (actual files created on disk with real SHA-256 hashes)
    const insertEv = db.prepare(
      `INSERT INTO evidence_files
       (reference_no, entity_type, entity_id, inspection_id, incident_id, evidence_type, original_name, stored_name, mime_type, size_bytes, sha256_hash, description, is_locked, uploaded_by, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`
    );
    const evSpecs = [
      ['EVD-2026-0001', 'INSPECTION', inspIds['INSP-2026-0001'], inspIds['INSP-2026-0001'], inc1, 'INSPECTION_REPORT_NOTE', 'demo_cash_declaration_note.txt', 'seed-evd-0001.txt', 'text/plain', 'DEMO EVIDENCE RECORD\nRef: INSP-2026-0001\nCheck Post: Tunga Bridge Approach (Sample)\nVehicle: KA-14-M-4821\nObservation: Declared Rs 1,80,000; Observed Rs 2,15,000.\nStatus: Demonstration sample file.', uOff1],
      ['EVD-2026-0002', 'INCIDENT', inc2, inspIds['INSP-2026-0002'], inc2, 'CARGO_MANIFEST', 'demo_carton_inventory_bhadravathi.txt', 'seed-evd-0002.txt', 'text/plain', 'DEMO EVIDENCE RECORD\nIncident: INC-2026-0002\nCheck Post: Bhadravathi NH-69 Corridor (Sample)\nItems: 45 unmarked textile cartons & printed flyers.\nAction: Referred to FST (Demo).', uOff3],
      ['EVD-2026-0003', 'SEIZURE', 1, inspIds['INSP-2026-0003'], inc3, 'DETENTION_MEMO', 'demo_detention_memo_sagar.txt', 'seed-evd-0003.txt', 'text/plain', 'DEMO DETENTION SUMMARY\nRef: SZR-2026-001\nLocation: Sagar Jog Corridor Post (Sample)\nSuspected items: 12 sealed cartons referred for excise examination.\nNotice: Demonstration sample only.', uOff2],
      ['EVD-2026-0004', 'INCIDENT', inc4, inspIds['INSP-2026-0010'], inc4, 'SEIZURE_SUMMARY', 'demo_cash_deposit_receipt.txt', 'seed-evd-0004.txt', 'text/plain', 'DEMO SEIZURE/TREASURY NOTE\nIncident: INC-2026-0004\nVehicle: MH-12-PQ-7284\nAmount: Rs 2,40,000\nApproval: Recorded by Demo SP.', uOff2],
    ];
    for (const [ref, eType, eId, iId, incId, evType, orig, stored, mime, body, upBy] of evSpecs) {
      const { sizeBytes, sha256 } = createSampleEvidenceFile(stored, body);
      insertEv.run(ref, eType, eId, iId, incId, evType, orig, stored, mime, sizeBytes, sha256, 'Clearly labelled demonstration evidence record.', upBy);
    }

    // 15. Operational Updates & Messages
    const insertOp = db.prepare(
      `INSERT INTO operational_updates (check_post_id, submitted_by, update_type, status_snapshot, message, priority, is_simulated, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    );
    insertOp.run(cpIds['CP-SMG-01'], uOff1, 'SHIFT_HANDOVER', 'ACTIVE', 'Morning shift active with 4 personnel and barrier signage deployed (demo).', 'NORMAL', isoDaysAgo(0, 8, 5));
    insertOp.run(cpIds['CP-SMG-02'], uOff3, 'TRAFFIC_ALERT', 'BUSY', 'Heavy commercial lorry movement on NH-69 bypass; secondary lane opened (demo).', 'HIGH', isoDaysAgo(0, 9, 50));
    insertOp.run(cpIds['CP-SGR-04'], uOff2, 'INCIDENT_UPDATE', 'ACTIVE', 'Excise inspector requested for SZR-2026-001 carton verification (demo).', 'URGENT', isoDaysAgo(0, 11, 40));
    insertOp.run(cpIds['CP-SKP-06'], uOff1, 'STAFFING_UPDATE', 'LOW_STAFF', 'Operating with reduced team until relief constable arrives (demo).', 'HIGH', isoDaysAgo(0, 7, 30));

    const insertMsg = db.prepare(
      `INSERT INTO messages (sender_id, recipient_id, check_post_id, channel, body, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insertMsg.run(uOff2, uSp, cpIds['CP-SGR-04'], 'COMMAND', 'Ma\'am, INC-2026-0003 cartons sealed with witness note. Awaiting excise confirmation.', 1, isoDaysAgo(0, 11, 42));
    insertMsg.run(uSp, uOff2, cpIds['CP-SGR-04'], 'COMMAND', 'Copy PSI Kavitha. DySP Sagar assigned for on-site oversight. Upload signed inventory once ready.', 1, isoDaysAgo(0, 11, 48));
    insertMsg.run(uOff3, uSp, cpIds['CP-SMG-02'], 'COMMAND', 'Heavy NH-69 traffic around Bhadravathi; FST team en route for INC-2026-0002.', 0, isoDaysAgo(0, 12, 15));

    // 16. Notifications
    const insertNotif = db.prepare(
      `INSERT INTO notifications (user_id, target_role, title, message, severity, category, entity_type, entity_id, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertNotif.run(null, 'SENIOR_OFFICER', 'Critical Incident: Suspected Liquor — Sagar', 'INC-2026-0003 logged at Sagar Jog Corridor Post (KA-20-D-8842).', 'CRITICAL', 'INCIDENT', 'INCIDENT', inc3, 0, isoDaysAgo(0, 11, 28));
    insertNotif.run(null, 'SENIOR_OFFICER', 'High Cash Alert: Tunga Bridge Post', 'INC-2026-0001 reports ₹2,15,000 observed vs ₹1,80,000 declared.', 'WARNING', 'CASH_ALERT', 'INCIDENT', inc1, 0, isoDaysAgo(0, 9, 35));
    insertNotif.run(null, 'SENIOR_OFFICER', 'Goods Escalation: Bhadravathi NH-69', '45 unmarked cartons referred for review (INC-2026-0002).', 'WARNING', 'GOODS_ALERT', 'INCIDENT', inc2, 0, isoDaysAgo(0, 10, 22));
    insertNotif.run(null, 'ADMIN', 'Low Staff Notice: Shikaripura Post', 'CP-SKP-06 marked LOW_STAFF during morning shift.', 'INFO', 'OPERATIONS', 'CHECK_POST', cpIds['CP-SKP-06'], 0, isoDaysAgo(0, 7, 30));
    insertNotif.run(uDysp, null, 'Incident Assigned to You: INC-2026-0003', 'Assigned by Dr. Ananya Rao for excise coordination.', 'CRITICAL', 'ASSIGNMENT', 'INCIDENT', inc3, 0, isoDaysAgo(0, 11, 45));
    insertNotif.run(uOff1, null, 'Possible Duplicate Sighting Detected', 'KA-14-M-4821 logged twice today at Tunga Bridge Post (INSP-2026-0006).', 'INFO', 'AI_ADVISORY', 'INSPECTION', inspIds['INSP-2026-0006'], 0, isoDaysAgo(0, 14, 22));

    // 17. System Configs
    const insertCfg = db.prepare(
      `INSERT INTO system_configs (key, value, description, updated_by) VALUES (?, ?, ?, ?)`
    );
    insertCfg.run('CASH_ALERT_THRESHOLD_INR', '50000', 'Threshold above which cash inspection entries are flagged for supervisory review (INR)', uAdmin);
    insertCfg.run('DUPLICATE_WINDOW_HOURS', '24', 'Time window to highlight repeat check post vehicle entries as possible duplicates', uAdmin);
    insertCfg.run('PROTOTYPE_DEMO_BANNER', 'true', 'Display sample/demo data banner across all command screens', uAdmin);
    insertCfg.run('DISTRICT_NAME', 'Shivamogga District', 'Jurisdiction display header', uAdmin);
    insertCfg.run('EXTERNAL_DOC_API_ENABLED', 'false', 'External government API verification (disabled in offline prototype)', uAdmin);

    // 18. Initial Audit Logs
    const insertAudit = db.prepare(
      `INSERT INTO audit_logs (actor_id, actor_username, actor_role, action, entity_type, entity_id, details_json, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertAudit.run(uAdmin, 'admin', 'ADMIN', 'SYSTEM_SEEDED', 'SYSTEM', 'init', JSON.stringify({ note: 'Sample Shivamogga District demonstration data initialized' }), '127.0.0.1', isoDaysAgo(6, 8, 0));
    insertAudit.run(uSp, 'sp.shivamogga', 'SENIOR_OFFICER', 'CHECKPOST_REGISTERED', 'CHECK_POST', String(cpIds['CP-SMG-01']), JSON.stringify({ code: 'CP-SMG-01', sample_coords: true }), '127.0.0.1', isoDaysAgo(6, 8, 30));
    insertAudit.run(uSp, 'sp.shivamogga', 'SENIOR_OFFICER', 'INCIDENT_ASSIGNED', 'INCIDENT', String(inc3), JSON.stringify({ assigned_to: 'dysp.sagar' }), '127.0.0.1', isoDaysAgo(0, 11, 45));
    insertAudit.run(uSp, 'sp.shivamogga', 'SENIOR_OFFICER', 'SEIZURE_APPROVED', 'SEIZURE', 'SZR-2026-003', JSON.stringify({ decision: 'APPROVED' }), '127.0.0.1', isoDaysAgo(2, 9, 15));
  });

  ensureOfficerRoster(getDb());
  backfillCentralData(getDb());
  console.log('[SEED] Completed successfully.');
  return true;
}

if (require.main === module) {
  const force = process.argv.includes('--force');
  seed({ force });
}

module.exports = { seed };
