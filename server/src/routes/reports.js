const express = require('express');
const { getDb } = require('../db');
const { authenticate, requirePermissions } = require('../middleware/auth');
const { csvCell } = require('../middleware/validate');
const { logAuditReq } = require('../services/audit');

const router = express.Router();
router.use(authenticate);

const VERIFICATION_STATUSES = ['DRAFT', 'SUBMITTED', 'UNDER_VERIFICATION', 'VERIFIED', 'REJECTED', 'FLAGGED_FOR_REVIEW'];
const PENDING_VERIFICATION_STATUSES = ['SUBMITTED', 'UNDER_VERIFICATION', 'FLAGGED_FOR_REVIEW'];

function dateOnly(d) {
  return d.toISOString().slice(0, 10);
}

function resolveDateRange(type, dateFrom, dateTo) {
  let from = dateFrom || null;
  let to = dateTo || null;
  if (!from && !to) {
    const now = new Date();
    if (type === 'daily') {
      from = dateOnly(now);
      to = dateOnly(now);
    } else if (type === 'weekly') {
      const start = new Date(now);
      start.setDate(start.getDate() - 6);
      from = dateOnly(start);
      to = dateOnly(now);
    } else if (type === 'monthly') {
      from = dateOnly(new Date(now.getFullYear(), now.getMonth(), 1));
      to = dateOnly(now);
    }
  }
  return { from, to };
}

// Module 7 Command Dashboard KPIs & charts (all derived directly from the centralized DB records)
router.get('/dashboard', requirePermissions('reports:read'), (req, res) => {
  const db = getDb();
  const isOfficer = req.user.role_code === 'CHECKPOST_OFFICER';
  const cpIds = req.user.assignedCheckPostIds || [];
  const cpIn = isOfficer
    ? cpIds.length
      ? `(${cpIds.map(() => '?').join(',')})`
      : '(-1)'
    : null;
  const p = isOfficer ? [...cpIds] : [];

  const cpWhere = isOfficer ? `WHERE cp.id IN ${cpIn}` : '';
  const viWhere = isOfficer ? `WHERE vi.check_post_id IN ${cpIn}` : '';
  const vWhere = isOfficer ? `WHERE v.check_post_id IN ${cpIn}` : '';
  const iWhere = isOfficer ? `WHERE i.check_post_id IN ${cpIn}` : '';
  const andVi = viWhere ? `${viWhere} AND` : 'WHERE';
  const logWhere = isOfficer ? `WHERE origin_check_post_id IN ${cpIn}` : '';

  const inspAgg = db
    .prepare(
      `SELECT
         COUNT(*) AS total_inspections,
         COUNT(DISTINCT vi.vehicle_id) AS unique_vehicles,
         SUM(CASE WHEN vi.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft,
         SUM(CASE WHEN vi.status = 'SUBMITTED' THEN 1 ELSE 0 END) AS submitted,
         SUM(CASE WHEN vi.status = 'UNDER_VERIFICATION' THEN 1 ELSE 0 END) AS under_verification,
         SUM(CASE WHEN vi.status = 'VERIFIED' THEN 1 ELSE 0 END) AS verified,
         SUM(CASE WHEN vi.status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
         SUM(CASE WHEN vi.status = 'FLAGGED_FOR_REVIEW' THEN 1 ELSE 0 END) AS flagged,
         SUM(CASE WHEN vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW') THEN 1 ELSE 0 END) AS pending_verifications,
         SUM(CASE WHEN vi.status = 'VERIFIED' AND vi.sync_status = 'SYNCED' THEN 1 ELSE 0 END) AS sync_synced,
         SUM(CASE WHEN vi.status = 'VERIFIED' AND vi.sync_status = 'PENDING' THEN 1 ELSE 0 END) AS sync_pending,
         SUM(CASE WHEN vi.status = 'VERIFIED' AND vi.sync_status = 'PARTIAL' THEN 1 ELSE 0 END) AS sync_partial,
         SUM(CASE WHEN vi.status = 'VERIFIED' AND vi.sync_status = 'FAILED' THEN 1 ELSE 0 END) AS sync_failed,
         SUM(CASE WHEN vi.possible_duplicate = 1 THEN 1 ELSE 0 END) AS possible_duplicates
       FROM vehicle_inspections vi
       ${viWhere}`
    )
    .get(...p);

  const violAgg = db
    .prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN v.case_status = 'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pending_review,
         SUM(CASE WHEN v.case_status = 'UNDER_REVIEW' THEN 1 ELSE 0 END) AS under_review,
         SUM(CASE WHEN v.case_status = 'CONFIRMED' THEN 1 ELSE 0 END) AS confirmed,
         SUM(CASE WHEN v.case_status = 'RESOLVED' THEN 1 ELSE 0 END) AS resolved,
         SUM(CASE WHEN v.case_status = 'DISMISSED' THEN 1 ELSE 0 END) AS dismissed,
         SUM(CASE WHEN v.case_status NOT IN ('RESOLVED','DISMISSED') THEN 1 ELSE 0 END) AS unresolved
       FROM violations v
       ${vWhere}`
    )
    .get(...p);

  const logAgg = db
    .prepare(
      `SELECT COUNT(*) AS total_targets,
         SUM(CASE WHEN status = 'SYNCED' THEN 1 ELSE 0 END) AS synced_targets,
         SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_targets,
         SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed_targets,
         MAX(synced_at) AS last_successful_sync
       FROM synchronization_logs
       ${logWhere}`
    )
    .get(...p);

  const kpis = {
    total_active_check_posts: db
      .prepare(`SELECT COUNT(*) AS c FROM check_posts cp ${cpWhere ? cpWhere + ' AND' : 'WHERE'} cp.operational_status IN ('ACTIVE','BUSY','LOW_STAFF')`)
      .get(...p).c,
    total_check_posts: db.prepare(`SELECT COUNT(*) AS c FROM check_posts cp ${cpWhere}`).get(...p).c,
    total_inspections: inspAgg.total_inspections || 0,
    total_vehicles_inspected: inspAgg.unique_vehicles || 0,
    total_verified_inspections: inspAgg.verified || 0,
    total_completed_inspections: inspAgg.verified || 0,
    total_pending_verifications: inspAgg.pending_verifications || 0,
    pending_inspections: inspAgg.pending_verifications || 0,
    draft_inspections: inspAgg.draft || 0,
    rejected_inspections: inspAgg.rejected || 0,
    flagged_inspections: inspAgg.flagged || 0,
    total_synchronized_records: inspAgg.sync_synced || 0,
    total_synchronized_inspection_records: inspAgg.sync_synced || 0,
    sync_pending_records: inspAgg.sync_pending || 0,
    sync_partial_records: inspAgg.sync_partial || 0,
    sync_failed_records: inspAgg.sync_failed || 0,
    total_sync_targets: logAgg.total_targets || 0,
    synced_sync_targets: logAgg.synced_targets || 0,
    pending_sync_targets: logAgg.pending_targets || 0,
    failed_sync_targets: logAgg.failed_targets || 0,
    last_successful_sync: logAgg.last_successful_sync || null,
    total_reported_violations: violAgg.total || 0,
    unresolved_violations: violAgg.unresolved || 0,
    violations_pending_review: violAgg.pending_review || 0,
    violations_under_review: violAgg.under_review || 0,
    violations_confirmed: violAgg.confirmed || 0,
    violations_resolved: violAgg.resolved || 0,
    violations_dismissed: violAgg.dismissed || 0,
    pending_cases: db
      .prepare(`SELECT COUNT(*) AS c FROM incidents i ${iWhere ? iWhere + ' AND' : 'WHERE'} i.status != 'CLOSED'`)
      .get(...p).c,
    cash_related_incidents: db
      .prepare(`SELECT COUNT(*) AS c FROM incidents i ${iWhere ? iWhere + ' AND' : 'WHERE'} lower(i.category) LIKE '%cash%'`)
      .get(...p).c,
    goods_related_incidents: db
      .prepare(
        `SELECT COUNT(*) AS c FROM goods_inspections gi
         JOIN vehicle_inspections vi ON vi.id = gi.inspection_id
         ${viWhere}`
      )
      .get(...p).c,
    total_seizures_pending: db
      .prepare(
        `SELECT COUNT(*) AS c FROM seizure_records sr
         JOIN vehicle_inspections vi ON vi.id = sr.inspection_id
         ${andVi} sr.action_status = 'PENDING_SUPERVISORY_APPROVAL'`
      )
      .get(...p).c,
    possible_duplicates: inspAgg.possible_duplicates || 0,
  };

  // Daily inspection trend (with verification + synchronization detail)
  const dailyInspections = db
    .prepare(
      `SELECT vi.inspection_date AS date,
              COUNT(*) AS total,
              SUM(CASE WHEN vi.status = 'VERIFIED' THEN 1 ELSE 0 END) AS verified,
              SUM(CASE WHEN vi.status = 'VERIFIED' THEN 1 ELSE 0 END) AS completed,
              SUM(CASE WHEN vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW') THEN 1 ELSE 0 END) AS pending_verifications,
              SUM(CASE WHEN vi.status = 'FLAGGED_FOR_REVIEW' THEN 1 ELSE 0 END) AS flagged,
              SUM(CASE WHEN vi.status = 'VERIFIED' AND vi.sync_status = 'SYNCED' THEN 1 ELSE 0 END) AS synchronized
       FROM vehicle_inspections vi
       ${viWhere}
       GROUP BY vi.inspection_date
       ORDER BY vi.inspection_date ASC`
    )
    .all(...p);

  // Check post comparison + verification/sync counts
  const byCheckPost = db
    .prepare(
      `SELECT cp.code, cp.name, cp.taluk, cp.operational_status,
              COUNT(DISTINCT vi.id) AS inspections,
              COUNT(DISTINCT CASE WHEN vi.status = 'VERIFIED' THEN vi.id END) AS verified,
              COUNT(DISTINCT CASE WHEN vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW') THEN vi.id END) AS pending_verifications,
              COUNT(DISTINCT CASE WHEN vi.status = 'VERIFIED' AND vi.sync_status = 'SYNCED' THEN vi.id END) AS synchronized,
              (SELECT COUNT(*) FROM violations v WHERE v.check_post_id = cp.id) AS violations,
              (SELECT COUNT(*) FROM violations v WHERE v.check_post_id = cp.id AND v.case_status NOT IN ('RESOLVED','DISMISSED')) AS unresolved_violations,
              (SELECT COUNT(*) FROM incidents i WHERE i.check_post_id = cp.id AND i.status != 'CLOSED') AS pending_cases
       FROM check_posts cp
       LEFT JOIN vehicle_inspections vi ON vi.check_post_id = cp.id
       ${cpWhere}
       GROUP BY cp.id
       ORDER BY inspections DESC`
    )
    .all(...p);

  const highestActivityPosts = byCheckPost.slice(0, 5).map((row, idx) => ({
    rank: idx + 1,
    code: row.code,
    name: row.name,
    taluk: row.taluk,
    inspections: row.inspections,
    verified: row.verified,
    pending_verifications: row.pending_verifications,
    violations: row.violations,
  }));

  // Verification status breakdown
  const statusAggKeys = {
    DRAFT: 'draft',
    SUBMITTED: 'submitted',
    UNDER_VERIFICATION: 'under_verification',
    VERIFIED: 'verified',
    REJECTED: 'rejected',
    FLAGGED_FOR_REVIEW: 'flagged',
  };
  const byVerificationStatus = VERIFICATION_STATUSES.map((status) => ({
    status,
    name: status,
    count: Number(inspAgg[statusAggKeys[status]] || 0),
  }));

  // Vehicle category stats
  const byVehicleType = db
    .prepare(
      `SELECT v.vehicle_type AS name, COUNT(*) AS value,
              SUM(CASE WHEN vi.status = 'VERIFIED' THEN 1 ELSE 0 END) AS verified,
              SUM(CASE WHEN vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW') THEN 1 ELSE 0 END) AS pending_verifications
       FROM vehicle_inspections vi
       JOIN vehicles v ON v.id = vi.vehicle_id
       ${viWhere}
       GROUP BY v.vehicle_type
       ORDER BY value DESC`
    )
    .all(...p);

  // Violation categories
  const byViolationCategory = db
    .prepare(
      `SELECT v.category AS name, COUNT(*) AS count,
              SUM(CASE WHEN v.case_status NOT IN ('RESOLVED','DISMISSED') THEN 1 ELSE 0 END) AS unresolved
       FROM violations v
       ${vWhere}
       GROUP BY v.category
       ORDER BY count DESC`
    )
    .all(...p);

  const byViolationCaseStatus = db
    .prepare(
      `SELECT v.case_status AS name, COUNT(*) AS count
       FROM violations v
       ${vWhere}
       GROUP BY v.case_status
       ORDER BY count DESC`
    )
    .all(...p);

  // Incident status distribution
  const byIncidentStatus = db
    .prepare(
      `SELECT i.status AS name, COUNT(*) AS count
       FROM incidents i
       ${iWhere}
       GROUP BY i.status`
    )
    .all(...p);

  // Police station performance (centralized counts across their check posts)
  const stationWhere = isOfficer ? `WHERE ps.id IN (SELECT police_station_id FROM check_posts WHERE id IN ${cpIn})` : '';
  const byPoliceStation = db
    .prepare(
      `SELECT ps.name, ps.taluk,
              (SELECT COUNT(*) FROM check_posts cp WHERE cp.police_station_id = ps.id) AS check_posts,
              (SELECT COUNT(*) FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id WHERE cp.police_station_id = ps.id) AS inspections,
              (SELECT COUNT(*) FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id WHERE cp.police_station_id = ps.id AND vi.status = 'VERIFIED') AS verified,
              (SELECT COUNT(*) FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id WHERE cp.police_station_id = ps.id AND vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW')) AS pending_verifications,
              (SELECT COUNT(*) FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id WHERE cp.police_station_id = ps.id AND vi.status = 'VERIFIED' AND vi.sync_status = 'SYNCED') AS synchronized,
              (SELECT COUNT(*) FROM violations v JOIN check_posts cp ON cp.id = v.check_post_id WHERE cp.police_station_id = ps.id) AS violations,
              (SELECT COUNT(*) FROM violations v JOIN check_posts cp ON cp.id = v.check_post_id WHERE cp.police_station_id = ps.id AND v.case_status NOT IN ('RESOLVED','DISMISSED')) AS unresolved_violations
       FROM police_stations ps
       ${stationWhere}
       ORDER BY inspections DESC`
    )
    .all(...p);

  // Cash & Goods summary
  const cashAnalytics = db
    .prepare(
      `SELECT cp.code AS check_post,
              COALESCE(SUM(ci.declared_amount), 0) AS declared,
              COALESCE(SUM(ci.observed_amount), 0) AS observed,
              COUNT(ci.id) AS entries
       FROM cash_inspections ci
       JOIN vehicle_inspections vi ON vi.id = ci.inspection_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       ${viWhere}
       GROUP BY cp.id`
    )
    .all(...p);

  const goodsAnalytics = db
    .prepare(
      `SELECT gi.goods_category AS category, COUNT(*) AS count, COALESCE(SUM(gi.estimated_value), 0) AS value
       FROM goods_inspections gi
       JOIN vehicle_inspections vi ON vi.id = gi.inspection_id
       ${viWhere}
       GROUP BY gi.goods_category`
    )
    .all(...p);

  res.json({
    data_label: 'Demonstration / Sample Data Included',
    generated_at: new Date().toISOString(),
    kpis,
    charts: {
      dailyInspections,
      byCheckPost,
      highestActivityPosts,
      byVerificationStatus,
      byVehicleType,
      byViolationCategory,
      byViolationCaseStatus,
      byIncidentStatus,
      byPoliceStation,
      cashAnalytics,
      goodsAnalytics,
    },
    verification_statuses: VERIFICATION_STATUSES,
    pending_verification_statuses: PENDING_VERIFICATION_STATUSES,
  });
});

// Flexible Reports Generator (daily, weekly, monthly, custom, checkpost, station, vehicle, violation, historical)
router.get('/generate', requirePermissions('reports:read'), (req, res) => {
  const db = getDb();
  const { type = 'daily', date_from, date_to, check_post_id, station_id, reg, category } = req.query;
  const range = resolveDateRange(type, date_from, date_to);

  const where = [];
  const params = [];

  if (req.user.role_code === 'CHECKPOST_OFFICER') {
    const cpIds = req.user.assignedCheckPostIds || [];
    if (cpIds.length === 0) return res.json({ type, rows: [], columns: [] });
    where.push(`vi.check_post_id IN (${cpIds.map(() => '?').join(',')})`);
    params.push(...cpIds);
  }
  if (range.from) {
    where.push('vi.inspection_date >= ?');
    params.push(range.from);
  }
  if (range.to) {
    where.push('vi.inspection_date <= ?');
    params.push(range.to);
  }
  if (check_post_id) {
    where.push('vi.check_post_id = ?');
    params.push(Number(check_post_id));
  }
  if (station_id) {
    where.push('cp.police_station_id = ?');
    params.push(Number(station_id));
  }
  if (reg) {
    where.push('v.registration_number LIKE ?');
    params.push(`%${reg}%`);
  }

  let rows = [];
  let columns = [];

  if (type === 'violation') {
    const vWhere = [...where];
    const vParams = [...params];
    if (category) {
      vWhere.push('vol.category = ?');
      vParams.push(category);
    }
    rows = db
      .prepare(
        `SELECT vol.reference_no, vol.category, vol.severity, vol.case_status, vol.review_status,
                vol.supervisory_remarks, ru.full_name AS reviewed_by, vol.description,
                vi.inspection_date, v.registration_number, cp.name AS check_post_name, ps.name AS police_station,
                u.full_name AS reported_by, vol.is_demo
         FROM violations vol
         JOIN vehicle_inspections vi ON vi.id = vol.inspection_id
         JOIN vehicles v ON v.id = vi.vehicle_id
         JOIN check_posts cp ON cp.id = vol.check_post_id
         LEFT JOIN police_stations ps ON ps.id = cp.police_station_id
         JOIN users u ON u.id = vol.reported_by
         LEFT JOIN users ru ON ru.id = vol.reviewed_by
         ${vWhere.length ? 'WHERE ' + vWhere.join(' AND ') : ''}
         ORDER BY vol.id DESC`
      )
      .all(...vParams);
    columns = ['reference_no', 'inspection_date', 'category', 'severity', 'case_status', 'registration_number', 'check_post_name', 'police_station', 'reported_by', 'reviewed_by', 'supervisory_remarks'];
  } else if (type === 'checkpost') {
    rows = db
      .prepare(
        `SELECT cp.code, cp.name, cp.taluk, cp.operational_status, ps.name AS police_station,
                COUNT(DISTINCT vi.id) AS total_inspections,
                COUNT(DISTINCT CASE WHEN vi.status = 'VERIFIED' THEN vi.id END) AS verified,
                COUNT(DISTINCT CASE WHEN vi.status = 'VERIFIED' THEN vi.id END) AS completed,
                COUNT(DISTINCT CASE WHEN vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW') THEN vi.id END) AS pending_verifications,
                COUNT(DISTINCT CASE WHEN vi.status IN ('DRAFT','SUBMITTED','UNDER_VERIFICATION','REJECTED','FLAGGED_FOR_REVIEW') THEN vi.id END) AS pending,
                COUNT(DISTINCT CASE WHEN vi.status = 'VERIFIED' AND vi.sync_status = 'SYNCED' THEN vi.id END) AS synchronized,
                (SELECT COUNT(*) FROM violations vol WHERE vol.check_post_id = cp.id) AS violations,
                (SELECT COUNT(*) FROM violations vol WHERE vol.check_post_id = cp.id AND vol.case_status NOT IN ('RESOLVED','DISMISSED')) AS unresolved_violations,
                (SELECT COUNT(*) FROM incidents i WHERE i.check_post_id = cp.id AND i.status != 'CLOSED') AS open_incidents
         FROM check_posts cp
         LEFT JOIN police_stations ps ON ps.id = cp.police_station_id
         LEFT JOIN vehicle_inspections vi ON vi.check_post_id = cp.id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
         GROUP BY cp.id
         ORDER BY total_inspections DESC`
      )
      .all(...params);
    columns = ['code', 'name', 'taluk', 'police_station', 'operational_status', 'total_inspections', 'verified', 'pending_verifications', 'pending', 'synchronized', 'violations', 'unresolved_violations', 'open_incidents'];
  } else if (type === 'station') {
    const stationRows = db
      .prepare(
        `SELECT ps.id AS station_id, ps.code, ps.name, ps.taluk, ps.sub_division,
                (SELECT COUNT(*) FROM check_posts cp WHERE cp.police_station_id = ps.id) AS check_posts,
                (SELECT COUNT(*) FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id WHERE cp.police_station_id = ps.id) AS total_inspections,
                (SELECT COUNT(*) FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id WHERE cp.police_station_id = ps.id AND vi.status = 'VERIFIED') AS verified,
                (SELECT COUNT(*) FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id WHERE cp.police_station_id = ps.id AND vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW')) AS pending_verifications,
                (SELECT COUNT(*) FROM vehicle_inspections vi JOIN check_posts cp ON cp.id = vi.check_post_id WHERE cp.police_station_id = ps.id AND vi.status = 'VERIFIED' AND vi.sync_status = 'SYNCED') AS synchronized,
                (SELECT COUNT(*) FROM violations vol JOIN check_posts cp ON cp.id = vol.check_post_id WHERE cp.police_station_id = ps.id) AS total_violations,
                (SELECT COUNT(*) FROM incidents i JOIN check_posts cp ON cp.id = i.check_post_id WHERE cp.police_station_id = ps.id) AS total_incidents
         FROM police_stations ps
         ORDER BY total_inspections DESC`
      )
      .all();
    rows = stationRows;
    if (station_id) rows = rows.filter((r) => Number(r.station_id) === Number(station_id));
    if (req.user.role_code === 'CHECKPOST_OFFICER') rows = rows.filter((r) => r.check_posts > 0 && r.total_inspections > 0);
    columns = ['code', 'name', 'taluk', 'sub_division', 'check_posts', 'total_inspections', 'verified', 'pending_verifications', 'synchronized', 'total_violations', 'total_incidents'];
  } else {
    // daily / weekly / monthly / custom / vehicle / historical
    rows = db
      .prepare(
        `SELECT vi.reference_no, vi.inspection_date, vi.inspection_time, vi.status, vi.sync_status,
                v.registration_number, v.vehicle_type, cp.name AS check_post_name, ps.name AS police_station,
                u.full_name AS officer_name, ver.full_name AS verified_by_name, vi.verified_at,
                vi.purpose_of_travel, vi.destination, vi.observation_category,
                (SELECT COALESCE(MAX(ci.observed_amount), 0) FROM cash_inspections ci WHERE ci.inspection_id = vi.id) AS cash_observed_inr,
                vi.is_demo
         FROM vehicle_inspections vi
         JOIN vehicles v ON v.id = vi.vehicle_id
         JOIN check_posts cp ON cp.id = vi.check_post_id
         LEFT JOIN police_stations ps ON ps.id = cp.police_station_id
         JOIN users u ON u.id = vi.inspecting_officer_id
         LEFT JOIN users ver ON ver.id = vi.verified_by
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY vi.inspection_date DESC, vi.inspection_time DESC`
      )
      .all(...params);
    columns = ['reference_no', 'inspection_date', 'inspection_time', 'registration_number', 'vehicle_type', 'check_post_name', 'police_station', 'officer_name', 'status', 'verified_by_name', 'verified_at', 'sync_status', 'observation_category', 'cash_observed_inr'];
  }

  if (req.query.export === 'csv') {
    if (!req.user.permissions.includes('reports:export') && req.user.role_code !== 'ADMIN') {
      return res.status(403).json({ error: 'Report export permission required.' });
    }
    const header = columns.join(',');
    const body = rows.map((r) => columns.map((c) => csvCell(r[c])).join(',')).join('\n');
    logAuditReq(req, 'REPORT_EXPORTED_CSV', 'REPORT', type, { rows: rows.length, date_from: range.from, date_to: range.to });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ecpms-${type}-report-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.send(`${header}\n${body}`);
  }

  res.json({
    type,
    date_from: range.from,
    date_to: range.to,
    generated_at: new Date().toISOString(),
    total_rows: rows.length,
    columns,
    rows,
    notice: 'Generated from live centralized application records. Sample/demo records are marked.',
  });
});

module.exports = router;
