// Manifund importer, using Manifund's public API.
//
// Each funded project (stage "active" or "complete") is stored as one grant,
// keyed by its project URL, whose amount is the USD the project has received.
// When a project raises more, its grant is updated rather than duplicated.
// Proposals with only pending offers are not grants yet and are left out.
const { http, sleep, inTransaction, findOrCreateOrg } = require('./lib');

const API_URL = 'https://manifund.org/api/v0/projects';
const FUNDER = 'Manifund';
const FUNDED_STAGES = new Set(['active', 'complete']);
const MAX_PAGES = 500;

function cleanDescription(text) {
  let d = (text || '')
    .replace(/^#+\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\n\n+/g, '\n');
  d = d.split('\n')[0].trim();
  return d.length > 300 ? `${d.slice(0, 300)}...` : d;
}

async function fetchAllProjects() {
  const projects = [];
  let before = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = before ? `${API_URL}?before=${encodeURIComponent(before)}` : API_URL;
    const res = await http.get(url);
    if (res.status !== 200 || !Array.isArray(res.data)) {
      throw new Error(`Manifund API returned HTTP ${res.status}`);
    }
    projects.push(...res.data);
    if (res.data.length < 100) return { projects, complete: true };
    before = res.data[res.data.length - 1].created_at;
    await sleep(300);
  }
  return { projects, complete: false };
}

async function scrapeManifundGrants(conn) {
  const { projects, complete } = await fetchAllProjects();
  console.log(`[Manifund] ${projects.length} projects fetched`);
  const stats = { projects: projects.length, funded: 0, inserted: 0, updated: 0, removed: 0, newOrganizations: 0 };
  const fundedUrls = new Set();

  await inTransaction(conn, async () => {
    for (const p of projects) {
      if (!p.slug || !p.title || p.type === 'dummy' || !FUNDED_STAGES.has(p.stage)) continue;
      const amount = (p.txns || [])
        .filter((t) => !t.token || t.token === 'USD')
        .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
      if (!(amount > 0)) continue;

      stats.funded++;
      const url = `https://manifund.org/projects/${p.slug}`;
      fundedUrls.add(url);
      const date = new Date(p.created_at).toISOString().slice(0, 10);
      const year = Number(date.slice(0, 4));
      const description = cleanDescription(p.blurb || p.description);

      const existing = await conn.get(
        'SELECT id, amount, grant_date FROM grants WHERE funder = ? AND source_url = ?',
        [FUNDER, url]
      );
      if (existing) {
        if (Math.abs(existing.amount - amount) > 0.005 || existing.grant_date !== date) {
          await conn.run(
            'UPDATE grants SET amount = ?, grant_date = ?, grant_year = ? WHERE id = ?',
            [amount, date, year, existing.id]
          );
          stats.updated++;
        }
        continue;
      }

      const org = await findOrCreateOrg(conn, {
        name: p.title.trim(),
        funder: FUNDER,
        description,
        website: url,
      });
      if (org.created) stats.newOrganizations++;
      await conn.run(
        `INSERT INTO grants (organization_id, funder, amount, grant_date, grant_year, description, source_url)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [org.id, FUNDER, amount, date, year, description, url]
      );
      stats.inserted++;
    }

    // Projects that are no longer funded (for example proposals the old
    // importer counted from pending offers) lose their grant. Only done after
    // reading the whole project list, so a partial fetch never deletes data.
    // A suspiciously large removal (say, from an API answering with an
    // empty list) is skipped and reported instead.
    if (complete) {
      const stored = await conn.all('SELECT id, source_url FROM grants WHERE funder = ?', [FUNDER]);
      const stale = stored.filter((g) => g.source_url && !fundedUrls.has(g.source_url));
      if (stale.length > Math.max(25, stored.length * 0.25)) {
        stats.removalSkipped = `${stale.length} of ${stored.length} grants looked stale; not removed`;
      } else {
        for (const g of stale) {
          await conn.run('DELETE FROM grants WHERE id = ?', [g.id]);
          stats.removed++;
        }
      }
    }
  });

  console.log(`[Manifund] ${JSON.stringify(stats)}`);
  return stats;
}

module.exports = scrapeManifundGrants;
