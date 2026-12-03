'use strict';

// Which pages go together, beyond the links written in them: the rows the map (map-for.cjs) and a
// search hit's `linked` read. Computed when the index syncs, never per message, and rebuilt whole
// from the rows the files gave, so it cannot drift from the files.
//
//   tag              a page carries the name of another page as a tag (`tags: [payroll]` on a
//                    person's page points at projects/payroll/card), both ways
//   shared-tag       two pages carry the same theme (on the page or on its lines), weighed by how
//                    few pages carry it: a theme on three pages says more than one on thirty
//
// A third type, a chat that wrote on both pages, was built and measured on a real brain: one page
// and one line more found, for three pages of noise. It was taken out.
//
// Written links stay in `links`, as the files give them. Only the pages a map can show are related:
// a project or an area by its card, a person, an organization, never what is archived.
//
// The table is made on open when missing (db.cjs), like the tag tables, with no schema bump. Which
// list of themes it was built against is kept in `meta` (the time .cogby/tags.md last changed), so a
// merge or a rename of a theme is taken in by the next sync even when no page changed. A write
// through Cogby marks it out of date (`stale`), and the background sync after the turn rebuilds it.

const fs = require('fs');
const path = require('path');

const DDL = `
CREATE TABLE IF NOT EXISTS related (from_page INTEGER NOT NULL, to_page INTEGER NOT NULL, type TEXT NOT NULL, weight REAL NOT NULL DEFAULT 1, via TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS related_from ON related (from_page);
`;
const META_KEY = 'related';
const TYPES = ['tag', 'shared-tag'];

// The pages a map shows: a project or an area by its card, a person, an organization.
const SHOWN_RE = /^(?:projects|areas)\/[^/]+\/card$|^areas\/(?:people|organizations)\/[^/]+$/i;
const CONTAINER_RE = /^areas\/(?:people|organizations)\/card$/i;
const shown = (slug) => SHOWN_RE.test(slug);

function ensure(db) {
  try { db.exec(DDL); } catch { /* a read-only handle: read what is there */ }
}

// What the list of themes looked like when the rows were built: its file's modified time, or '-'.
function listStamp(brain) {
  try { return String(Math.floor(fs.statSync(path.join(brain, '.cogby', 'tags.md')).mtimeMs)); } catch { return '-'; }
}

function builtFor(db) {
  try { const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY); return row ? row.value : null; } catch { return null; }
}

// True when the rows were never built, were marked out of date by a write, or were built against
// another version of the theme list.
function isStale(db, brain) {
  const built = builtFor(db);
  return !built || built !== listStamp(brain);
}

// After a write through Cogby: the next sync rebuilds the rows, whatever else it finds.
function stale(db) {
  try { db.prepare('DELETE FROM meta WHERE key = ?').run(META_KEY); } catch { /* the next full sync rebuilds them */ }
}

function rebuild(db, brain) {
  ensure(db);
  db.exec('DELETE FROM related');
  const pages = db.prepare("SELECT id, slug FROM pages WHERE source_id = 'brain'").all().filter((row) => shown(row.slug));
  const ids = new Map(pages.map((row) => [row.id, row.slug]));
  const add = db.prepare('INSERT INTO related (from_page, to_page, type, weight, via) VALUES (?, ?, ?, ?, ?)');
  const both = (a, b, type, weight, via) => { if (a === b) return; add.run(a, b, type, weight, via); add.run(b, a, type, weight, via); };

  // Tags, each read through the list: an other spelling counts as its theme, and a page's name
  // points at that page.
  const tags = require('./tags.cjs');
  let themes = [];
  try { themes = tags.readThemes(brain).themes; } catch { themes = []; }
  const known = tags.knownTags(db, themes);
  const bySlug = new Map(pages.map((row) => [row.slug, row.id]));
  const carried = new Map(); // theme -> Set of page ids
  const named = new Set();   // "a|b" already linked by a page name
  let rows = [];
  try { rows = db.prepare('SELECT DISTINCT page_id, tag FROM tags').all(); } catch { rows = []; }
  for (const row of rows) {
    if (!ids.has(row.page_id)) continue;
    const hit = known.get(row.tag);
    if (hit && hit.kind === 'page') {
      const target = bySlug.get(hit.slug);
      const key = [row.page_id, target].sort().join('|');
      if (target && target !== row.page_id && !named.has(key)) { named.add(key); both(row.page_id, target, 'tag', 1, hit.tag); }
      continue;
    }
    const theme = hit ? hit.tag : row.tag;
    if (!carried.has(theme)) carried.set(theme, new Set());
    carried.get(theme).add(row.page_id);
  }
  for (const [theme, members] of carried) {
    if (members.size < 2) continue;
    const list = [...members].sort((a, b) => a - b);
    const weight = Number((1 / (list.length - 1)).toFixed(4));
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) both(list[i], list[j], 'shared-tag', weight, theme);
  }
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(META_KEY, listStamp(brain));
  return { rows: db.prepare('SELECT COUNT(*) AS n FROM related').get().n };
}

// The pages related to one page, strongest first within a type: [{ page, type, weight, via }].
function of(db, pageId, options = {}) {
  const types = (options.types || TYPES).filter((type) => TYPES.includes(type));
  if (!types.length) return [];
  try {
    return db.prepare(`SELECT to_page AS page, type, weight, via FROM related WHERE from_page = ? AND type IN (${types.map(() => '?').join(', ')}) ORDER BY weight DESC, to_page`)
      .all(pageId, ...types);
  } catch { return []; } // an index with no table yet
}

module.exports = { DDL, TYPES, SHOWN_RE, CONTAINER_RE, shown, ensure, rebuild, isStale, stale, of };
