// Survival and Flourishing Fund importer.
//
// Finds every S-Process round linked from /recommendations and reads its
// recommendations. Rounds up to 2023 publish an HTML <table>; from 2024 the
// site uses a CSS grid of divs. Each round is re-imported in full on every
// run, so corrections SFF makes to a round replace the old figures.
const cheerio = require('cheerio');
const { http, sleep, parseMoney, todayISO, findOrCreateOrg, inTransaction } = require('./lib');

const BASE_URL = 'https://survivalandflourishing.fund';
const FUNDER = 'SFF';
const ROUND_PATH = /^\/(\d{4})(?:\/(h[12]))?\/(?:[a-z0-9-]+-)?recommendations\/?$/i;

// Used if the index page cannot be read.
const KNOWN_ROUNDS = [
  '/2019/recommendations',
  '/2020/h1/recommendations', '/2020/h2/recommendations',
  '/2021/h1/recommendations', '/2021/h2/recommendations',
  '/2022/h1/recommendations', '/2022/h2/recommendations',
  '/2023/h1/recommendations', '/2023/h2/recommendations',
  '/2024/recommendations', '/2025/recommendations', '/2026/recommendations',
];

async function fetchPage(path) {
  const res = await http.get(`${BASE_URL}${path}`, { responseType: 'text' });
  if (res.status !== 200) throw new Error(`HTTP ${res.status} for ${path}`);
  return res.data;
}

// Known rounds plus any new ones linked from the home page's menu or the
// latest-round page.
async function discoverRounds() {
  const paths = new Set(KNOWN_ROUNDS);
  for (const page of ['/', '/recommendations']) {
    try {
      const $ = cheerio.load(await fetchPage(page));
      $('a[href]').each((i, a) => {
        const href = ($(a).attr('href') || '').replace(BASE_URL, '').split(/[?#]/)[0].replace(/\/$/, '');
        if (ROUND_PATH.test(href)) paths.add(href);
      });
    } catch (err) {
      console.warn(`[SFF] Could not read ${page} for new rounds: ${err.message}`);
    }
  }
  return [...paths].sort();
}

// H1 rounds are dated June 1, H2 and annual rounds December 1 (never later
// than today, for a round announced before December).
function roundDate(path) {
  const [, year, half] = path.match(ROUND_PATH);
  const date = `${year}-${half && half.toLowerCase() === 'h1' ? '06' : '12'}-01`;
  const today = todayISO();
  return date > today ? today : date;
}

// The address the old scraper stored for the same round.
function legacyUrl(path) {
  const [, year, half] = path.match(ROUND_PATH);
  return `${BASE_URL}/sff-${year}${half ? `-${half.toLowerCase()}` : ''}-recommendations`;
}

const cleanName = (s) => s.replace(/\s+/g, ' ').replace(/[*†‡§]+$/, '').trim();
const cellText = ($, el) => $(el).text().replace(/\s+/g, ' ').trim();

// Returns [{ name, amount, purpose }] for every recommendation on the page.
function parseRound(html) {
  const $ = cheerio.load(html);
  const rows = [];

  // 2019-2023: <table> with "Organization" and one or more "Amount ..." columns
  $('table').each((ti, table) => {
    const trs = $(table).find('tr');
    const header = trs.first().find('th,td').map((i, c) => cellText($, c).toLowerCase()).get();
    const orgIdx = header.findIndex((h) => h.startsWith('organi'));
    const amountIdx = header.map((h, i) => (h.startsWith('amount') ? i : -1)).filter((i) => i >= 0);
    const purposeIdx = header.findIndex((h) => h.startsWith('purpose'));
    if (orgIdx < 0 || amountIdx.length === 0) return;
    trs.slice(1).each((ri, tr) => {
      const cells = $(tr).find('td');
      if (cells.length <= orgIdx) return;
      const amount = amountIdx
        .map((i) => parseMoney(cellText($, cells.eq(i)), { requireDollar: true }))
        .filter((a) => a > 0)
        .reduce((sum, a) => sum + a, 0);
      rows.push({
        name: cleanName(cellText($, cells.eq(orgIdx))),
        amount,
        purpose: purposeIdx >= 0 ? cellText($, cells.eq(purposeIdx)) : '',
      });
    });
  });

  // 2024 onward: grid of .in-grid cells; header cells carry .is-header
  $('.w-layout-grid').each((gi, grid) => {
    const headerCells = $(grid).children('.in-grid.is-header');
    if (headerCells.length === 0) return;
    const header = headerCells.map((i, c) => cellText($, c).toLowerCase()).get();
    const orgIdx = header.findIndex((h) => h.startsWith('organi'));
    const totalIdx = header.findIndex((h) => h.startsWith('total funding'));
    const purposeIdx = header.findIndex((h) => h.startsWith('purpose'));
    if (orgIdx < 0 || totalIdx < 0) return; // e.g. the matching-pledge grid
    const cells = $(grid).children('.in-grid').not('.is-header');
    for (let i = 0; i + header.length <= cells.length; i += header.length) {
      const at = (k) => cells.eq(i + k);
      rows.push({
        name: cleanName(cellText($, at(orgIdx))),
        // The first figure is the recommendation; "Speculation" and
        // "Matching" figures after it are not part of it.
        amount: parseMoney(cellText($, at(totalIdx)), { requireDollar: true }),
        purpose: purposeIdx >= 0 ? cellText($, at(purposeIdx)) : '',
      });
    }
  });

  // An organization can appear once per source funder in a round: combine.
  const byName = new Map();
  for (const r of rows) {
    if (!r.name || !(r.amount > 0)) continue;
    const existing = byName.get(r.name);
    if (existing) existing.amount += r.amount;
    else byName.set(r.name, { ...r });
  }
  return [...byName.values()];
}

async function scrapeSFFGrants(conn) {
  const rounds = await discoverRounds();
  console.log(`[SFF] ${rounds.length} rounds: ${rounds.join(', ')}`);
  const stats = { rounds: rounds.length, roundsImported: 0, roundsWithoutData: [], grants: 0, newOrganizations: 0, errors: [] };

  for (const path of rounds) {
    try {
      const recs = parseRound(await fetchPage(path));
      if (recs.length === 0) {
        stats.roundsWithoutData.push(path);
        continue;
      }
      const url = `${BASE_URL}${path}`;
      const date = roundDate(path);
      await inTransaction(conn, async () => {
        await conn.run(
          'DELETE FROM grants WHERE funder = ? AND source_url IN (?, ?)',
          [FUNDER, url, legacyUrl(path)]
        );
        for (const rec of recs) {
          const org = await findOrCreateOrg(conn, { name: rec.name, funder: FUNDER, description: rec.purpose });
          if (org.created) stats.newOrganizations++;
          await conn.run(
            `INSERT INTO grants (organization_id, funder, amount, grant_date, grant_year, description, source_url)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [org.id, FUNDER, rec.amount, date, Number(date.slice(0, 4)), rec.purpose || null, url]
          );
        }
      });
      stats.roundsImported++;
      stats.grants += recs.length;
      console.log(`[SFF] ${path}: ${recs.length} recommendations`);
    } catch (err) {
      stats.errors.push(`${path}: ${err.message}`);
      console.error(`[SFF] ${path} failed: ${err.message}`);
    }
    await sleep(500);
  }

  if (stats.roundsImported === 0) {
    throw new Error(`No SFF rounds could be imported (${stats.errors.join('; ') || 'no recommendations found'})`);
  }
  return stats;
}

module.exports = scrapeSFFGrants;
module.exports.parseRound = parseRound;
