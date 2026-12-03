'use strict';

// Keyword search, no model. Two questions are put to the one full-text table: which passages hold
// the words, and which page titles do. The two ranked lists are merged into one by reciprocal rank,
// and every hit says how strong its match is, so an agent can tell "this is the page" from "these
// words appear somewhere":
//
//   exact-title   the title is the query
//   title         the query's words are in the title
//   all-words     one passage holds every word
//   some-words    only some of the words were found (the fallback when little else matched)
//
//   card          day log only: the entry's `Card:` line names the page the query names
//
// Stemmed (porter), so "sandboxes" finds "sandbox".
//
// A page's other names (`aliases:` in its frontmatter) count as its title: they are matched with the
// titles, a page votes once for its best-ranked name, and an alias that holds the query (or is it)
// is a `title` (or `exact-title`) match. The hit then says which name it was (`alias`). With
// COGBY_NO_TAGS=1 the other names are not read, and the ranking is 0.4.0's.
//
// Richer hits (COGBY_NO_RICH_SEARCH=1 turns all of this off, and a search is then the one above):
//
//   tag           a page carrying a theme the query names (`hiring`, `harbor-brains` for "Harbor
//                 brains"): `tag` says which
//   ranking       a name (the title or an other name) and a theme come before plain words: first
//                 exact-title, then title and tag, then all-words, then some-words; the score orders
//                 within each
//   lines         the newest dated lines of the page that hold a word of the query, or its newest line
//                 when none does, so a hit never shows the summary alone. When the best passage is in
//                 the timeline, those lines are the snippet
//   changed       the day the page last moved (its newest line, or a fact recorded)
//   behind        how many days its summary lags behind its newest line, when over 14 (`last-reviewed`)
//   tags, linked  the themes it carries, and up to three pages that go with it (related.cjs, links)
//
// and three options: `since` (only what moved on or after that day, and only those lines), `tag`
// (only pages carrying it), `sort` (`rank`, the default, or `date`, newest first).

const path = require('path');
const { withIndex, lookup } = require('./brain.cjs');
const { off } = require('../lib/switches.cjs');

const RRF_K = 60;
const POOL = 60;
const STOP = new Set(('a an and are as at be but by did do does for from how i in is it me my of on or our that the this to was we '
  + 'were what when where which who why with you your about').split(' '));

const norm = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function terms(query) {
  const all = (String(query || '').match(/[\p{L}\p{N}]+/gu) || []).map((word) => word.toLowerCase());
  const kept = all.filter((word) => word.length > 1 && !STOP.has(word));
  return [...new Set(kept.length ? kept : all)];
}

const matchExpr = (column, words, joiner) => `${column} : (${words.map((word) => `"${word}"`).join(joiner)})`;

// The day log, searched by entry: one result is one `### HH:MM` entry of one day, not a day's file.
// When the query names a page of the brain (its slug, its folder, its title), the entries about it
// come first, newest first, marked `card`: the ones whose `Card:` line holds that page's slug. Then
// the entries that hold the words, as in any search.
function searchLog(db, query, words, limit) {
  const folder = (db.prepare("SELECT path FROM sources WHERE id = 'log'").get() || {}).path || '';
  const select = (extra, order, most) => db.prepare(
    `SELECT c.id, c.page_id, c.part, c.heading,${extra} snippet(chunks_fts, 0, '', '', ' … ', 28) AS snippet
       FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid JOIN pages p ON p.id = c.page_id
      WHERE chunks_fts MATCH ? AND p.source_id = 'log' ORDER BY ${order} LIMIT ${most}`,
  );
  const rows = (expr) => select('', 'bm25(chunks_fts)', POOL).all(expr);
  const hits = new Map();
  const take = (list, match) => { for (const row of list) if (!hits.has(row.id)) hits.set(row.id, { ...row, match }); };
  const named = lookup(db, query, { source: 'brain' });
  const card = named && named.source_id === 'brain' ? named : null;
  const slug = card ? (card.slug.match(/[\p{L}\p{N}]+/gu) || []).map((word) => word.toLowerCase()) : [];
  if (slug.length) {
    // The slug as a phrase finds the candidates; the entry counts when the slug is on its `Card:`
    // line, or on the `Place: … · page <slug>` line of an entry written before that line existed.
    // An entry that only mentions the slug is left to the words below.
    const wanted = card.slug.toLowerCase();
    const about = (text) => text.split('\n').some((line) => {
      const lower = line.toLowerCase();
      if (lower.startsWith('card: ')) return lower.slice(6).split(' · ').some((name) => name.trim() === wanted);
      return lower.startsWith('place: ') && lower.endsWith(` · page ${wanted}`);
    });
    const found = select(' c.text,', 'p.slug DESC, c.id DESC', POOL * 5).all(`text : "${slug.join(' ')}"`);
    take(found.filter((row) => about(row.text)).slice(0, limit).map(({ text, ...row }) => row), 'card');
  }
  take(rows(matchExpr('text', words, ' AND ')), 'all-words');
  if (hits.size < limit && words.length > 1) take(rows(matchExpr('text', words, ' OR ')), 'some-words');

  const pageRow = db.prepare('SELECT slug, path, title, type, revision, updated_at FROM pages WHERE id = ?');
  const results = [...hits.values()].slice(0, limit).map((entry, index) => {
    const row = pageRow.get(entry.page_id);
    return {
      source: 'log', slug: row.slug, title: row.title, type: row.type, match: entry.match,
      part: entry.part, heading: entry.heading, snippet: entry.snippet.replace(/\s+/g, ' ').trim(),
      file: path.join(folder, ...row.path.split('/')),
      revision: row.revision, updated_at: row.updated_at, score: Number((1 / (RRF_K + index)).toFixed(5)),
    };
  });
  return { query, results, searched: ['log'], ...(card ? { card: card.slug } : {}) };
}

function searchIndex(db, query, options = {}) {
  const limit = Math.max(1, Math.min(Number(options.limit) || 10, 50));
  const words = terms(query);
  if (!words.length) return { query, results: [], searched: [] };
  if (options.source === 'log') return searchLog(db, query, words, limit);
  if (!off('COGBY_NO_RICH_SEARCH', options.env)) return richer(db, query, words, limit, options);
  return plainIndex(db, query, words, limit, options);
}

// The ranked hits as 0.4.0 made them (with the other names of tags.cjs), before any richer field.
// `all` keeps every hit and its page id, for the richer layer.
function plainIndex(db, query, words, limit, options) {

  const sources = db.prepare('SELECT id, path, in_default_search FROM sources').all();
  const folder = new Map(sources.map((source) => [source.id, source.path]));
  const searched = options.source ? [options.source] : sources.filter((source) => source.in_default_search).map((source) => source.id);
  if (!searched.length) return { query, results: [], searched };
  const scope = `p.source_id IN (${searched.map(() => '?').join(', ')})`;

  const passages = (joiner) => db.prepare(
    `SELECT c.page_id, c.part, c.heading, snippet(chunks_fts, 0, '', '', ' … ', 28) AS snippet
       FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid JOIN pages p ON p.id = c.page_id
      WHERE chunks_fts MATCH ? AND ${scope} ORDER BY bm25(chunks_fts) LIMIT ${POOL}`,
  ).all(matchExpr('text', words, joiner), ...searched);
  const titled = db.prepare(
    `SELECT c.page_id FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid JOIN pages p ON p.id = c.page_id
      WHERE chunks_fts MATCH ? AND ${scope} ORDER BY bm25(chunks_fts) LIMIT ${POOL}`,
  ).all(matchExpr('title', words, ' OR '), ...searched);
  const aliases = off('COGBY_NO_TAGS', options.env) ? new Map() : aliasesOf(db, words, scope, searched);
  const titles = withAliases(titled, aliases);

  const hits = new Map();
  const hit = (pageId) => { if (!hits.has(pageId)) hits.set(pageId, { score: 0, lead: null, all: false, some: false, title: false }); return hits.get(pageId); };
  // A page votes once per list, at the rank of its best passage.
  const vote = (rows, weight, mark) => {
    let rank = 0;
    const seen = new Set();
    for (const row of rows) {
      const entry = hit(row.page_id);
      if (!entry.lead && row.snippet) entry.lead = row;
      if (seen.has(row.page_id)) continue;
      seen.add(row.page_id);
      entry.score += weight / (RRF_K + rank++);
      entry[mark] = true;
    }
  };
  const strict = passages(' AND ');
  vote(strict, 1, 'all');
  vote(titles, 1, 'title');
  // Any-word matches only fill the list out; they never outrank a page that holds every word.
  if (hits.size < limit && words.length > 1) vote(passages(' OR ').filter((row) => !hits.has(row.page_id) || !hits.get(row.page_id).lead), 0.25, 'some');

  const wanted = norm(query);
  const pageRow = db.prepare('SELECT source_id, slug, path, title, type, truth, revision, updated_at FROM pages WHERE id = ?');
  const results = [];
  for (const [pageId, entry] of hits) {
    const row = pageRow.get(pageId);
    const title = norm(row.title);
    const titleWords = new Set(title.split(' '));
    let match = entry.all ? 'all-words' : 'some-words';
    let alias = null;
    if (entry.title && words.every((word) => titleWords.has(word))) match = 'title';
    // An other name that holds every word of the query, then one that is the query, as the title is.
    const names = (aliases.get(pageId) || {}).names || [];
    if (match !== 'title') {
      const holds = names.find((name) => { const own = new Set(name.norm.split(' ')); return words.every((word) => own.has(word)); });
      if (entry.title && holds) { match = 'title'; alias = holds.alias; }
    }
    if (title === wanted) { match = 'exact-title'; alias = null; } else {
      const same = names.find((name) => name.norm === wanted);
      if (same) { match = 'exact-title'; alias = same.alias; }
    }
    let score = entry.score;
    if (match === 'exact-title') score *= 2;
    else if (match === 'title') score *= 1.3;
    if (row.source_id === 'brain') score *= 1.1;
    results.push({
      ...(options.all ? { id: pageId } : {}),
      source: row.source_id, slug: row.slug, title: row.title, type: row.type, match, ...(alias ? { alias } : {}),
      part: entry.lead ? entry.lead.part : 'truth', heading: entry.lead ? entry.lead.heading : '',
      snippet: (entry.lead ? entry.lead.snippet : row.truth.slice(0, 220)).replace(/\s+/g, ' ').trim(),
      file: path.join(folder.get(row.source_id) || '', ...row.path.split('/')),
      revision: row.revision, updated_at: row.updated_at, score: Number(score.toFixed(5)),
    });
  }
  results.sort((a, b) => b.score - a.score || (a.slug < b.slug ? -1 : 1));
  return { query, results: options.all ? results : results.slice(0, limit), searched };
}

// The pages whose other names hold any of the words, best first: page id -> { rank, names }, where
// `names` is every other name of that page ({ alias, norm }). Empty when the index has no alias
// table yet (one an older Cogby built, before its next sync): search is then 0.4.0's.
function aliasesOf(db, words, scope, searched) {
  const found = new Map();
  try {
    const rows = db.prepare(
      `SELECT a.page_id FROM aliases_fts JOIN aliases a ON a.id = aliases_fts.rowid JOIN pages p ON p.id = a.page_id
        WHERE aliases_fts MATCH ? AND ${scope} ORDER BY bm25(aliases_fts) LIMIT ${POOL}`,
    ).all(matchExpr('alias', words, ' OR '), ...searched);
    const all = db.prepare('SELECT alias, norm FROM aliases WHERE page_id = ? ORDER BY id');
    for (const row of rows) if (!found.has(row.page_id)) found.set(row.page_id, { rank: found.size, names: all.all(row.page_id) });
  } catch { return new Map(); }
  return found;
}

// The title list and the alias list as one list of names: a page is placed at its better rank of
// the two, a title first on a tie, so a page votes once for its name. No alias found: the titles, as
// they came.
function withAliases(titles, aliases) {
  if (!aliases.size) return titles;
  const rank = new Map();
  titles.forEach((row, index) => { if (!rank.has(row.page_id)) rank.set(row.page_id, [index, 0]); });
  for (const [pageId, hit] of aliases) {
    const had = rank.get(pageId);
    if (!had || hit.rank < had[0]) rank.set(pageId, [hit.rank, had ? 0 : 1]);
  }
  return [...rank].sort((a, b) => a[1][0] - b[1][0] || a[1][1] - b[1][1] || a[0] - b[0]).map(([page_id]) => ({ page_id }));
}

// ---- richer hits ----------------------------------------------------------------------------------

const TIER = { 'exact-title': 0, title: 1, tag: 2, 'all-words': 2, 'some-words': 3 };
const LINKED = 3;
const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

function richer(db, query, words, limit, options) {
  const { BrainError } = require('./db.cjs');
  const mapFor = require('./map-for.cjs');
  const related = require('./related.cjs');
  const page = require('./page.cjs');
  const useTags = !off('COGBY_NO_TAGS', options.env);
  const since = options.since === undefined || options.since === null || options.since === '' ? null : String(options.since);
  if (since && !isDay(since)) throw new BrainError('BAD_DATE', `"${since}" is not a day.`, 'Give it as YYYY-MM-DD.');
  const sort = options.sort || 'rank';
  if (!['rank', 'date'].includes(sort)) throw new BrainError('USAGE', `Sort by rank or date, not "${sort}".`, 'cogby search "<words>" --sort date');
  const base = plainIndex(db, query, words, limit, { ...options, all: true });
  const carried = useTags ? mapFor.carriedThemes(db, options.brain) : new Map();
  // Only pages carrying a tag: a theme by any spelling, or a page's name (that page, and the pages
  // tagged with it).
  let only = null;
  let onlyTag = null;
  if (options.tag !== undefined && options.tag !== null && String(options.tag).trim()) {
    const tags = require('./tags.cjs');
    const asked = page.tagName(options.tag);
    const known = tags.knownTags(db, options.brain ? tags.readThemes(options.brain).themes : []);
    const hit = known.get(asked);
    const used = new Set([...carried.values()].flatMap((set) => [...set]));
    if (!hit && !used.has(asked)) {
      const near = tags.nearest(asked, [...new Set([...used, ...known.keys()])], 3);
      throw new BrainError('UNKNOWN_TAG', `"${asked}" is not a tag of this brain.`, `${near.length ? `Closest: ${near.join(', ')}. ` : ''}\`cogby tags\` lists them.`);
    }
    onlyTag = hit ? hit.tag : asked;
    const own = hit && hit.kind === 'page' ? db.prepare("SELECT id FROM pages WHERE source_id = 'brain' AND slug = ?").get(hit.slug) : null;
    only = (id) => (own && own.id === id) || (carried.get(id) || new Set()).has(onlyTag);
  }
  // A theme the query names: its pages are hits, ranked with the names.
  const hits = new Map(base.results.map((hit) => [hit.id, hit]));
  const named = useTags ? mapFor.themesIn(db, options.brain, query) : [];
  if (named.length) {
    const pageRow = db.prepare('SELECT id, source_id, slug, path, title, type, truth, revision, updated_at FROM pages WHERE id = ?');
    const folder = new Map(db.prepare('SELECT id, path FROM sources').all().map((row) => [row.id, row.path]));
    for (const [id, set] of carried) {
      const theme = named.find((entry) => set.has(entry.theme));
      if (!theme) continue;
      const had = hits.get(id);
      if (had) { if (TIER[had.match] > TIER.tag) { had.match = 'tag'; had.tag = theme.theme; } continue; }
      const row = pageRow.get(id);
      if (!row || row.source_id !== 'brain' || !searchedIn(base, row.source_id)) continue;
      hits.set(id, {
        id, source: row.source_id, slug: row.slug, title: row.title, type: row.type, match: 'tag', tag: theme.theme, part: 'truth', heading: '',
        snippet: row.truth.slice(0, 220).replace(/\s+/g, ' ').trim(), file: path.join(folder.get(row.source_id) || '', ...row.path.split('/')),
        revision: row.revision, updated_at: row.updated_at, score: Number((0.5 / RRF_K).toFixed(5)),
      });
    }
  }
  const stems = [...new Set(words.map(mapFor.stem))];
  const slugOf = db.prepare('SELECT slug FROM pages WHERE id = ?');
  const front = db.prepare('SELECT frontmatter FROM pages WHERE id = ?');
  const links = db.prepare("SELECT to_page AS page FROM links WHERE from_page = ? AND to_page IS NOT NULL AND type != 'named' UNION SELECT from_page AS page FROM links WHERE to_page = ? AND type != 'named'");
  let results = [];
  for (const hit of hits.values()) {
    if (only && !only(hit.id)) continue;
    if (hit.source !== 'brain') { if (!since) results.push(hit); continue; }
    const changed = mapFor.changedOn(db, hit.id);
    if (since && (!changed || changed < since)) continue;
    const found = mapFor.matchingLines(db, hit.id, stems, 2, 160, since);
    const lines = found.lines;
    const behind = mapFor.behindOf((front.get(hit.id) || {}).frontmatter, mapFor.newestLine(db, hit.id));
    // The page's lines are the snippet when its best passage is in its timeline.
    if (hit.part === 'timeline' && found.matched && lines.length) hit.snippet = lines.map((line) => `${line.date} | ${line.text}`).join(' … ');
    const tags = [...(carried.get(hit.id) || [])].sort();
    const near = [];
    const add = (id) => {
      if (near.length >= LINKED || id === hit.id) return;
      const row = slugOf.get(id);
      if (row && !/^archive\//i.test(row.slug) && !near.includes(row.slug)) near.push(row.slug);
    };
    if (useTags) related.of(db, hit.id, { types: ['tag'] }).forEach((link) => add(link.page));
    if (useTags) related.of(db, hit.id, { types: ['shared-tag'] }).filter((link) => link.weight >= 0.5).forEach((link) => add(link.page));
    links.all(hit.id, hit.id).forEach((row) => add(row.page));
    results.push({ ...hit, ...(changed ? { changed } : {}), ...(behind ? { behind } : {}), ...(tags.length ? { tags } : {}), ...(near.length ? { linked: near } : {}), ...(lines.length ? { lines } : {}) });
  }
  const tier = (hit) => (TIER[hit.match] === undefined ? 2 : TIER[hit.match]);
  const byDate = (a, b) => ((b.changed || '') < (a.changed || '') ? -1 : (b.changed || '') > (a.changed || '') ? 1 : 0);
  results.sort(sort === 'date'
    ? (a, b) => byDate(a, b) || tier(a) - tier(b) || b.score - a.score || (a.slug < b.slug ? -1 : 1)
    : (a, b) => tier(a) - tier(b) || b.score - a.score || (a.slug < b.slug ? -1 : 1));
  results = results.slice(0, limit).map(({ id, ...hit }) => hit);
  return {
    query, results, searched: base.searched, ...(named.length ? { themes: named.map((entry) => entry.theme) } : {}),
    ...(since ? { since } : {}), ...(onlyTag ? { tag: onlyTag } : {}), ...(sort !== 'rank' ? { sort } : {}),
  };
}

const searchedIn = (base, source) => base.searched.includes(source);

function search(brain, query, options = {}) {
  const { BrainError } = require('./db.cjs');
  const work = (db, stats) => {
    if (options.source && !db.prepare('SELECT 1 AS found FROM sources WHERE id = ?').get(options.source)) {
      throw new BrainError('NO_SOURCE', `No source named "${options.source}".`, 'List them with `cogby sources list`.');
    }
    // `index_as_of`: when the files were last read into the index, so a reader can tell how old the
    // answer may be. `background_sync` is there when a sync is on its way: a file changed outside
    // Cogby since then is found by the next search.
    return { ...searchIndex(db, query, { ...options, brain }), index: stats.index, index_as_of: stats.synced_at || null, ...(stats.background ? { background_sync: stats.background } : {}) };
  };
  // The day log grows after every turn, and a turn in a linked folder starts no sync. A search that
  // names it reads the log folder first, so the turn that just ended is found: days that did not
  // change cost one stat each. When the index is busy, it is answered from as it is.
  if (options.source === 'log') {
    try { return withIndex(brain, work, { source: 'log', sync: true, quick: true }); }
    catch (error) { if (error instanceof BrainError) throw error; }
  }
  return withIndex(brain, work, { source: options.source });
}

module.exports = { search, searchIndex, terms };
