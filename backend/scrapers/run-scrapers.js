// Runs every importer, then resolves predictions whose year is settled.
// Used by the daily schedule, the Admin page and `npm run scrape`.
require('dotenv').config();
const { openDatabase, wrap } = require('../src/database');
const scrapeOpenPhilGrants = require('./openphil-scraper');
const { importCGCsv } = require('./openphil-scraper');
const scrapeSFFGrants = require('./sff-scraper');
const scrapeManifundGrants = require('./manifund-scraper');
const { inTransaction } = require('./lib');

const SOURCES = [
  ['CG', scrapeOpenPhilGrants],
  ['SFF', scrapeSFFGrants],
  ['Manifund', scrapeManifundGrants],
];

// Days after a year ends before its predictions resolve, to let funders
// publish late grants.
const GRACE_DAYS = Number(process.env.RESOLVE_GRACE_DAYS || 90);

let running = null;

function isRunning() {
  return running !== null;
}

// Runs fn with a dedicated database connection, recorded as an import run.
// Only one run happens at a time; a second caller gets the running one's
// promise.
function withImportRun(trigger, fn) {
  if (running) return running;
  running = (async () => {
    const conn = wrap(openDatabase());
    const { lastID: runId } = await conn.run(
      "INSERT INTO import_runs (trigger, status) VALUES (?, 'running')",
      [trigger]
    );
    const summary = { sources: {} };
    let status = 'ok';
    try {
      status = await fn(conn, summary);
      summary.predictions = await resolvePredictions(conn);
      summary.organizationsRemoved = await removeEmptyOrganizations(conn);
    } catch (err) {
      status = 'failed';
      summary.error = err.message;
      console.error(`[import] ${trigger} failed:`, err);
    } finally {
      await conn
        .run(
          'UPDATE import_runs SET status = ?, finished_at = CURRENT_TIMESTAMP, summary = ? WHERE id = ?',
          [status, JSON.stringify(summary), runId]
        )
        .catch((err) => console.error('[import] could not record the run:', err));
      await conn.close();
    }
    console.log(`[import] ${trigger} finished: ${status}`);
    return { id: runId, status, summary };
  })().finally(() => {
    running = null;
  });
  return running;
}

function runAllScrapers({ trigger = 'manual' } = {}) {
  return withImportRun(trigger, async (conn, summary) => {
    let failures = 0;
    for (const [name, scrape] of SOURCES) {
      try {
        summary.sources[name] = { ok: true, ...(await scrape(conn)) };
      } catch (err) {
        failures++;
        summary.sources[name] = { ok: false, error: err.message };
        console.error(`[import] ${name} failed: ${err.message}`);
      }
    }
    if (failures === SOURCES.length) return 'failed';
    return failures > 0 ? 'partial' : 'ok';
  });
}

function importUploadedCGCsv(csvText) {
  return withImportRun('cg-upload', async (conn, summary) => {
    summary.sources.CG = { ok: true, ...(await importCGCsv(conn, csvText)) };
    return 'ok';
  });
}

// A prediction for year Y with funder F resolves once Y has ended, the grace
// period has passed, and the database holds F's grants from December of Y or
// later, a sign F's data for Y is complete. Without that check a funder whose
// import is stuck would resolve every prediction to $0.
async function resolvePredictions(conn) {
  const now = Date.now();
  const pending = await conn.all(
    `SELECT DISTINCT funder, prediction_year FROM predictions
     WHERE resolved = 0 AND prediction_year < ?`,
    [new Date().getUTCFullYear()]
  );
  const result = { resolved: 0, waiting: [] };

  for (const { funder, prediction_year: year } of pending) {
    const settlesAt = Date.UTC(year + 1, 0, 1) + GRACE_DAYS * 86400000;
    const { latest } = await conn.get('SELECT MAX(grant_date) AS latest FROM grants WHERE funder = ?', [funder]);
    if (now < settlesAt || !latest || latest < `${year}-12-01`) {
      result.waiting.push(`${funder} ${year}`);
      continue;
    }
    await inTransaction(conn, async () => {
      const { changes } = await conn.run(
        `UPDATE predictions
         SET actual_amount = (
               SELECT COALESCE(SUM(g.amount), 0) FROM grants g
               WHERE g.organization_id = predictions.organization_id
                 AND g.funder = predictions.funder
                 AND g.grant_year = predictions.prediction_year),
             resolved = 1,
             resolution_date = CURRENT_TIMESTAMP
         WHERE resolved = 0 AND funder = ? AND prediction_year = ?`,
        [funder, year]
      );
      result.resolved += changes;
    });
  }
  return result;
}

// Imported organizations left with no grants and no predictions (for example
// after SFF corrected a round) are removed. User submissions are kept.
async function removeEmptyOrganizations(conn) {
  return inTransaction(conn, async () => {
    const empty = `SELECT o.id FROM organizations o
      WHERE COALESCE(o.user_submitted, 0) = 0
        AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.organization_id = o.id)
        AND NOT EXISTS (SELECT 1 FROM predictions p WHERE p.organization_id = o.id)`;
    await conn.run(`DELETE FROM organization_funders WHERE organization_id IN (${empty})`);
    const { changes } = await conn.run(`DELETE FROM organizations WHERE id IN (${empty})`);
    return changes;
  });
}

if (require.main === module) {
  require('../src/schema')()
    .then(() => runAllScrapers({ trigger: 'cli' }))
    .then((run) => {
      console.log(JSON.stringify(run.summary, null, 2));
      process.exit(run.status === 'failed' ? 1 : 0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = runAllScrapers;
module.exports.runAllScrapers = runAllScrapers;
module.exports.importUploadedCGCsv = importUploadedCGCsv;
module.exports.isRunning = isRunning;
module.exports.resolvePredictions = resolvePredictions;
