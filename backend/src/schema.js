const db = require('./database');

// Idempotent schema setup, run on every boot. The bundled seed.sqlite already
// has these tables; this makes a database created from scratch match it and
// adds tables introduced after the seed was made.
const statements = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS organizations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    website TEXT,
    funder TEXT CHECK(funder IN ('OP', 'CG', 'SFF', 'Manifund', 'User')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    user_submitted INTEGER DEFAULT 0,
    submitted_by INTEGER,
    UNIQUE(name, funder)
  )`,
  `CREATE TABLE IF NOT EXISTS grants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    funder TEXT NOT NULL CHECK(funder IN ('OP', 'CG', 'SFF', 'Manifund')),
    amount REAL NOT NULL,
    currency TEXT DEFAULT 'USD',
    grant_date DATE NOT NULL,
    grant_year INTEGER NOT NULL,
    description TEXT,
    source_url TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (organization_id) REFERENCES organizations(id)
  )`,
  `CREATE TABLE IF NOT EXISTS organization_funders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    funder TEXT NOT NULL CHECK(funder IN ('OP', 'CG', 'SFF', 'Manifund', 'User')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (organization_id) REFERENCES organizations(id),
    UNIQUE(organization_id, funder)
  )`,
  `CREATE TABLE IF NOT EXISTS predictions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    organization_id INTEGER NOT NULL,
    funder TEXT NOT NULL CHECK(funder IN ('OP', 'CG', 'SFF', 'Manifund')),
    prediction_year INTEGER NOT NULL,
    predicted_amount REAL NOT NULL,
    actual_amount REAL,
    prediction_date DATETIME DEFAULT CURRENT_TIMESTAMP,
    resolved BOOLEAN DEFAULT 0,
    resolution_date DATETIME,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (organization_id) REFERENCES organizations(id),
    UNIQUE(user_id, organization_id, funder, prediction_year)
  )`,
  `CREATE TABLE IF NOT EXISTS import_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger TEXT,
    status TEXT NOT NULL,
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    finished_at DATETIME,
    summary TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_grants_org ON grants(organization_id)`,
  `CREATE INDEX IF NOT EXISTS idx_grants_year ON grants(grant_year)`,
  `CREATE INDEX IF NOT EXISTS idx_grants_source ON grants(funder, source_url)`,
  `CREATE INDEX IF NOT EXISTS idx_org_funders_org ON organization_funders(organization_id)`,
  `CREATE INDEX IF NOT EXISTS idx_org_funders_funder ON organization_funders(funder)`,
  `CREATE INDEX IF NOT EXISTS idx_predictions_user ON predictions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_predictions_org ON predictions(organization_id)`,
  `CREATE INDEX IF NOT EXISTS idx_predictions_year ON predictions(prediction_year)`,
  // Every organization should be listed under its own funder so the Market's
  // funder filter finds it (older imports and user submissions skipped this).
  `INSERT OR IGNORE INTO organization_funders (organization_id, funder)
     SELECT id, funder FROM organizations WHERE funder IS NOT NULL`,
  // An import that was running when the server stopped will never finish.
  `UPDATE import_runs SET status = 'interrupted', finished_at = CURRENT_TIMESTAMP
     WHERE status = 'running'`,
];

function ensureSchema() {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      let failed = false;
      statements.forEach((sql) => {
        db.run(sql, (err) => {
          if (err && !failed) {
            failed = true;
            reject(err);
          }
        });
      });
      db.get('SELECT 1', (err) => {
        if (!failed) (err ? reject(err) : resolve());
      });
    });
  });
}

module.exports = ensureSchema;
