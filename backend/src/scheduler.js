const cron = require('node-cron');
const db = require('./database');
const { runAllScrapers } = require('../scrapers/run-scrapers');

const SCHEDULE = process.env.IMPORT_SCHEDULE || '0 7 * * *'; // daily, 07:00 UTC
const CATCH_UP_DELAY_MS = 60 * 1000;

function runImport(trigger) {
  return runAllScrapers({ trigger }).catch((err) => {
    console.error(`[scheduler] ${trigger} import failed:`, err);
  });
}

// If the server was down when an import was due (a deploy or restart), run
// one shortly after boot instead of waiting for the next day.
function catchUpIfStale() {
  db.get(
    `SELECT MAX(started_at) AS last FROM import_runs
     WHERE status IN ('ok', 'partial') AND trigger != 'cg-upload'`,
    (err, row) => {
      if (err) return console.error('[scheduler] could not read import history:', err);
      const last = row && row.last ? new Date(`${row.last.replace(' ', 'T')}Z`) : null;
      if (!last || Date.now() - last.getTime() > 23 * 3600 * 1000) {
        console.log('[scheduler] last import is over a day old; importing now');
        runImport('catch-up');
      }
    }
  );
}

function startScheduler() {
  if (process.env.DISABLE_SCHEDULER === '1') {
    console.log('[scheduler] disabled by DISABLE_SCHEDULER=1');
    return;
  }
  cron.schedule(SCHEDULE, () => runImport('scheduled'), { timezone: 'Etc/UTC' });
  setTimeout(catchUpIfStale, CATCH_UP_DELAY_MS).unref();
  console.log(`[scheduler] grant import scheduled "${SCHEDULE}" (UTC)`);
}

module.exports = startScheduler;
