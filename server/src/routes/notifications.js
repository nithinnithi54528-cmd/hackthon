const express = require('express');
const { getDb } = require('../db');
const { authenticate } = require('../middleware/auth');
const { safeInt } = require('../middleware/validate');

const router = express.Router();
router.use(authenticate);

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM notifications
       WHERE user_id = ? OR target_role = ? OR (user_id IS NULL AND target_role IS NULL)
       ORDER BY id DESC LIMIT 100`
    )
    .all(req.user.id, req.user.role_code);
  const unread = rows.filter((r) => !r.is_read).length;
  res.json({ notifications: rows, unread_count: unread });
});

router.patch('/:id/read', (req, res) => {
  const id = safeInt(req.params.id);
  const db = getDb();
  db.prepare(
    'UPDATE notifications SET is_read = 1 WHERE id = ? AND (user_id = ? OR target_role = ? OR (user_id IS NULL AND target_role IS NULL))'
  ).run(id, req.user.id, req.user.role_code);
  res.json({ message: 'Marked as read.' });
});

router.post('/mark-all-read', (req, res) => {
  const db = getDb();
  db.prepare(
    'UPDATE notifications SET is_read = 1 WHERE user_id = ? OR target_role = ? OR (user_id IS NULL AND target_role IS NULL)'
  ).run(req.user.id, req.user.role_code);
  res.json({ message: 'All notifications marked as read.' });
});

module.exports = router;
