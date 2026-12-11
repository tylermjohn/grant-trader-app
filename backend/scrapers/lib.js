const axios = require('axios');

const USER_AGENT = 'GrantTrader/1.0 (+https://grant-trader.vercel.app)';

const http = axios.create({
  timeout: 60000,
  headers: { 'User-Agent': USER_AGENT },
  // Callers check the status themselves so they can report it.
  validateStatus: () => true,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// RFC 4180 CSV parser: handles quoted fields, escaped quotes ("") and
// newlines inside quoted fields.
function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = text.replace(/^﻿/, '');

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows
    .map((r) => r.map((f) => f.trim()))
    .filter((r) => r.some((f) => f !== ''));
}

// "$1,234", "1234.5", "$1.2M", "$300k" -> number (NaN if none found).
// With requireDollar, only a figure preceded by "$" counts.
function parseMoney(text, { requireDollar = false } = {}) {
  if (text === null || text === undefined) return NaN;
  const pattern = requireDollar
    ? /\$\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(k|thousand|mm|million|m)(?![a-z]))?/i
    : /\$?\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(k|thousand|mm|million|m)(?![a-z]))?/i;
  const m = String(text).match(pattern);
  if (!m) return NaN;
  let amount = parseFloat(m[1].replace(/,/g, ''));
  const unit = (m[2] || '').toLowerCase();
  if (unit === 'k' || unit === 'thousand') amount *= 1e3;
  if (unit === 'm' || unit === 'mm' || unit === 'million') amount *= 1e6;
  return amount;
}

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function isoDate(y, m, d) {
  const date = new Date(Date.UTC(y, m, d));
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

// Parses the date formats grant databases use, in UTC, and returns
// "YYYY-MM-DD" or null. "Month YYYY" maps to the last day of that month.
function parseDate(text) {
  if (!text) return null;
  const s = String(text).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
  if (m) {
    return m[3]
      ? isoDate(+m[1], +m[2] - 1, +m[3])
      : isoDate(+m[1], +m[2], 0);
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) {
    const year = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return isoDate(year, +m[1] - 1, +m[2]);
  }
  m = s.match(/^([A-Za-z]{3,})\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})$/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()] !== undefined) {
    const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
    return m[2] ? isoDate(+m[3], month, +m[2]) : isoDate(+m[3], month + 1, 0);
  }
  m = s.match(/^(\d{4})$/);
  if (m) return isoDate(+m[1], 11, 31);
  return null;
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

// Finds the organization for (name, funder), creating it if needed, and makes
// sure it is listed under that funder.
async function findOrCreateOrg(conn, { name, funder, description, website }) {
  let org = await conn.get(
    'SELECT id FROM organizations WHERE name = ? AND funder = ?',
    [name, funder]
  );
  if (!org) {
    const result = await conn.run(
      'INSERT INTO organizations (name, description, website, funder) VALUES (?, ?, ?, ?)',
      [name, description || null, website || null, funder]
    );
    org = { id: result.lastID, created: true };
  }
  await conn.run(
    'INSERT OR IGNORE INTO organization_funders (organization_id, funder) VALUES (?, ?)',
    [org.id, funder]
  );
  return org;
}

async function inTransaction(conn, fn) {
  await conn.run('BEGIN IMMEDIATE');
  try {
    const result = await fn();
    await conn.run('COMMIT');
    return result;
  } catch (err) {
    await conn.run('ROLLBACK').catch(() => {});
    throw err;
  }
}

module.exports = {
  USER_AGENT,
  http,
  sleep,
  parseCSV,
  parseMoney,
  parseDate,
  todayISO,
  findOrCreateOrg,
  inTransaction,
};
