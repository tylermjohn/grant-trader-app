require('dotenv').config();
const express = require('express');
const cors = require('cors');

const db = require('./database');
const ensureSchema = require('./schema');
const startScheduler = require('./scheduler');
const authRoutes = require('./routes/auth');
const organizationsRoutes = require('./routes/organizations');
const predictionsRoutes = require('./routes/predictions');
const usersRoutes = require('./routes/users');
const adminRoutes = require('./routes/admin');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set; refusing to start');
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json({ limit: '100kb' }));

app.use('/api/auth', authRoutes);
app.use('/api/organizations', organizationsRoutes);
app.use('/api/predictions', predictionsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/admin', adminRoutes);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Public summary of the data and the last import, for monitoring.
app.get('/api/status', (req, res) => {
  db.all(
    `SELECT funder, COUNT(*) AS grants, MAX(grant_date) AS latest_grant
     FROM grants GROUP BY funder ORDER BY funder`,
    [],
    (err, funders) => {
      if (err) return res.status(500).json({ error: 'Failed to read status' });
      db.get(
        `SELECT
           (SELECT COUNT(*) FROM users) AS users,
           (SELECT COUNT(*) FROM predictions) AS predictions,
           (SELECT COUNT(*) FROM organizations) AS organizations`,
        [],
        (countErr, counts) => {
          if (countErr) return res.status(500).json({ error: 'Failed to read status' });
          db.get(
            'SELECT trigger, status, started_at, finished_at, summary FROM import_runs ORDER BY id DESC LIMIT 1',
            [],
            (runErr, run) => {
              if (runErr) return res.status(500).json({ error: 'Failed to read status' });
              let sources = null;
              if (run && run.summary) {
                const summary = JSON.parse(run.summary);
                sources = Object.fromEntries(
                  Object.entries(summary.sources || {}).map(([name, s]) => [
                    name,
                    s.ok ? 'ok' : `failed: ${s.error}`,
                  ])
                );
              }
              res.json({
                ...counts,
                funders,
                lastImport: run
                  ? { trigger: run.trigger, status: run.status, startedAt: run.started_at, finishedAt: run.finished_at, sources }
                  : null,
              });
            }
          );
        }
      );
    }
  );
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request too large' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON' });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

ensureSchema()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      startScheduler();
    });
  })
  .catch((err) => {
    console.error('Database setup failed:', err);
    process.exit(1);
  });
