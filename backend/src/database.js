const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

// On Render this points at the persistent disk (see render.yaml). Locally it
// defaults to backend/database.sqlite.
const dbPath = process.env.DATABASE_PATH || path.join(__dirname, '..', 'database.sqlite');

// Seed a fresh deployment with bundled grant data the first time it boots
// with an empty disk. After that the database on disk is the source of truth.
const seedPath = path.join(__dirname, '..', 'seed.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
if (!fs.existsSync(dbPath) && fs.existsSync(seedPath)) {
  fs.copyFileSync(seedPath, dbPath);
  console.log(`Seeded database at ${dbPath} from seed.sqlite`);
}

function openDatabase() {
  const conn = new sqlite3.Database(dbPath, (err) => {
    if (err) {
      console.error('Error opening database:', err);
    }
  });
  // Wait for locks instead of failing immediately when the importer (which
  // uses its own connection) is writing.
  conn.configure('busyTimeout', 15000);
  conn.serialize(() => {
    conn.run('PRAGMA journal_mode = WAL');
    conn.run('PRAGMA foreign_keys = ON');
  });
  return conn;
}

// Promise wrapper around a sqlite3 connection.
function wrap(conn) {
  return {
    raw: conn,
    run(sql, params = []) {
      return new Promise((resolve, reject) => {
        conn.run(sql, params, function onRun(err) {
          if (err) return reject(err);
          resolve({ lastID: this.lastID, changes: this.changes });
        });
      });
    },
    get(sql, params = []) {
      return new Promise((resolve, reject) => {
        conn.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
      });
    },
    all(sql, params = []) {
      return new Promise((resolve, reject) => {
        conn.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
      });
    },
    exec(sql) {
      return new Promise((resolve, reject) => {
        conn.exec(sql, (err) => (err ? reject(err) : resolve()));
      });
    },
    close() {
      return new Promise((resolve) => conn.close(() => resolve()));
    },
  };
}

// Shared connection used by the web server's request handlers.
const db = openDatabase();
console.log(`Connected to SQLite database at ${dbPath}`);

module.exports = db;
module.exports.openDatabase = openDatabase;
module.exports.wrap = wrap;
module.exports.dbPath = dbPath;
