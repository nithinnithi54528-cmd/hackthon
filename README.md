# GIS-Enabled Election Check Post Management System for Shivamogga District Police

**Problem Statement:** PS-04 — Anvesana Hackathon (29–30 December 2026)

A centralized, full-stack, role-based web application for managing election check posts, centralized vehicle inspection verification, driver/passenger records, manual document verification, cash/goods/prohibited-material monitoring, suspected violations, incident workflows, protected evidence custody, real-time monitoring, cross-post synchronization, and district-wide analytics.

---

## Key Highlights

- **All 7 Mandatory Modules Implemented** (GIS Mapping, Vehicle Inspection, Driver/Passenger & Document Verification, Cash/Goods & Seizure Records, Violation & Incident Management, Real-Time Monitoring, Command Dashboard & Analytics) plus the **Centralized Check Post Verification & Real-Time Data Synchronization** layer shared by all modules.
- **All Required Application Screens** with functional navigation, validated forms, search, filters, charts, and backend persistence, including dedicated **Centralized Vehicle Inspections**, **Data Synchronization**, and **Centralized Violation Monitoring** screens.
- **34-Table Relational Database** covering all required entities plus verification history, signed identity QR passes, synchronization logs, sessions, system configs, officer messaging, and backup audit logs.
  - Zero-config local runtime via Node.js built-in `node:sqlite` (`server/data/ecpms.db`, WAL mode, `PRAGMA foreign_keys = ON`).
  - Complete **PostgreSQL 15+ / PostGIS 3+** DDL mirror provided in [`database/postgres_postgis_schema.sql`](database/postgres_postgis_schema.sql).
- **Security & Privacy Enforced on the Backend:**
  - `scrypt` password hashing with per-user random salt & `crypto.timingSafeEqual`.
  - Signed JWT tokens backed by revocable server-side `user_sessions` table.
  - Backend RBAC permission checks on every route (`ADMIN`, `SENIOR_OFFICER`, `CHECKPOST_OFFICER`).
  - AES-256-GCM encryption at rest for sensitive ID/contact fields with role-based PII masking.
  - Protected private evidence uploads (allowlist MIME/extension, UUID filenames, non-static route) with SHA-256 integrity hashing and verification endpoint.
  - Helmet security headers, CORS restrictions, auth rate limiting, CSV formula-injection neutralization, immutable `audit_logs` and append-only `inspection_history`, and hot database backup snapshots (`VACUUM INTO`).
- **Aadhaar Identity Match & Signed QR Verification Pass:** When an Aadhaar document is recorded against a linked driver/passenger, the holder name and 12-digit Aadhaar number must both match that person's recorded name and Aadhaar ID. Only a matched `VERIFIED` Aadhaar issues an HMAC-signed QR pass (`identity_verification_passes`), viewable/downloadable/printable by logged-in officers. The public QR lookup requires the valid signature and exposes only masked Aadhaar and minimal verification metadata; raw Aadhaar is stored AES-256-GCM encrypted.
- **Real-Time Communication:** Socket.IO live updates for inspection create/update/submit/verify/correction, sync status, violation create/review, unresolved-vehicle arrival alerts, notifications, incidents, check post status, operational updates, and Officer ↔ Command messaging.
- **Ethical AI Decision-Support (Advisory Only):**
  - Duplicate vehicle detection, OCR plate/document candidate extraction (prototype pattern engine ready for Tesseract), inconsistency detection, observation categorization, unusual pattern detection, and check post performance comparison.
  - AI **never** establishes a violation, declares guilt, or authorizes a seizure.

---

## Centralized Verification & Real-Time Data Synchronization

All modules share one central district database. No isolated per-post inspection records are stored in the browser and no `localStorage` is used for permanent operational data.

### Verification Workflow

Every inspection carries a unique reference ID and the originating check post ID. Auto-captured metadata includes check post name/ID, police station, inspecting officer, date/time, vehicle registration/category, driver details, authorized passenger details, document checklist statuses, observations, and suspected violations.

| Status | Meaning |
|--------|---------|
| `DRAFT` | Saved by check post officer, not yet submitted |
| `SUBMITTED` | Submitted and waiting for supervisory verification |
| `UNDER_VERIFICATION` | Verification started by an authorized officer |
| `VERIFIED` | Approved by an authorized officer; locked and synchronized to all authorized check posts |
| `REJECTED` | Rejected by an authorized officer with remarks; may be corrected and resubmitted |
| `FLAGGED_FOR_REVIEW` | Escalated for supervisory review; may be verified/rejected after review |

- Only officers holding the `inspections:verify` permission (`ADMIN`, `SENIOR_OFFICER`) can mark a record `UNDER_VERIFICATION`, `VERIFIED`, `REJECTED`, or `FLAGGED_FOR_REVIEW`.
- `VERIFIED` records are immutable. Corrections are appended as `CORRECTION_ADDED` events in `inspection_history` without overwriting the original record.
- `inspection_history` and `audit_logs` are append-only (database triggers block `UPDATE`/`DELETE`) and record who created, submitted, verified, corrected, and flagged each inspection.

### Cross-Post Synchronization

- When an inspection is `VERIFIED`, synchronization jobs fan out to every other active/authorized check post (`synchronization_logs`, one row per target check post, excluding the origin post).
- Each inspection `sync_status` is computed from target deliveries: `NOT_APPLICABLE`, `PENDING`, `SYNCED`, `PARTIAL`, or `FAILED`.
- Failed deliveries retry automatically via a background worker with exponential backoff: `5s → 15s → 30s → 60s → 120s → 300s`; authorized supervisors can also trigger manual retries (`POST /api/sync/retry`).
- Real-time events (`inspection:verified`, `sync:status`, `notification:new`, `vehicle:unresolved-alert`) auto-refresh open screens across devices and locations.
- Any authorized check post can search by vehicle registration number and view prior inspection details, originating post, date/time, officer, verification status, pending document verifications, and unresolved violations/cases without re-entry.
- A new inspection for an existing vehicle is automatically linked via `previous_inspection_id`; earlier records are never overwritten.

### Vehicle History

`GET /api/inspections/vehicle-history/:reg` returns previous inspection count, verified records, previous check posts, pending document verifications, unresolved violations/cases, last inspection, and the complete linked inspection timeline. On arrival, the new-inspection form auto-detects prior history and displays it before the officer proceeds.

### Centralized Violation Monitoring

- Suspected violations start as `PENDING_REVIEW` and are **never automatically treated as confirmed**.
- Case statuses: `PENDING_REVIEW`, `UNDER_REVIEW`, `CONFIRMED`, `RESOLVED`, `DISMISSED`; unresolved/pending cases remain visible across all authorized posts.
- Supervisory decisions require the `violations:review` permission plus mandatory supervisory remarks, recorded in `violations` and `audit_logs`.
- Violations can be promoted into incidents while preserving the suspected matter until review.

### Real-Time Notifications

- All authorized posts are notified when an inspection is verified, including originating check post, inspection reference, and sync status.
- An arriving vehicle with unresolved cases triggers a `vehicle:unresolved-alert` toast/notification for the inspecting officer.
- Sync failures are tracked in the synchronization log and surfaced on the Data Synchronization screen.

### Module 7 Command Dashboard & Reports

- KPIs: active check posts, vehicles inspected, verified inspections, pending verifications, synchronized records, draft inspections, unresolved violation cases, last successful sync, reported violations, pending cases, cash-related incidents, goods-related records.
- Check-post-wise and vehicle-category-wise statistics; verification status breakdown; highest activity check posts; police-station-wise performance; daily trend.
- Reports: `daily`, `weekly`, `monthly`, `custom` date range, `checkpost`, `station`, `vehicle`, `violation`, and `historical` with CSV/JSON export and print.

### Related API Endpoints

- `POST /api/inspections` — create draft or submit inspection (history/duplicate lookup, linked previous inspection, documents, driver/passengers, optional suspected violation)
- `GET /api/inspections` — filters: `q`, `check_post_id`, `status`, `sync_status`, `date_from`, `date_to`
- `GET /api/inspections/:id`, `GET /api/inspections/:id/history`, `GET /api/inspections/vehicle-history/:reg`, `GET /api/inspections/check-duplicate`
- `PATCH /api/inspections/:id` — update draft/rejected inspection
- `POST /api/inspections/:id/submit` — submit draft/rejected inspection
- `POST /api/inspections/:id/start-verification` — move submitted record to `UNDER_VERIFICATION`
- `POST /api/inspections/:id/verify` — decision `VERIFIED` / `REJECTED` / `FLAGGED_FOR_REVIEW` with mandatory remarks
- `POST /api/inspections/:id/corrections` — append authorized correction to a verified record
- `GET /api/sync/summary`, `GET /api/sync/logs`, `POST /api/sync/retry`
- `GET /api/violations`, `POST /api/violations`, `PATCH /api/violations/:id/review`, `POST /api/violations/:id/promote`
- `GET /api/reports/dashboard`, `GET /api/reports/generate`

### Key Database Tables

`check_posts`, `vehicles`, `vehicle_inspections`, `drivers`, `passengers`, `identity_documents`, `vehicle_documents`, `document_verifications`, `violations`, `incidents`, `users` (officers), `inspection_history`, `synchronization_logs`, `notifications`, `audit_logs`, plus stations, assignments, cash/goods, seizures, evidence, operational updates, messages, sessions, configs, backups, and supervisory approvals. Every inspection row stores a unique `reference_no` and `check_post_id` (originating check post).

### Stack Transparency

- **Frontend (implemented):** React 18, TypeScript, Tailwind CSS, Leaflet GIS, Recharts, Socket.IO client, Vite.
- **Backend (implemented):** Node.js + Express REST API, Socket.IO WebSockets, built-in `node:sqlite` for zero-config local execution, JWT/scrypt/AES-256-GCM security.
- **PostgreSQL/PostGIS:** The requested production database design is provided as a full reference DDL with PostGIS geometry columns in [`database/postgres_postgis_schema.sql`](database/postgres_postgis_schema.sql). The running prototype uses the mirrored SQLite schema so the app starts without external database setup; the FastAPI/Python service was not used because the existing application was extended in place on Node/Express.

---

## Demo Accounts (Clearly Labelled Hackathon Sample Data)

| Role | Username | Password | Scope |
|------|----------|----------|-------|
| **Administrator** | `admin` | `Admin@2026` | Full system admin, users, roles, audit logs, backups, verification |
| **Senior Police Officer (SP)** | `sp.shivamogga` | `Senior@2026` | District command dashboard, GIS, check post management, verification, sync retry, violation review, incident assignment & approvals |
| **Senior Police Officer (DySP)** | `dysp.sagar` | `Senior@2026` | Supervisory oversight, verification, violation review, assigned incidents & approvals |
| **Senior Police Officer — Arjun Kumar (Test)** | `senior.arjun` | `Senior@2026` | District verification, GIS, incident assignment & supervisory review |
| **Check Post Officer — Aarav Kulkarni** | `officer.tunga` | `Officer@2026` | Tunga Bridge — inspections, docs & incidents |
| **Check Post Officer — Meera Joshi** | `officer.sagar` | `Officer@2026` | Sagar Jog Corridor |
| **Check Post Officer — Rohan Shetty** | `officer.bhadravathi` | `Officer@2026` | Bhadravathi NH-69 |
| **Check Post Officer — Nikhil Desai** | `officer.shivamogga` | `Officer@2026` | Gajanur Dam Road |
| **Check Post Officer — Priya Hegde** | `officer.agumbe` | `Officer@2026` | Agumbe Ghat Approach |
| **Check Post Officer — Sagar Patil** | `officer.shikaripura` | `Officer@2026` | Shikaripura–Shiralkoppa Border |
| **Check Post Officer — Kavya Rao** | `officer.soraba` | `Officer@2026` | Soraba North Entry |
| **Check Post Officer — Manish Gowda** | `officer.hosanagara` | `Officer@2026` | Hosanagara Ghat Junction |
| **Check Post Officer — Divya Nayak** | `officer.channagiri` | `Officer@2026` | Channagiri Connector |
| **Check Post Officer — Akash Naik** | `officer.harige` | `Officer@2026` | Harige Industrial Bypass |

> **Transparency Notes:**
> - All Shivamogga District check post coordinates, boundary polygon, and corridor polylines are **clearly labelled sample/approximate demonstration locations**, not official police locations.
> - Document verification uses a **manual officer workflow** (no external Vahan/Sarathi/UIDAI API is connected in this prototype).
> - Simulated traffic pulses from the Live Monitoring screen are explicitly tagged as **Simulated / Demo**.
> - Only the check post officer role (`inspections:create`) can create new inspections; senior officers verify, review, and manage synchronization.
> - Check Post Officers can also register new check posts and are auto-assigned to posts they create; officer assignment management remains restricted to Admin and Senior Officers.

---

## Render Deployment

1. Push this repository to GitHub.
2. In Render, create a **Blueprint** from `render.yaml`.
3. Set `CORS_ORIGIN` to the public Render URL, for example `https://ecpms-shivamogga.onrender.com`.
4. Set `PII_ENCRYPTION_KEY` to exactly 64 hexadecimal characters.
5. Set `JWT_SECRET` to a strong random value.
6. Use the configured `/var/data` persistent disk for SQLite database, uploads, and backups.

The Render web service serves both the React client and Express API from one public HTTPS URL.

## Production Security Before Real Use

- Set a random `JWT_SECRET` of at least 32 characters.
- Set `PII_ENCRYPTION_KEY` to exactly 64 hexadecimal characters.
- Run the server only behind HTTPS/TLS and restrict `CORS_ORIGIN` to approved application origins.
- Replace or disable all seeded sample accounts; do not use them with real personal data.
- Verify database backups, encryption-key rotation procedures, upload storage permissions, and evidence integrity checks.
- The OCR workflow is manual candidate extraction, not an official government database verification.

## Complete End-to-End Demo Scenario

1. Sign in as a senior officer and assign a check post to a check post officer.
2. Sign in as the assigned officer, open the vehicle inspection form, and verify the assigned post name and coordinates appear automatically.
3. Capture or upload a vehicle photo, enter/confirm OCR candidate details, and save/submitting the inspection.
4. Open Document Verification and verify RC, insurance, and identity documents manually. For an Aadhaar document, enter the name on Aadhaar and 12-digit number for the linked driver/passenger: a mismatch is flagged/blocked from `VERIFIED`, while a match set to `VERIFIED` generates a signed QR pass (download/print, or scan to open the public masked verification page).
5. Record cash/goods or suspected prohibited material and attach a photo/video/evidence file.
6. Report a suspected violation, promote or review it, and attach an incident/evidence record.
7. Switch to the senior officer/Admin account and confirm the incident, alert, evidence, and dashboard updates.

## Verification Checklist

- [ ] Check Post Officers can view and update only assigned check posts.
- [ ] Senior Officers/Admins can view district-wide posts and active-status filters.
- [ ] Required vehicle, driver, document, and cash fields reject invalid or missing entries.
- [ ] Records show officer name, badge/reference, date, time, and check-post location.
- [ ] Verified inspections remain immutable; corrections use the authorized correction/new-linked-inspection workflow.
- [ ] Evidence uploads pass extension, MIME, and file-signature verification.
- [ ] Evidence SHA-256 integrity verification reports `intact: true`.
- [ ] OCR/Tesseract candidates are clearly labelled and manually confirmed.
- [ ] Maps and dashboards clearly label all seeded and approximate data as sample/demo.
- [ ] Simulated live pulses are labelled `SIMULATED` and cannot be mistaken for real incidents.
- [ ] Production secrets are supplied through environment variables and HTTPS is enabled before real use.
- [ ] Sample accounts are disabled or replaced before real operational use.

## Running Locally

### 1. Backend Server (Port 5000)

```powershell
cd server
npm install
# Optional: copy .env.example to .env and customize secrets
node src/seed.js   # Automatically runs on first start if DB is empty
npm start
```

Health check: `http://localhost:5000/api/health`

### 2. Frontend Client (Port 5173)

```powershell
cd client
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. Vite proxies `/api` and `/socket.io` directly to `http://localhost:5000`.

### 3. Production Build

```powershell
cd client
npm run build
```

### 4. Re-seed Clean Demo Dataset

```powershell
cd server
node src/seed.js --force
```

### 5. Supabase PostgreSQL/PostGIS Schema

```bash
psql -U postgres -d ecpms -f database/postgres_postgis_schema.sql
```

For Supabase, run `database/postgres_postgis_schema.sql` in **Dashboard → SQL Editor**. It creates the PostgreSQL/PostGIS tables and enables RLS while denying direct `anon` and `authenticated` table access. The browser publishable key is not a database password and cannot execute DDL through `/rest/v1`.

**Backend connection status:** this prototype's Express API still uses `node:sqlite` (`server/data/ecpms.db`) and SQLite-specific synchronous queries. Running the schema creates the Supabase tables, but does not move the API to Supabase. To complete that connection, the API needs a PostgreSQL data-layer migration and a server-only database connection string (`DATABASE_URL`) stored in `server/.env`; never put that string or a `service_role` key in the client. Keep using the existing local API until that migration is complete.

---

## End-to-End Hackathon Demonstration Flow

1. Sign in as **`admin`** → inspect Users, Roles & Permissions matrix, Audit Logs, and create/verify a SHA-256 Database Backup.
2. Sign in as **`sp.shivamogga`** → explore the **Command Dashboard** (8 core KPIs + synchronized-records strip, verification status breakdown, highest activity check posts, Recharts trends, AI pattern advisories) and **GIS Map View**.
3. Open **Reports & Analytics** → generate daily/weekly/monthly/custom date-range, check post-wise, station-wise, vehicle-wise, violation-wise, and historical reports; export CSV/JSON or print.
4. Sign in as **`officer.tunga`** → open **Vehicle Inspections** → click **New Vehicle Inspection** → enter registration `KA-14-M-4821` and blur the field → observe prior central history, previous check posts, pending docs, unresolved cash case, and duplicate advisory.
5. Complete vehicle/driver/passenger details, document checklist (with pending statuses), observations, optionally report a suspected violation (recorded as `PENDING_REVIEW`), and click **Submit for Verification** → new unique reference ID is created and linked to the vehicle's history without overwriting prior records.
6. Open **Cross-post vehicle history** on any row to view the complete linked timeline; use **New Inspection for this Vehicle** to prefill and create a linked inspection.
7. Switch to **`sp.shivamogga`** → open the submitted inspection from **Vehicle Inspections** → enter verification remarks → click **Verify & Synchronize** → record locks as `VERIFIED` and the UI shows per-target cross-post sync results (all authorized posts, excluding origin).
8. Open **Data Synchronization** → review sync summary KPIs, per-target delivery log, attempts, timestamps, auto-retry worker, and use **Retry Pending / Failed** if any failures exist.
9. Open **Violations** → review centralized violation monitoring summary, filter unresolved/pending cases, record a supervisory decision with remarks, or promote a case to an incident.
10. Sign in as **`officer.sagar`** (a different check post) → open **Vehicle Inspections** → search by `KA-14-M-4821` → the verified inspection from the originating post appears with `Verified` and `Synced` status; review **Cross-post vehicle history** → start a new linked inspection.
11. Open **Alerts** → acknowledge verification/sync/unresolved-vehicle notifications; open **Live Monitoring** → view verified/pending/synchronized counts and test real-time operational updates or **Simulate Demo Pulse**.
