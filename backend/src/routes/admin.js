const express = require('express');
const db = require('../database');
const authMiddleware = require('../middleware/auth');
const { requireAdmin } = require('../middleware/auth');
const { runAllScrapers, importUploadedCGCsv, isRunning } = require('../../scrapers/run-scrapers');

const router = express.Router();

router.use(authMiddleware, requireAdmin);

router.get('/imports', (req, res) => {
  db.all(
    'SELECT id, trigger, status, started_at, finished_at, summary FROM import_runs ORDER BY id DESC LIMIT 20',
    [],
    (err, rows) => {
      if (err) {
        return res.status(500).json({ error: 'Failed to fetch import history' });
      }
      res.json({
        running: isRunning(),
        runs: rows.map((r) => ({ ...r, summary: r.summary ? JSON.parse(r.summary) : null })),
      });
    }
  );
});

// Starts a full import in the background.
router.post('/import', (req, res) => {
  if (isRunning()) {
    return res.status(409).json({ error: 'An import is already running' });
  }
  runAllScrapers({ trigger: `admin:${req.user.username}` });
  res.status(202).json({ message: 'Import started' });
});

// Imports a Coefficient Giving grants CSV sent as the request body.
router.post(
  '/import/cg-csv',
  express.text({ type: ['text/csv', 'text/plain', 'application/octet-stream'], limit: '25mb' }),
  async (req, res) => {
    if (typeof req.body !== 'string' || req.body.trim() === '') {
      return res.status(400).json({ error: 'Send the CSV file as the request body' });
    }
    if (isRunning()) {
      return res.status(409).json({ error: 'An import is already running; try again when it finishes' });
    }
    const run = await importUploadedCGCsv(req.body);
    if (run.status !== 'ok') {
      return res.status(400).json({ error: run.summary.error || 'Import failed', run });
    }
    res.json(run);
  }
);

module.exports = router;
