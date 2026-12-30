const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');

const config = require('./config');
const { initDb, getDb } = require('./db');
const { testPgConnection } = require('./pg');
const { seed } = require('./seed');
const { verifyJwtToken } = require('./security');
const { setIo } = require('./services/realtime');
const { startSyncWorker } = require('./services/centralSync');

const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const checkpostRoutes = require('./routes/checkposts');
const inspectionRoutes = require('./routes/inspections');
const personRoutes = require('./routes/persons');
const documentRoutes = require('./routes/documents');
const cashGoodsRoutes = require('./routes/cashGoods');
const violationRoutes = require('./routes/violations');
const incidentRoutes = require('./routes/incidents');
const evidenceRoutes = require('./routes/evidence');
const monitoringRoutes = require('./routes/monitoring');
const notificationRoutes = require('./routes/notifications');
const reportRoutes = require('./routes/reports');
const aiRoutes = require('./routes/ai');
const syncRoutes = require('./routes/sync');

// Initialize DB and auto-seed demo dataset if empty
initDb();
seed({ force: false });

const app = express();
app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || config.corsOrigins.includes(origin) || origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
        return cb(null, true);
      }
      return cb(new Error('Not allowed by CORS policy'));
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Rate limiting on auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again later.' },
});

// Public health check
app.get('/api/health', async (_req, res) => {
  const postgres = await testPgConnection();
  res.json({
    status: 'ok',
    service: 'ECPMS Shivamogga District Police API',
    timestamp: new Date().toISOString(),
    environment: config.nodeEnv,
    postgres,
  });
});

// Global search across key operational tables (authenticated, RBAC scoped)
const { authenticate } = require('./middleware/auth');
app.get('/api/search', authenticate, (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q || q.length < 2) return res.json({ check_posts: [], inspections: [], incidents: [], violations: [] });
  const like = `%${q}%`;
  const db = getDb();

  const check_posts = db
    .prepare('SELECT id, code, name, taluk, operational_status FROM check_posts WHERE name LIKE ? OR code LIKE ? OR taluk LIKE ? LIMIT 6')
    .all(like, like, like);

  const inspectionWhere = ['(vi.reference_no LIKE ? OR v.registration_number LIKE ? OR cp.name LIKE ?)'];
  const inspectionParams = [like, like, like];
  if (req.user.role_code === 'CHECKPOST_OFFICER') {
    const ids = req.user.assignedCheckPostIds || [];
    if (ids.length > 0) {
      inspectionWhere.push(`(vi.check_post_id IN (${ids.map(() => '?').join(',')}) OR vi.inspecting_officer_id = ? OR vi.status = 'VERIFIED')`);
      inspectionParams.push(...ids, req.user.id);
    } else {
      inspectionWhere.push("(vi.inspecting_officer_id = ? OR vi.status = 'VERIFIED')");
      inspectionParams.push(req.user.id);
    }
  }
  const inspections = db
    .prepare(
      `SELECT vi.id, vi.reference_no, v.registration_number, cp.name AS check_post_name, vi.inspection_date,
              vi.status, vi.sync_status, vi.verified_at
       FROM vehicle_inspections vi
       JOIN vehicles v ON v.id = vi.vehicle_id
       JOIN check_posts cp ON cp.id = vi.check_post_id
       WHERE ${inspectionWhere.join(' AND ')}
       ORDER BY vi.inspected_at DESC
       LIMIT 8`
    )
    .all(...inspectionParams);

  const incidents = db
    .prepare(
      `SELECT id, incident_code, title, vehicle_reg, severity, status
       FROM incidents
       WHERE incident_code LIKE ? OR title LIKE ? OR vehicle_reg LIKE ?
       LIMIT 6`
    )
    .all(like, like, like);

  const violations = db
    .prepare(
      `SELECT id, reference_no, category, severity, review_status, case_status
       FROM violations
       WHERE reference_no LIKE ? OR category LIKE ? OR description LIKE ?
       LIMIT 6`
    )
    .all(like, like, like);

  res.json({ check_posts, inspections, incidents, violations });
});

// API Routes
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/check-posts', checkpostRoutes);
app.use('/api/inspections', inspectionRoutes);
app.use('/api/persons', personRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/cash-goods', cashGoodsRoutes);
app.use('/api/violations', violationRoutes);
app.use('/api/incidents', incidentRoutes);
app.use('/api/evidence', evidenceRoutes);
app.use('/api/monitoring', monitoringRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/sync', syncRoutes);

const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io/')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// 404 handler
app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Global error handler (no stack leak in production)
app.use((err, _req, res, _next) => {
  console.error('[SERVER ERROR]', err.message);
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'Uploaded file exceeds the maximum allowed size (10 MB).' });
  }
  const status = err.status || 400;
  return res.status(status).json({ error: err.message || 'Internal server error.' });
});

// Create HTTP server & Socket.IO real-time hub
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: (origin, cb) => {
      if (!origin || config.corsOrigins.includes(origin) || origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
        return cb(null, true);
      }
      return cb(new Error('Socket origin rejected'));
    },
    credentials: true,
  },
});

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication required'));
    const decoded = verifyJwtToken(token);
    const db = getDb();
    const session = db.prepare('SELECT revoked_at, expires_at FROM user_sessions WHERE token_jti = ?').get(decoded.jti);
    if (!session || session.revoked_at || new Date(session.expires_at) < new Date()) {
      return next(new Error('Session invalid'));
    }
    socket.user = decoded;
    return next();
  } catch {
    return next(new Error('Invalid token'));
  }
});

io.on('connection', (socket) => {
  const { sub, role } = socket.user;
  socket.join(`user:${sub}`);
  socket.join(`role:${role}`);
  try {
    const db = getDb();
    const assigned = db
      .prepare('SELECT check_post_id FROM officer_assignments WHERE user_id = ? AND is_active = 1')
      .all(sub);
    for (const row of assigned) socket.join(`post:${row.check_post_id}`);
    if (role === 'ADMIN' || role === 'SENIOR_OFFICER') {
      const posts = db.prepare('SELECT id FROM check_posts').all();
      for (const post of posts) socket.join(`post:${post.id}`);
    }
  } catch (err) {
    console.error('[SOCKET] Failed to join check post rooms:', err.message);
  }
  socket.emit('connected', { message: 'Real-time command link established.', user_id: sub, role });
});

setIo(io);
startSyncWorker(5000);

server.listen(config.port, () => {
  console.log(`================================================================`);
  console.log(` ECPMS Shivamogga District Police API running on port ${config.port}`);
  console.log(` Health check: http://localhost:${config.port}/api/health`);
  console.log(`================================================================`);
});
