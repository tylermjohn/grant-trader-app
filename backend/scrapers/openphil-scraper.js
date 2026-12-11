// Coefficient Giving (formerly Open Philanthropy) grants importer.
//
// CG publishes its grants database as a CSV. Its website sits behind a
// Cloudflare rule that refuses automated clients, so the scheduled download
// may be refused; the import then reports that, and an admin can download the
// CSV in a browser and upload it from the Admin page (importCGCsv).
const { http, parseCSV, parseMoney, parseDate, findOrCreateOrg, inTransaction } = require('./lib');

const DEFAULT_CSV_URL =
  'https://coefficientgiving.org/wp-content/uploads/Coefficient-Giving-Grants-Archive.csv';
const FUNDER = 'CG';
const SOURCE_URL = 'https://coefficientgiving.org/funds/';

async function scrapeOpenPhilGrants(conn) {
  const url = process.env.CG_CSV_URL || DEFAULT_CSV_URL;
  console.log(`[CG] Downloading ${url}`);
  const response = await http.get(url, { responseType: 'text', transformResponse: (d) => d });
  const body = typeof response.data === 'string' ? response.data : '';
  if (response.status !== 200 || /^\s*</.test(body)) {
    throw new Error(
      `Coefficient Giving refused the CSV download (HTTP ${response.status}). ` +
        'Download the grants CSV in a browser and upload it from the Admin page.'
    );
  }
  return importCGCsv(conn, body);
}

function findColumn(header, patterns, exclude = []) {
  return header.findIndex(
    (h, i) => !exclude.includes(i) && patterns.some((p) => p.test(h))
  );
}

// Imports CG grants from CSV text. The CSV is CG's whole grants database, so
// the stored CG grants are replaced with its contents; that keeps renamed
// grantees and corrected amounts in step with CG. A file much smaller than
// what is stored is refused, in case it was cut short.
async function importCGCsv(conn, csvText) {
  const rows = parseCSV(csvText);
  if (rows.length < 2) throw new Error('The CSV has no data rows');

  const header = rows[0].map((h) => h.toLowerCase());
  let col = {
    org: findColumn(header, [/organi[sz]ation/, /grantee/, /recipient/]),
    amount: findColumn(header, [/amount/]),
    date: findColumn(header, [/date/, /^year$/]),
  };
  col.focus = findColumn(header, [/focus/, /cause/, /area/, /fund/, /program/], [col.org, col.amount, col.date]);
  col.title = findColumn(header, [/grant/, /title/, /name/], [col.org, col.amount, col.date, col.focus]);
  if (col.org < 0 || col.amount < 0 || col.date < 0) {
    // Layout of the old Open Philanthropy export
    col = { title: 0, org: 1, focus: 2, amount: 3, date: 4 };
  }

  const grants = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const name = (r[col.org] || r[col.title] || '').replace(/\s+/g, ' ').trim();
    const amount = parseMoney(r[col.amount]);
    const date = parseDate(r[col.date]);
    if (!name || !(amount > 0) || !date) {
      skipped++;
      continue;
    }
    grants.push({ name, amount, date, year: Number(date.slice(0, 4)), focus: (r[col.focus] || '').trim() });
  }

  const { n: stored } = await conn.get('SELECT COUNT(*) AS n FROM grants WHERE funder = ?', [FUNDER]);
  if (grants.length < stored * 0.9) {
    throw new Error(
      `The CSV has ${grants.length} usable grants but ${stored} are stored; refusing to replace them with a shorter list`
    );
  }

  const stats = { rows: rows.length - 1, skipped, grants: grants.length, previously: stored, newOrganizations: 0 };
  await inTransaction(conn, async () => {
    await conn.run('DELETE FROM grants WHERE funder = ?', [FUNDER]);
    for (const g of grants) {
      const org = await findOrCreateOrg(conn, { name: g.name, funder: FUNDER, description: g.focus });
      if (org.created) stats.newOrganizations++;
      await conn.run(
        `INSERT INTO grants (organization_id, funder, amount, grant_date, grant_year, description, source_url)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [org.id, FUNDER, g.amount, g.date, g.year, g.focus || null, SOURCE_URL]
      );
    }
  });

  console.log(`[CG] ${JSON.stringify(stats)}`);
  return stats;
}

module.exports = scrapeOpenPhilGrants;
module.exports.importCGCsv = importCGCsv;
