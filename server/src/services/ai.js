const { getDb } = require('../db');

const AI_DISCLAIMER =
  'Decision-support observation only. Does not establish a violation, guilt, or authorize seizure. Authorized officer review required.';

// AI Feature 1: Duplicate Vehicle Detection
function detectPossibleDuplicates({ registrationNumber, checkPostId, inspectionDate, excludeId = null }) {
  const db = getDb();
  const normReg = String(registrationNumber || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normReg) return [];

  const params = [normReg];
  let sql = `
    SELECT vi.id, vi.reference_no, vi.inspection_date, vi.inspection_time,
           vi.check_post_id, vi.status, vi.purpose_of_travel, vi.observations,
           cp.name AS check_post_name, v.registration_number, u.full_name AS officer_name
    FROM vehicle_inspections vi
    JOIN vehicles v ON v.id = vi.vehicle_id
    JOIN check_posts cp ON cp.id = vi.check_post_id
    JOIN users u ON u.id = vi.inspecting_officer_id
    WHERE REPLACE(REPLACE(UPPER(v.registration_number), '-', ''), ' ', '') = ?
  `;
  if (excludeId) {
    sql += ' AND vi.id != ?';
    params.push(excludeId);
  }
  sql += ' ORDER BY vi.inspected_at DESC LIMIT 10';

  const matches = db.prepare(sql).all(...params);
  return matches.map((m) => {
    const sameDate = inspectionDate && m.inspection_date === inspectionDate;
    const samePost = checkPostId && Number(m.check_post_id) === Number(checkPostId);
    let likelihood = 'HISTORICAL_SIGHTING';
    let reason = 'Vehicle previously inspected at another date/check post.';
    if (sameDate && samePost) {
      likelihood = 'HIGH_DUPLICATE_CANDIDATE';
      reason = 'Same registration number recorded at the same check post on the same date.';
    } else if (sameDate) {
      likelihood = 'SAME_DAY_CROSS_POST';
      reason = 'Same registration number inspected on the same date at another check post.';
    }
    return {
      ...m,
      likelihood,
      reason,
      advisory_only: true,
    };
  });
}

// AI Feature 5: Automated Observation Categorization
function categorizeObservation(text) {
  const s = String(text || '').toLowerCase();
  if (!s.trim()) {
    return { category: 'ROUTINE_CLEAR', confidence: 'LOW', tags: [], disclaimer: AI_DISCLAIMER };
  }
  const rules = [
    { category: 'CASH_OBSERVATION', keywords: ['cash', 'rupee', 'inr', 'currency', 'notes', 'money', 'bundle', 'lakhs'] },
    { category: 'LIQUOR_PROHIBITED_CHECK', keywords: ['liquor', 'alcohol', 'bottle', 'carton', 'spirit', 'whisky', 'beer', 'excise'] },
    { category: 'DRUG_SUBSTANCE_CHECK', keywords: ['drug', 'narcotic', 'substance', 'ganja', 'powder', 'contraband'] },
    { category: 'WEAPON_SECURITY_CHECK', keywords: ['weapon', 'arm', 'knife', 'pistol', 'ammunition', 'explosive'] },
    { category: 'DOCUMENT_IRREGULARITY', keywords: ['expired', 'missing', 'mismatch', 'licence', 'license', 'insurance', 'rc', 'permit', 'document', 'fake', 'altered'] },
    { category: 'GOODS_CAMPAIGN_MATERIAL', keywords: ['pamphlet', 'poster', 'banner', 'gift', 'saree', 'kit', 'ration', 'goods', 'boxes', 'commercial', 'parcel'] },
    { category: 'BEHAVIOR_ROUTE_NOTE', keywords: ['uncooperative', 'detour', 'avoided', 'route', 'evaded', 'suspicious', 'late night', 'speeding'] },
  ];

  const matched = [];
  for (const r of rules) {
    const hits = r.keywords.filter((k) => s.includes(k));
    if (hits.length > 0) {
      matched.push({ category: r.category, hits });
    }
  }
  if (matched.length === 0) {
    return {
      category: 'ROUTINE_CLEAR',
      confidence: 'RULE_BASED',
      tags: ['routine'],
      disclaimer: AI_DISCLAIMER,
    };
  }
  matched.sort((a, b) => b.hits.length - a.hits.length);
  return {
    category: matched[0].category,
    confidence: matched[0].hits.length >= 2 ? 'HIGH_KEYWORD_MATCH' : 'MODERATE_KEYWORD_MATCH',
    tags: matched.flatMap((m) => m.hits),
    disclaimer: AI_DISCLAIMER,
  };
}

// AI Feature 4: Inconsistent Information Detection
function detectInconsistencies(inspectionId) {
  const db = getDb();
  const insp = db
    .prepare(
      `SELECT vi.*, v.registration_number, v.vehicle_type, v.make, v.model, v.color, v.owner_name
       FROM vehicle_inspections vi
       JOIN vehicles v ON v.id = vi.vehicle_id
       WHERE vi.id = ?`
    )
    .get(inspectionId);
  if (!insp) return [];

  const flags = [];
  const today = new Date().toISOString().slice(0, 10);

  // Check driver documents & expiry
  const idDocs = db
    .prepare('SELECT * FROM identity_documents WHERE inspection_id = ?')
    .all(inspectionId);
  const vehDocs = db
    .prepare('SELECT * FROM vehicle_documents WHERE inspection_id = ?')
    .all(inspectionId);

  for (const doc of [...idDocs, ...vehDocs]) {
    if (doc.expiry_date && doc.expiry_date < today) {
      flags.push({
        type: 'EXPIRED_DOCUMENT',
        severity: 'MEDIUM',
        field: doc.document_type,
        message: `${doc.document_type} (${doc.document_number || 'unnumbered'}) expired on ${doc.expiry_date}.`,
        advisory_only: true,
      });
    }
    if (doc.verification_status === 'INCONSISTENT') {
      flags.push({
        type: 'DOCUMENT_INCONSISTENCY',
        severity: 'HIGH',
        field: doc.document_type,
        message: `${doc.document_type} marked INCONSISTENT during manual verification.`,
        advisory_only: true,
      });
    }
    if (doc.verification_status === 'MISSING') {
      flags.push({
        type: 'MISSING_DOCUMENT',
        severity: 'MEDIUM',
        field: doc.document_type,
        message: `Required document ${doc.document_type} reported missing.`,
        advisory_only: true,
      });
    }
  }

  // Missing essential vehicle documents check
  const presentVehTypes = new Set(vehDocs.map((d) => String(d.document_type).toUpperCase()));
  if (vehDocs.length > 0 && !presentVehTypes.has('RC')) {
    flags.push({
      type: 'MISSING_ESSENTIAL_DOC',
      severity: 'LOW',
      field: 'RC',
      message: 'Registration Certificate (RC) record not yet logged for this inspection.',
      advisory_only: true,
    });
  }

  // Cash declared vs observed discrepancy
  const cashRows = db
    .prepare('SELECT * FROM cash_inspections WHERE inspection_id = ?')
    .all(inspectionId);
  for (const c of cashRows) {
    if (Number(c.observed_amount) !== Number(c.declared_amount)) {
      const diff = Math.abs(Number(c.observed_amount) - Number(c.declared_amount));
      flags.push({
        type: 'CASH_DISCREPANCY',
        severity: diff >= 50000 ? 'HIGH' : 'MEDIUM',
        field: 'cash_amount',
        message: `Declared cash (₹${c.declared_amount}) differs from observed cash (₹${c.observed_amount}) by ₹${diff}. Manual review advised.`,
        advisory_only: true,
      });
    }
    if (Number(c.observed_amount) >= 50000 && !c.supporting_doc_ref) {
      flags.push({
        type: 'HIGH_CASH_NO_DOC',
        severity: 'HIGH',
        field: 'supporting_doc_ref',
        message: `Observed cash ₹${c.observed_amount} recorded without supporting document reference.`,
        advisory_only: true,
      });
    }
  }

  // Passenger count vs passenger records mismatch
  const recordedPassengers = db
    .prepare('SELECT COUNT(*) AS cnt FROM passengers WHERE inspection_id = ?')
    .get(inspectionId).cnt;
  if (insp.passenger_count > 0 && recordedPassengers > insp.passenger_count) {
    flags.push({
      type: 'PASSENGER_COUNT_MISMATCH',
      severity: 'LOW',
      field: 'passenger_count',
      message: `Passenger records (${recordedPassengers}) exceed declared passenger count (${insp.passenger_count}).`,
      advisory_only: true,
    });
  }

  // Cross-check historical inspections for vehicle
  const prior = db
    .prepare(
      `SELECT id, reference_no, check_post_id, inspection_date, purpose_of_travel, destination
       FROM vehicle_inspections
       WHERE vehicle_id = ? AND id != ?
       ORDER BY inspected_at DESC LIMIT 3`
    )
    .all(insp.vehicle_id, insp.id);
  for (const p of prior) {
    if (p.inspection_date === insp.inspection_date && p.check_post_id === insp.check_post_id) {
      flags.push({
        type: 'POSSIBLE_DUPLICATE',
        severity: 'MEDIUM',
        field: 'reference_no',
        message: `Possible duplicate entry with ${p.reference_no} at the same check post on ${p.inspection_date}.`,
        advisory_only: true,
      });
    }
  }

  return flags;
}

// AI Feature 7: Unusual Inspection Pattern Detection
function detectUnusualPatterns() {
  const db = getDb();
  const patterns = [];

  // 1. Repeat vehicles crossing 2+ check posts in short window
  const repeatVehicles = db
    .prepare(
      `SELECT v.registration_number, v.vehicle_type, COUNT(vi.id) AS total_hits,
              COUNT(DISTINCT vi.check_post_id) AS distinct_posts,
              MIN(vi.inspection_date) AS first_date, MAX(vi.inspection_date) AS last_date
       FROM vehicle_inspections vi
       JOIN vehicles v ON v.id = vi.vehicle_id
       GROUP BY vi.vehicle_id
       HAVING COUNT(vi.id) >= 2
       ORDER BY total_hits DESC LIMIT 8`
    )
    .all();

  for (const rv of repeatVehicles) {
    patterns.push({
      pattern_type: 'REPEAT_VEHICLE_MOVEMENT',
      severity: rv.distinct_posts >= 2 ? 'MEDIUM' : 'LOW',
      title: `Repeat sightings: ${rv.registration_number}`,
      description: `Vehicle (${rv.vehicle_type}) logged ${rv.total_hits} times across ${rv.distinct_posts} check post(s) between ${rv.first_date} and ${rv.last_date}. Review for legitimate commercial/commute vs repeat transit.`,
      advisory_only: true,
    });
  }

  // 2. Check posts with spike in flagged/violation ratio
  const cpRatios = db
    .prepare(
      `SELECT cp.id, cp.name, cp.code,
              COUNT(DISTINCT vi.id) AS total_inspections,
              COUNT(DISTINCT vol.id) AS total_violations
       FROM check_posts cp
       LEFT JOIN vehicle_inspections vi ON vi.check_post_id = cp.id
       LEFT JOIN violations vol ON vol.check_post_id = cp.id
       GROUP BY cp.id
       HAVING total_inspections > 0`
    )
    .all();

  for (const row of cpRatios) {
    const ratio = row.total_violations / Math.max(1, row.total_inspections);
    if (row.total_violations >= 2 && ratio >= 0.35) {
      patterns.push({
        pattern_type: 'HIGH_FLAG_RATE_CHECKPOST',
        severity: 'MEDIUM',
        title: `Elevated review rate: ${row.name}`,
        description: `${row.total_violations} reported violation(s) out of ${row.total_inspections} inspections (${Math.round(
          ratio * 100
        )}%). Consider supervisory check or resource reinforcement.`,
        advisory_only: true,
      });
    }
  }

  // 3. Night-time cash observations
  const nightCash = db
    .prepare(
      `SELECT vi.reference_no, v.registration_number, ci.observed_amount, vi.inspection_time, cp.name AS check_post_name
       FROM cash_inspections ci
       JOIN vehicle_inspections vi ON vi.id = ci.inspection_id
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       WHERE ci.observed_amount >= 50000
         AND (vi.inspection_time >= '21:00' OR vi.inspection_time <= '05:30')`
    )
    .all();

  for (const nc of nightCash) {
    patterns.push({
      pattern_type: 'OFF_HOURS_CASH_OBSERVATION',
      severity: 'HIGH',
      title: `Late-hours cash record: ${nc.registration_number}`,
      description: `₹${Number(nc.observed_amount).toLocaleString('en-IN')} recorded at ${nc.check_post_name} at ${nc.inspection_time} (${nc.reference_no}). Requires supervisory verification of supporting documents.`,
      advisory_only: true,
    });
  }

  return {
    generated_at: new Date().toISOString(),
    disclaimer: AI_DISCLAIMER,
    patterns,
  };
}

// AI Feature 8: Check Post Performance Comparison
function compareCheckPostPerformance() {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT cp.id, cp.code, cp.name, cp.taluk, cp.operational_status, cp.category,
              COUNT(DISTINCT vi.id) AS total_inspections,
              SUM(CASE WHEN vi.status = 'VERIFIED' THEN 1 ELSE 0 END) AS verified_inspections,
              SUM(CASE WHEN vi.status = 'VERIFIED' THEN 1 ELSE 0 END) AS completed_inspections,
              SUM(CASE WHEN vi.status IN ('SUBMITTED','UNDER_VERIFICATION','FLAGGED_FOR_REVIEW') THEN 1 ELSE 0 END) AS pending_verifications,
              SUM(CASE WHEN vi.status IN ('DRAFT','SUBMITTED','UNDER_VERIFICATION','REJECTED','FLAGGED_FOR_REVIEW') THEN 1 ELSE 0 END) AS pending_inspections,
              (SELECT COUNT(*) FROM violations v WHERE v.check_post_id = cp.id) AS reported_violations,
              (SELECT COUNT(*) FROM incidents i WHERE i.check_post_id = cp.id AND i.status != 'CLOSED') AS open_incidents
       FROM check_posts cp
       LEFT JOIN vehicle_inspections vi ON vi.check_post_id = cp.id
       GROUP BY cp.id
       ORDER BY total_inspections DESC`
    )
    .all();

  const avgInsp =
    rows.length > 0
      ? rows.reduce((acc, r) => acc + Number(r.total_inspections || 0), 0) / rows.length
      : 0;

  return {
    average_inspections: Number(avgInsp.toFixed(1)),
    disclaimer: AI_DISCLAIMER,
    check_posts: rows.map((r) => ({
      ...r,
      completion_rate:
        r.total_inspections > 0
          ? Math.round((Number(r.completed_inspections || 0) / Number(r.total_inspections)) * 100)
          : 0,
      relative_activity:
        avgInsp === 0
          ? 'NO_DATA'
          : r.total_inspections >= avgInsp * 1.25
          ? 'ABOVE_AVERAGE'
          : r.total_inspections <= avgInsp * 0.6
          ? 'BELOW_AVERAGE'
          : 'AVERAGE',
    })),
  };
}

// AI Feature 2 & 3: OCR Extraction Helper (filename + text-hint parser with clear prototype status)
// In production, plug in Tesseract/cloud OCR binary inside this function.
function runOcrExtraction({ mode = 'VEHICLE_PLATE', rawText = '', originalFilename = '', documentCategory = '' }) {
  const combined = `${rawText || ''} ${originalFilename || ''}`;
  const upper = combined.toUpperCase();

  // Indian vehicle registration regex (e.g., KA 14 AB 1234 or KA14AB1234 or KA-14-M-5678)
  const plateRegex = /\b([A-Z]{2})[\s\-]?(\d{2})[\s\-]?([A-Z]{1,3})[\s\-]?(\d{4})\b/g;
  const plateMatches = [];
  let match;
  while ((match = plateRegex.exec(upper)) !== null) {
    plateMatches.push(`${match[1]}-${match[2]}-${match[3]}-${match[4]}`);
  }

  // Indian Driving Licence rough pattern
  const dlMatch = upper.match(/\b([A-Z]{2}\d{2}[\s\-]?\d{4}[\s\-]?\d{7})\b/);
  // Date pattern YYYY-MM-DD or DD/MM/YYYY
  const dateMatches = combined.match(/\b(\d{4}-\d{2}-\d{2}|\d{2}[\/\-]\d{2}[\/\-]\d{4})\b/g) || [];
  // Policy/Doc number pattern (separator + digit required so words like INSURANCE are not misread as numbers)
  const docNoRaw = upper.match(/\b(RC|INS|POL|DL|ID)[\s:\-#]+([A-Z0-9][A-Z0-9\-\/]{4,19})\b/);
  const docNoMatch = docNoRaw && /\d/.test(docNoRaw[2]) ? docNoRaw : null;

  const extractedFields = {};

  if (documentCategory === 'DRIVING_LICENCE') {
    extractedFields.document_type = 'Driving Licence';
    extractedFields.doc_category = 'IDENTITY';

    const textLines = (rawText || '').split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const upperLines = textLines.map((line) => line.toUpperCase());

    const dlMatch = upper.match(/\b([A-Z]{2}[\s-]?\d{2}[\s-]?[A-Z0-9]{1,6}[\s-]?\d{6,10})\b/);
    if (dlMatch) {
      const licenceNumber = dlMatch[1].replace(/[^A-Z0-9]/g, '').toUpperCase();
      extractedFields.licence_number = licenceNumber;
      extractedFields.document_number = licenceNumber;
    }

    const nameMatch = upper.match(/(?:NAME|HOLDER)\s*[:\-]\s*([A-Z][A-Z .]{2,60})/);
    if (nameMatch) {
      const name = nameMatch[1].replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
      if (name) extractedFields.driver_name = name;
    } else {
      const nameIndex = upperLines.findIndex((line) => /^(NAME|HOLDER)\b/.test(line));
      if (nameIndex >= 0) {
        const sameLine = upperLines[nameIndex].replace(/^(NAME|HOLDER)\s*[:\-]?\s*/, '').trim();
        const nextLine = upperLines[nameIndex + 1] || '';
        const candidate = sameLine.length >= 3 ? sameLine : nextLine;
        if (/^[A-Z][A-Z .]{2,60}$/.test(candidate)) extractedFields.driver_name = candidate.replace(/\s+/g, ' ').trim();
      }
    }

    const relationMatch = upper.match(/(?:S\/?O|D\/?O|W\/?O)\s*[:\-]?\s*([A-Z][A-Z .]{2,60})/);
    if (relationMatch) extractedFields.relation_name = relationMatch[1].replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');

    const dobMatch = upper.match(/(?:DATE\s+OF\s+BIRTH|DOB|BIRTH)\s*[:\-]?\s*(\d{2}[\/-]\d{2}[\/-]\d{4}|\d{4}-\d{2}-\d{2})/);
    if (dobMatch) {
      const value = dobMatch[1];
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? value
        : (() => { const p = value.match(/^(\d{2})[\/-](\d{2})[\/-](\d{4})$/); return p ? `${p[3]}-${p[2]}-${p[1]}` : ''; })();
      if (iso) extractedFields.date_of_birth = iso;
    }

    const addressIndex = upperLines.findIndex((line) => /^(ADDRESS|ADDRES|RESIDENTIAL ADDRESS)\b/.test(line));
    if (addressIndex >= 0) {
      const sameLine = upperLines[addressIndex].replace(/^(ADDRESS|ADDRES|RESIDENTIAL ADDRESS)\s*[:\-]?\s*/, '').trim();
      const following = upperLines.slice(addressIndex + 1, addressIndex + 3)
        .filter((line) => !/^(VALID|ISSUE|DOB|BLOOD|MOBILE|PHONE|DL NO|LICENCE|NAME|S\/O|D\/O|W\/O)/.test(line));
      const addressParts = sameLine.length >= 10 ? [sameLine] : [sameLine, ...following];
      const address = addressParts.filter((part) => part.length >= 3).join(', ').trim();
      if (address) extractedFields.driver_address = address.replace(/[.\s]+$/, '');
    } else {
      const addressMatch = upper.match(/(?:ADDRESS|ADDRES|RESIDENTIAL ADDRESS)\s*[:\-]\s*([A-Z0-9 ,./#()\-]{10,220})/);
      if (addressMatch) extractedFields.driver_address = addressMatch[1].replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
    }

    const issueMatch = upper.match(/(?:ISSUE\s*(?:DATE)?|ISSUED\s*(?:ON)?|VALID\s*FROM|DOI)\s*[:\-]?\s*(\d{2}[\/-]\d{2}[\/-]\d{4}|\d{4}-\d{2}-\d{2})/);
    if (issueMatch) {
      const value = issueMatch[1];
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? value
        : (() => { const p = value.match(/^(\d{2})[\/-](\d{2})[\/-](\d{4})$/); return p ? `${p[3]}-${p[2]}-${p[1]}` : ''; })();
      if (iso) extractedFields.issue_date = iso;
    }

    const expiryMatch = upper.match(/(?:VALID\s*TILL|VALID\s*UPTO|VALIDITY|EXPIRY(?:\s*DATE)?|EXPIRES?(?:\s*ON)?|TILL)\s*[:\-]?\s*(\d{2}[\/-]\d{2}[\/-]\d{4}|\d{4}-\d{2}-\d{2})/);
    if (expiryMatch) {
      const value = expiryMatch[1];
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? value
        : (() => { const p = value.match(/^(\d{2})[\/-](\d{2})[\/-](\d{4})$/); return p ? `${p[3]}-${p[2]}-${p[1]}` : ''; })();
      if (iso) extractedFields.expiry_date = iso;
    }

    const contactMatch = upper.match(/(?:\+91[\s-]*)?[6-9]\d{9}\b/);
    if (contactMatch) extractedFields.contact = contactMatch[0].replace(/[^0-9+]/g, '').replace(/^\+91/, '');

    const bloodMatch = upper.match(/(?:BLOOD\s*(?:GROUP)?|BG)\s*[:\-]?\s*(A[+-]|B[+-]|AB[+-]|O[+-])/);
    if (bloodMatch) extractedFields.blood_group = bloodMatch[1];

  } else if (mode === 'VEHICLE_PLATE') {
    extractedFields.registration_number = plateMatches[0] || '';

    const makePatterns = [
      ['Toyota', /\bTOYOTA\b|INNOVA|FORTUNER|INNOVA CRYSTA/i],
      ['Maruti Suzuki', /\bMARUTI\b|\bSUZUKI\b|SWIFT|BREZZA|ERTIGA/i],
      ['Hyundai', /\bHYUNDAI\b|CRETA|i20|VENUE/i],
      ['Honda', /\bHONDA\b|CITY|AMAZE/i],
      ['Tata', /\bTATA\b|NEXON|HARRIER/i],
      ['Mahindra', /\bMAHINDRA\b|SCORPIO|XUV|THAR/i],
      ['Kia', /\bKIA\b|SELTOS|SONET|CARENS/i],
      ['Ashok Leyland', /ASHOK\s+LEYLAND/i],
    ];
    for (const [make, pattern] of makePatterns) {
      if (pattern.test(upper)) {
        extractedFields.make = make;
        break;
      }
    }

    const colorMatch = upper.match(/\b(WHITE|BLACK|RED|BLUE|GREY|GRAY|SILVER|GREEN|YELLOW|ORANGE|BROWN|BEIGE|GOLD|MAROON)\b/);
    if (colorMatch) extractedFields.color = colorMatch[1].charAt(0) + colorMatch[1].slice(1).toLowerCase();

    const ownerMatch = combined.match(/(?:OWNER|REGISTERED\s+(?:TO|OWNER)|HOLDER|NAME)\s*[:\-]\s*([A-Z][A-Z .]{2,50})/i);
    if (ownerMatch) extractedFields.owner_name = ownerMatch[1].replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');

    if (/\b(TRUCK|LCV|BUS|AUTO|TWO[ -]?WHEELER|MOTOR CYCLE|SCOOTER)\b/i.test(upper)) {
      if (/\b(TRUCK|LCV)\b/i.test(upper)) extractedFields.vehicle_type = 'LCV';
      else if (/\bBUS\b/i.test(upper)) extractedFields.vehicle_type = 'Bus';
      else if (/\bAUTO\b/i.test(upper)) extractedFields.vehicle_type = 'Auto';
      else extractedFields.vehicle_type = 'Two-Wheeler';
    } else if (/\b(SUV|FORTUNER|SCORPIO|CRETA|THAR|XUV)\b/i.test(upper)) {
      extractedFields.vehicle_type = 'SUV';
    }
  } else {
    if (plateMatches[0]) extractedFields.registration_number = plateMatches[0];

    const makePatterns = [
      ['Toyota', /\bTOYOTA\b|INNOVA|FORTUNER/i],
      ['Maruti Suzuki', /\bMARUTI\b|\bSUZUKI\b|SWIFT|BREZZA|ERTIGA/i],
      ['Hyundai', /\bHYUNDAI\b|CRETA|i20|VENUE/i],
      ['Honda', /\bHONDA\b|CITY|AMAZE/i],
      ['Tata', /\bTATA\b|NEXON|HARRIER/i],
      ['Mahindra', /\bMAHINDRA\b|SCORPIO|XUV|THAR/i],
      ['Kia', /\bKIA\b|SELTOS|SONET|CARENS/i],
    ];
    for (const [make, pattern] of makePatterns) {
      if (pattern.test(upper)) {
        extractedFields.make = make;
        break;
      }
    }

    const colorMatch = upper.match(/\b(WHITE|BLACK|RED|BLUE|GREY|GRAY|SILVER|GREEN|YELLOW|ORANGE|BROWN|BEIGE|GOLD|MAROON)\b/);
    if (colorMatch) extractedFields.color = colorMatch[1].charAt(0) + colorMatch[1].slice(1).toLowerCase();

    const ownerMatch = combined.match(/(?:OWNER|REGISTERED\s+(?:TO|OWNER)|HOLDER|NAME)\s*[:\-]\s*([A-Z][A-Z .]{2,50})/i);
    if (ownerMatch) extractedFields.owner_name = ownerMatch[1].replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');

    if (/\b(SUV|FORTUNER|SCORPIO|CRETA|THAR|XUV)\b/i.test(upper)) extractedFields.vehicle_type = 'SUV';
    else if (/\b(TRUCK|LCV)\b/i.test(upper)) extractedFields.vehicle_type = 'LCV';
    else if (/\bBUS\b/i.test(upper)) extractedFields.vehicle_type = 'Bus';
    else if (/\bAUTO\b/i.test(upper)) extractedFields.vehicle_type = 'Auto';
    else if (/\b(TWO[ -]?WHEELER|MOTOR CYCLE|SCOOTER)\b/i.test(upper)) extractedFields.vehicle_type = 'Two-Wheeler';
    if (dlMatch) extractedFields.licence_number = dlMatch[1].replace(/\s+/g, '').toUpperCase();
    if (!dlMatch) {
      const dlLabeledMatch = upper.match(/(?:DL\s*(?:NO|NUMBER)|LICENCE\s*(?:NO|NUMBER)|LICENSE\s*(?:NO|NUMBER))\s*[:\-]?\s*([A-Z]{2}[\s\-]?\d{2}[\s\-]?\d{4}[\s\-]?\d{7}|[A-Z]{2}[A-Z0-9\s\-]{8,20})/);
      if (dlLabeledMatch) {
        const licenceNumber = dlLabeledMatch[1].replace(/[^A-Z0-9]/g, '').toUpperCase();
        extractedFields.licence_number = licenceNumber;
        extractedFields.document_number = licenceNumber;
      }
    }

    const dlNameMatch = upper.match(/(?:NAME)\s*[:\-]\s*([A-Z][A-Z .]{2,60})/);
    if (dlNameMatch) {
      const name = dlNameMatch[1].replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
      if (name && !/^(OF|ADDRESS|S\/D|D\/O|W\/O|DOB|VALID)/.test(name)) extractedFields.driver_name = name;
    }

    const relationMatch = upper.match(/(?:S\/O|D\/O|W\/O)\s*[:\-]?\s*([A-Z][A-Z .]{2,60})/);
    if (relationMatch) extractedFields.relation_name = relationMatch[1].replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');

    const addressMatch = upper.match(/(?:ADDRESS|ADDRES|RESIDENTIAL ADDRESS)\s*[:\-]\s*([A-Z0-9 ,./#()\-]{8,180})/);
    if (addressMatch) extractedFields.driver_address = addressMatch[1].replace(/\s+/g, ' ').trim().replace(/\s+[A-Z]{2}\d{2}.*$/, '').replace(/[.\s]+$/, '');

    const dobMatch = upper.match(/(?:DATE\s+OF\s+BIRTH|DOB|BIRTH)\s*[:\-]?\s*(\d{2}[\/-]\d{2}[\/-]\d{4}|\d{4}-\d{2}-\d{2})/);
    if (dobMatch) {
      const dobValue = dobMatch[1];
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(dobValue)
        ? dobValue
        : (() => {
            const parts = dobValue.match(/^(\d{2})[\/-](\d{2})[\/-](\d{4})$/);
            return parts ? `${parts[3]}-${parts[2]}-${parts[1]}` : '';
          })();
      if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) extractedFields.date_of_birth = iso;
    }

    const bloodMatch = upper.match(/(?:BLOOD\s*(?:GROUP)?|BG)\s*[:\-]?\s*(A[+-]|B[+-]|AB[+-]|O[+-])/);
    if (bloodMatch) extractedFields.blood_group = bloodMatch[1];
    if (docNoMatch) extractedFields.document_number = `${docNoMatch[1]}-${docNoMatch[2]}`;
    if (dateMatches.length > 0) extractedFields.detected_dates = dateMatches.slice(0, 3);

    const nameMatch = upper.match(/\b(?:NAME OF (?:THE )?(?:HOLDER|INSURED|OWNER)|INSURED NAME|HOLDER NAME|OWNER NAME|NAME)\b\s*[:\-]?\s*\n?\s*([A-Z][A-Z .]{2,50})/);
    if (nameMatch) {
      const name = nameMatch[1].replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
      if (name.length >= 3) extractedFields.driver_name = name;
    }

    const docTypePatterns = [
      { type: 'Driving Licence', category: 'IDENTITY', re: /DRIVING\s+LIC[EE]N[CS]E|\bDL\s*NO\b/ },
      { type: 'Insurance', category: 'VEHICLE', re: /INSURANCE|\bPOLICY\b/ },
      { type: 'Registration Certificate (RC)', category: 'VEHICLE', re: /REGISTRATION\s+CERTIFICATE|CERTIFICATE\s+OF\s+REGISTRATION|\bRC\s+BOOK\b|\bRC\b/ },
      { type: 'Permit', category: 'VEHICLE', re: /\bPERMIT\b/ },
      { type: 'Fitness', category: 'VEHICLE', re: /\bFITNESS\b/ },
      { type: 'PUC', category: 'VEHICLE', re: /POLLUTION|\bPUC\b/ },
      { type: 'Aadhaar', category: 'IDENTITY', re: /AADHAAR|AADHAR|\bUIDAI\b/ },
      { type: 'Voter ID', category: 'IDENTITY', re: /VOTER|ELECTION\s+COMMISSION|\bEPIC\b/ },
      { type: 'Passport', category: 'IDENTITY', re: /PASSPORT/ },
    ];
    const docTypeHit = docTypePatterns.find((p) => p.re.test(upper));
    if (docTypeHit) {
      extractedFields.document_type = docTypeHit.type;
      extractedFields.doc_category = docTypeHit.category;
    }

    const toIsoDate = (s) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const m = s.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
      return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
    };
    const issueMatch = upper.match(/(?:ISSUE\s*(?:DATE)?|ISSUED\s*(?:ON)?|DOI)\s*[:\-]?\s*(\d{2}[\/\-]\d{2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2})/);
    if (issueMatch) {
      const iso = toIsoDate(issueMatch[1]);
      if (iso) extractedFields.issue_date = iso;
    }

    const expiryMatch = upper.match(/(?:VALID\s*TILL|VALID\s*UPTO|VALIDITY|EXPIRY(?:\s*DATE)?|EXPIRES?(?:\s*ON)?|TILL)\s*[:\-]?\s*(\d{2}[\/\-]\d{2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2})/);
    if (expiryMatch) {
      const iso = toIsoDate(expiryMatch[1]);
      if (iso) extractedFields.expiry_date = iso;
    }
  }

  return {
    engine: 'LOCAL_PATTERN_OCR_PROTOTYPE',
    external_ocr_configured: false,
    note:
      'Prototype OCR extracts structured candidates from uploaded text/filename/metadata. Connect Tesseract worker or authorized OCR API in production. Always verify and correct manually before saving.',
    advisory_only: true,
    extracted_fields: extractedFields,
    raw_preview: rawText ? rawText.slice(0, 500) : `Image received: ${originalFilename}`,
    confidence: Object.keys(extractedFields).some((k) => Boolean(extractedFields[k]))
      ? 'MANUAL_REVIEW_REQUIRED'
      : 'NO_PATTERN_DETECTED',
  };
}

module.exports = {
  AI_DISCLAIMER,
  detectPossibleDuplicates,
  categorizeObservation,
  detectInconsistencies,
  detectUnusualPatterns,
  compareCheckPostPerformance,
  runOcrExtraction,
};
