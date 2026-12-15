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

// How many proxies sit in front of the app, so req.ip is the visitor's
// address (rate limits count by it). Override with TRUST_PROXY: a hop count,
// true/false, or a list of trusted subnets.
function trustProxySetting(value) {
  if (value === undefined || value === '') return 1;
  if (/^\d+$/.test(value)) return Number(value);
  if (value === 'true' || value === 'false') return value === 'true';
  return value;
}
app.set('trust proxy', trustProxySetting(process.env.TRUST_PROXY));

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

// TEMPORARY: shows, masked, how the server sees the caller's address, to
// check the trust proxy setting on Render. Remove once checked.
app.get('/api/debug/client-ip', (req, res) => {
  const crypto = require('crypto');
  const PRIVATE = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|f[cd]|fe80|::ffff:(10|127|192\.168)\.)/i;
  const tag = (value) => {
    const ip = String(value || '').trim();
    const hash = crypto.createHmac('sha256', process.env.JWT_SECRET).update(ip).digest('hex').slice(0, 8);
    return PRIVATE.test(ip) ? `${hash} (private)` : hash;
  };
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (!/forwarded|real-ip|client-ip|connecting-ip|^cf-|vercel|^via$/i.test(name)) continue;
    if (name === 'x-forwarded-for') headers[name] = String(value).split(',').map(tag);
    else if (name === 'x-forwarded-proto' || name === 'x-forwarded-host') headers[name] = value;
    else if (/^[\d.:a-f]+$/i.test(String(value).trim())) headers[name] = tag(value);
    else headers[name] = '(not an address)';
  }
  res.json({ trustProxy: app.get('trust proxy'), reqIp: tag(req.ip), socket: tag(req.socket.remoteAddress), headers });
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
