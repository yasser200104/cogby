'use strict';

// The brain as a map an agent walks by its own judgment. `cogby map` is the top of it; this is every
// step below: around a page, a folder, a theme, or any name or words the brain wrote down. Nothing in
// the brain is out of reach of a walk: a project, a person, a meeting record, a filed document, an
// archived page, a tool that has no page at all. Search stays a tool beside it, for when a walk does
// not get there.
//
//   a page     what is in flight on it, the pages next to it and why, its lines, its files
//   a folder   what it holds, newest first (`projects`, `areas/people`, `resources/meetings`)
//   a theme    the pages that carry it
//   a name     the pages whose lines speak of it, the ones that do so most first
//
// Around one page: where an agent can go next from it. The map (map-for.cjs) puts a few pages in
// front of the agent; this is the step after, taken by the agent when it wants more: the page's one
// line and what is in flight on it, the pages next to it and why each is next to it, its newest lines
// (or, with words, the lines that hold them), and the files beside it. Every item is one line and a
// pointer: the agent picks one and goes further, to a neighbour (`cogby around` again) or into the
// page (`cogby get`). Small things first, the detail only when it is asked for.
//
// No model; a few reads of the index and one listing of a folder. Reads only.
//
// What is next to a page, in this order:
//   tagged       a page carries this page's name as a tag, or this page carries its name
//   theme        the two carry the same theme, the rarer theme first
//   linked       one names the other in a written link
//   speaks of    for a person or an organization: the pages whose recent lines name them
//
// Part of the map: with COGBY_NO_MAP set the command is refused, as 0.4.0 had none.

const fs = require('fs');
const path = require('path');
const related = require('./related.cjs');
const { BrainError } = require('./db.cjs');
const { cardSummary } = require('../lib/card-summary.cjs');

const NEAR = 8;
const LINES = 5;
const FILES = 8;
const LINE_CHARS = 160;
const ABOUT_CHARS = 80;
const SPEAKS_DAYS = 21;
const DAY_MS = 86400000;

const flat = (text, max) => {
  const one = String(text || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};
const ref = (slug) => slug.replace(/\/card$/i, '');
// One person or one organization: a page in those folders, never the folder's own card.
const isPersonOrOrg = (slug) => /^areas\/(?:people|organizations)\/(?!card$)/i.test(slug);

// The items of one section of a card's summary ("## Now"): its bullets, or its first paragraph.
function section(truth, name) {
  const lines = String(truth || '').split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^##\\s+${name}\\s*$`, 'i').test(line.trim()));
  if (start === -1) return [];
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (/^#{1,6}\s/.test(line) || line.startsWith('<!--')) break;
    if (!line) continue;
    const bullet = /^[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
    if (bullet) out.push(bullet[1]);
    else if (out.length && !/^[-*+]\s/.test(lines[i - 1].trim()) && lines[i - 1].trim()) out[out.length - 1] += ` ${line}`;
    else if (out.length) out[out.length - 1] += ` ${line}`;
    else out.push(line);
  }
  return out;
}

// The page a person or an agent means: its slug, its folder (`projects/payroll`), or its name, its
// title or one of its other names.
function resolve(db, given) {
  const want = String(given || '').replace(/\\/g, '/').trim().replace(/\.md$/i, '').replace(/\/+$/, '');
  if (!want) return null;
  const bySlug = db.prepare("SELECT id, slug, title, truth, frontmatter FROM pages WHERE source_id = 'brain' AND lower(slug) IN (?, ?) LIMIT 1").get(want.toLowerCase(), `${want.toLowerCase()}/card`);
  if (bySlug) return bySlug;
  const norm = want.toLowerCase().replace(/[-_]+/g, ' ');
  const rows = db.prepare("SELECT id, slug, title, truth, frontmatter FROM pages WHERE source_id = 'brain' AND (slug LIKE 'projects/%/card' OR slug LIKE 'areas/%')").all();
  const tail = (slug) => { const parts = slug.split('/'); return (parts.at(-1) === 'card' ? parts.at(-2) : parts.at(-1)).replace(/[-_]+/g, ' ').toLowerCase(); };
  const named = rows.filter((row) => tail(row.slug) === norm || String(row.title || '').toLowerCase() === norm);
  if (named.length === 1) return named[0];
  try {
    const alias = db.prepare('SELECT page_id FROM aliases WHERE lower(alias) = ?').all(norm);
    const ids = new Set(alias.map((row) => row.page_id));
    const hits = rows.filter((row) => ids.has(row.id));
    if (hits.length === 1) return hits[0];
  } catch { /* no alias table: an older index */ }
  return named.length ? { ambiguous: named.map((row) => row.slug) } : null;
}

// What a folder holds, newest first: each child by its card when it has one, a page by its title, a
// folder below by how many pages it holds.
function folder(db, given, options = {}) {
  const prefix = String(given || '').replace(/\\/g, '/').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!prefix || /[%_]/.test(prefix)) return null;
  const rows = db.prepare("SELECT id, slug, title, truth FROM pages WHERE source_id = 'brain' AND lower(slug) LIKE ?").all(`${prefix}/%`);
  if (!rows.length) return null;
  const { changedOn } = require('./map-for.cjs');
  const children = new Map();
  for (const row of rows) {
    const rest = row.slug.slice(prefix.length + 1).split('/');
    const name = rest[0];
    if (!children.has(name)) children.set(name, { name, pages: 0, card: null, own: null });
    const child = children.get(name);
    child.pages += 1;
    if (rest.length === 1) child.own = row;
    else if (rest.length === 2 && rest[1].toLowerCase() === 'card') child.card = row;
  }
  const real = rows[0].slug.slice(0, prefix.length);
  const all = [...children.values()].filter((child) => child.name.toLowerCase() !== 'card').map((child) => {
    const row = child.card || child.own;
    const inner = child.pages - (row ? 1 : 0);
    return { slug: `${real}/${child.name}`, changed: row ? changedOn(db, row.id) : null, about: row ? flat(cardSummary(row.truth) || (row.title && row.title !== child.name ? row.title : ''), ABOUT_CHARS) : '', pages: inner > 0 ? inner : 0, folder: !row };
  }).sort((a, b) => ((b.changed || '') < (a.changed || '') ? -1 : (b.changed || '') > (a.changed || '') ? 1 : a.slug < b.slug ? -1 : 1));
  const limit = Math.max(1, Math.min(Number(options.near) || 30, 200));
  return { kind: 'folder', folder: real, holds: all.slice(0, limit), more: Math.max(0, all.length - limit), total: all.length };
}

// The pages that carry a theme, newest first.
function theme(db, brain, given, options = {}) {
  const want = String(given || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (!want) return null;
  const { carriedThemes, changedOn } = require('./map-for.cjs');
  let name = null;
  let meaning = '';
  try {
    for (const entry of require('../lib/theme-list.cjs').readThemeList(brain).themes) {
      if (entry.name === want || (entry.also || []).includes(want)) { name = entry.name; meaning = entry.meaning || ''; break; }
    }
  } catch { /* no list */ }
  const carried = carriedThemes(db, brain);
  if (!name && [...carried.values()].some((set) => set.has(want))) name = want;
  if (!name) return null;
  const pageOf = db.prepare("SELECT id, slug, truth FROM pages WHERE id = ? AND source_id = 'brain'");
  const all = [];
  for (const [id, set] of carried) {
    if (!set.has(name)) continue;
    const row = pageOf.get(id);
    if (row) all.push({ slug: ref(row.slug), changed: changedOn(db, row.id), about: flat(cardSummary(row.truth) || '', ABOUT_CHARS) });
  }
  if (!all.length) return null;
  all.sort((a, b) => ((b.changed || '') < (a.changed || '') ? -1 : (b.changed || '') > (a.changed || '') ? 1 : a.slug < b.slug ? -1 : 1));
  const limit = Math.max(1, Math.min(Number(options.near) || 30, 200));
  return { kind: 'theme', theme: name, meaning, holds: all.slice(0, limit), more: Math.max(0, all.length - limit), total: all.length };
}

// Where the brain speaks of a name or a few words that are no page: the pages whose lines hold them
// all, the ones that do so most first, each with its newest such line.
function spoken(db, given, options = {}) {
  const { wordsOf, windowOf } = require('./map-for.cjs');
  const phrase = String(given || '').replace(/[%_]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = wordsOf(phrase);
  if (phrase.length < 3 || !words.length) return null;
  const first = phrase.split(' ').sort((a, b) => b.length - a.length)[0];
  let rows = [];
  try {
    rows = db.prepare(`SELECT t.page_id, t.date, t.summary, p.slug FROM timeline_entries t JOIN pages p ON p.id = t.page_id
      WHERE p.source_id = 'brain' AND t.retracted = 0 AND t.record = 0 AND t.summary LIKE ? ORDER BY t.date DESC, t.rowid DESC LIMIT 2000`).all(`%${first}%`);
  } catch { rows = []; }
  const wanted = new Set(words);
  const pages = new Map();
  for (const row of rows) {
    const has = new Set(wordsOf(row.summary));
    if (![...wanted].every((word) => has.has(word))) continue;
    if (!pages.has(row.page_id)) pages.set(row.page_id, { slug: ref(row.slug), n: 0, last: row.date, line: windowOf(row.summary, wanted, LINE_CHARS) });
    pages.get(row.page_id).n += 1;
  }
  // Pages that hold it only above their timeline (a summary, a fact, a filed document): named after.
  const also = [];
  try {
    const hits = db.prepare(`SELECT DISTINCT c.page_id AS id FROM chunks_fts f JOIN chunks c ON c.id = f.rowid WHERE chunks_fts MATCH ? ORDER BY rank LIMIT 60`).all(`text : (${words.filter((w) => /^[\p{L}\p{N}]+$/u.test(w)).map((w) => `"${w}"`).join(' AND ')})`);
    const pageOf = db.prepare("SELECT slug FROM pages WHERE id = ? AND source_id = 'brain'");
    for (const hit of hits) { if (pages.has(hit.id)) continue; const row = pageOf.get(hit.id); if (row) also.push(ref(row.slug)); }
  } catch { /* words the index cannot read */ }
  if (!pages.size && !also.length) return null;
  const limit = Math.max(1, Math.min(Number(options.near) || 10, 100));
  const all = [...pages.values()].sort((a, b) => b.n - a.n || (b.last < a.last ? -1 : b.last > a.last ? 1 : 0) || (a.slug < b.slug ? -1 : 1));
  return { kind: 'name', name: phrase, holds: all.slice(0, limit).map((entry) => ({ slug: entry.slug, lines: entry.n, changed: entry.last, line: entry.line })), more: Math.max(0, all.length - limit), total: all.length, also: also.slice(0, 8), more_also: Math.max(0, also.length - 8) };
}

function around(db, brain, given, options = {}) {
  if (/[\\/]\s*$/.test(String(given || ''))) { const inside = folder(db, given, options); if (inside) return inside; }
  const page = resolve(db, given);
  // Not a page: a theme, then a folder, then whatever the brain says under that name.
  if (!page || page.ambiguous) {
    const carried = theme(db, brain, given, options);
    if (carried) {
      const said = spoken(db, given, { near: 5 });
      const has = new Set(carried.holds.map((entry) => entry.slug));
      return { ...carried, spoken: said ? said.holds.filter((entry) => !has.has(entry.slug)) : [] };
    }
    const other = folder(db, given, options) || (page && page.ambiguous ? null : spoken(db, given, options));
    if (other) return other;
  }
  if (!page) throw new BrainError('NOT_FOUND', `Nothing in the brain under "${given}".`, 'Name a page (projects/payroll), a folder (areas/people), a theme or a name the brain wrote down. `cogby map` is the top of the map; `cogby search "<words>"` looks through every passage.');
  if (page.ambiguous) throw new BrainError('AMBIGUOUS', `"${given}" names more than one page: ${page.ambiguous.join(', ')}.`, 'Give the slug.');
  const { behindOf, changedOn, newestLine, scoredLines, windowOf, wordsOf } = require('./map-for.cjs');
  const today = options.today || new Date().toISOString().slice(0, 10);
  const pageOf = db.prepare("SELECT id, slug, title, truth FROM pages WHERE id = ? AND source_id = 'brain'");

  // Its neighbours, strongest reason first; a page reached two ways keeps the stronger reason.
  const near = new Map();
  const put = (id, why, weight) => { if (id !== page.id && !near.has(id)) near.set(id, { id, why, weight }); };
  for (const link of related.of(db, page.id, { types: ['tag'] })) put(link.page, 'tagged', 3);
  if (isPersonOrOrg(page.slug)) {
    const first = String(page.title || '').split(/\s+/)[0].replace(/[^\p{L}\p{N}]/gu, '');
    if (first.length >= 3) {
      const since = new Date(Date.parse(`${today}T00:00:00Z`) - SPEAKS_DAYS * DAY_MS).toISOString().slice(0, 10);
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${first}(?:['’]s)?(?![\\p{L}\\p{N}])`, 'u');
      const counts = new Map();
      for (const row of db.prepare('SELECT page_id, summary FROM timeline_entries WHERE retracted = 0 AND record = 0 AND date >= ? AND summary LIKE ?').all(since, `%${first}%`)) {
        if (row.page_id !== page.id && re.test(row.summary)) counts.set(row.page_id, (counts.get(row.page_id) || 0) + 1);
      }
      const work = (id) => { const row = pageOf.get(id); return row && row.slug.toLowerCase().startsWith('projects/') ? 0 : 1; };
      for (const [id, n] of [...counts].sort((a, b) => b[1] - a[1] || work(a[0]) - work(b[0]) || a[0] - b[0])) put(id, `speaks of ${first} (${n} recent line${n === 1 ? '' : 's'})`, 2.5);
    }
  }
  for (const link of related.of(db, page.id, { types: ['shared-tag'] })) put(link.page, `theme ${link.via}`, 1 + Math.min(1, link.weight || 0));
  try {
    for (const row of db.prepare('SELECT to_page AS page FROM links WHERE from_page = ? AND to_page IS NOT NULL UNION SELECT from_page AS page FROM links WHERE to_page = ?').all(page.id, page.id)) put(row.page, 'linked', 1.5);
  } catch { /* no links */ }
  const shown = [];
  for (const entry of [...near.values()].sort((a, b) => b.weight - a.weight || a.id - b.id)) {
    const row = pageOf.get(entry.id);
    if (!row) continue;
    shown.push({ slug: ref(row.slug), why: entry.why, changed: changedOn(db, row.id), about: flat(cardSummary(row.truth) || '', ABOUT_CHARS) });
  }
  const limit = Math.max(1, Math.min(Number(options.near) || NEAR, 30));

  // Its lines: the newest, or with words the ones that hold the most of them, each cut around them.
  const max = Math.max(1, Math.min(Number(options.lines) || LINES, 30));
  const words = options.about ? wordsOf(options.about) : [];
  const { wanted, rows } = scoredLines(db, page.id, words, 400);
  const total = db.prepare('SELECT COUNT(*) AS n FROM timeline_entries WHERE page_id = ? AND retracted = 0 AND record = 0').get(page.id).n;
  const hits = words.length ? rows.filter((row) => row.hits).sort((a, b) => b.hits - a.hits || a.index - b.index).slice(0, max).sort((a, b) => a.index - b.index) : [];
  const lines = (hits.length ? hits : rows.slice(0, max)).map((row) => ({ date: row.date, text: hits.length ? windowOf(row.summary, wanted, LINE_CHARS) : flat(row.summary, LINE_CHARS) }));

  // The files beside a card, newest first: its deliverables, read where they are.
  let files = [];
  let moreFiles = 0;
  if (/\/card$/i.test(page.slug)) {
    const dir = path.join(brain, ...page.slug.split('/').slice(0, -1), 'output');
    try {
      const all = fs.readdirSync(dir, { withFileTypes: true }).map((entry) => {
        let at = 0;
        try { at = fs.statSync(path.join(dir, entry.name)).mtimeMs; } catch { at = 0; }
        return { name: `${entry.name}${entry.isDirectory() ? '/' : ''}`, at };
      }).sort((a, b) => b.at - a.at || (a.name < b.name ? -1 : 1));
      files = all.slice(0, FILES).map((entry) => `output/${entry.name}`);
      moreFiles = all.length - files.length;
    } catch { files = []; }
  }
  let fm = {};
  try { fm = JSON.parse(page.frontmatter) || {}; } catch { fm = {}; }
  let holds = [];
  let moreHeld = 0;
  if (/\/card$/i.test(page.slug)) {
    const inside = folder(db, page.slug.replace(/\/card$/i, ''), { near: 8 });
    if (inside) { holds = inside.holds; moreHeld = inside.more; }
  }
  const parent = page.slug.split('/').slice(0, /\/card$/i.test(page.slug) ? -2 : -1).join('/');
  let counts = { facts: 0, decisions: 0 };
  try {
    counts = {
      facts: db.prepare('SELECT COUNT(*) AS n FROM facts WHERE page_id = ? AND retracted_at IS NULL').get(page.id).n,
      decisions: db.prepare("SELECT COUNT(*) AS n FROM timeline_entries WHERE page_id = ? AND retracted = 0 AND summary LIKE 'decision:%'").get(page.id).n,
    };
  } catch { /* an index without these */ }
  return {
    kind: 'page', in: parent || null, holds, more_held: moreHeld, facts: counts.facts, decisions: counts.decisions,
    page: page.slug, title: page.title, about: cardSummary(page.truth) || null, status: fm.status || null,
    now: section(page.truth, 'Now').filter((item) => !/^\(.*\)$/.test(item.trim())).slice(0, 4).map((item) => flat(item, 140)), next: section(page.truth, 'Next').filter((item) => !/^\(.*\)$/.test(item.trim())).slice(0, 3).map((item) => flat(item, 140)),
    changed: changedOn(db, page.id), behind: behindOf(fm, newestLine(db, page.id)),
    near: shown.slice(0, limit), more_near: Math.max(0, shown.length - limit),
    lines, lines_total: total, lines_about: hits.length ? options.about : null,
    files, more_files: moreFiles,
  };
}

const held = (entry) => `- ${entry.slug}${entry.folder ? '/' : ''}${entry.changed ? ` · changed ${entry.changed}` : ''}${entry.pages ? ` · ${entry.pages} page${entry.pages === 1 ? '' : 's'} inside` : ''}${entry.about ? ` — ${entry.about}` : ''}`;

function text(result) {
  if (result.kind === 'folder' || result.kind === 'theme') {
    const head = result.kind === 'folder' ? `${result.folder}/ holds ${result.total}, newest first (go on with \`cogby around <one of them>\`):`
      : `Theme ${result.theme}${result.meaning ? ` (${result.meaning})` : ''}: ${result.total} page${result.total === 1 ? '' : 's'} carry it, newest first (go on with \`cogby around <page>\`):`;
    return [head, ...result.holds.map(held), ...(result.more ? [`- +${result.more} more: --near ${result.holds.length + result.more}`] : []),
      ...(result.spoken && result.spoken.length ? ['Other pages whose lines speak of it:', ...result.spoken.map((entry) => `- ${entry.slug} · ${entry.lines} line${entry.lines === 1 ? '' : 's'} · newest ${entry.changed}`)] : [])].join('\n');
  }
  if (result.kind === 'name') {
    return [`No page is named "${result.name}". Where the brain speaks of it, most first (go on with \`cogby around <page> --about "${result.name}"\`):`,
      ...result.holds.flatMap((entry) => [`- ${entry.slug} · ${entry.lines} line${entry.lines === 1 ? '' : 's'} · newest ${entry.changed}`, `  ${entry.changed} | ${entry.line}`]),
      ...(result.more ? [`- +${result.more} more pages: --near ${result.holds.length + result.more}`] : []),
      ...(result.also.length ? [`Also in the text of: ${result.also.join(', ')}${result.more_also ? ` (+${result.more_also} more)` : ''}`] : [])].join('\n');
  }
  const out = [`${ref(result.page)}${result.title && result.title !== ref(result.page).split('/').at(-1) ? ` (${result.title})` : ''}${result.status ? ` · ${result.status}` : ''}${result.changed ? ` · changed ${result.changed}` : ''}${result.behind ? ` · summary ${result.behind} days behind` : ''}`];
  if (result.about) out.push(`  ${result.about}`);
  if (result.now.length) out.push(`Now: ${result.now.join(' · ')}`);
  if (result.next.length) out.push(`Next: ${result.next.join(' · ')}`);
  if (result.near.length) {
    out.push('Near it (go on with `cogby around <page>`):');
    for (const entry of result.near) out.push(`- ${entry.slug} · ${entry.why}${entry.changed ? ` · changed ${entry.changed}` : ''}${entry.about ? ` — ${entry.about}` : ''}`);
    if (result.more_near) out.push(`- +${result.more_near} more: --near ${result.near.length + result.more_near}`);
  } else out.push('Near it: nothing linked or tagged yet.');
  if (result.lines.length) {
    out.push(result.lines_about ? `Its lines about "${result.lines_about}" (${result.lines_total} in all):` : `Its newest lines (${result.lines_total} in all; --about "<words>" picks the ones on a topic):`);
    for (const line of result.lines) out.push(`- ${line.date} | ${line.text}`);
  }
  if (result.holds && result.holds.length) {
    out.push(`Under it, newest first (all of them: \`cogby around ${ref(result.page)}/\`):`);
    for (const entry of result.holds) out.push(held(entry));
    if (result.more_held) out.push(`- +${result.more_held} more`);
  }
  if (result.facts || result.decisions) out.push(`On the page: ${[result.facts ? `${result.facts} fact${result.facts === 1 ? '' : 's'}` : '', result.decisions ? `${result.decisions} decision${result.decisions === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ')}.`);
  if (result.files.length) out.push(`Files: ${result.files.join(', ')}${result.more_files ? ` (+${result.more_files} more)` : ''}`);
  out.push(`The whole page: \`cogby get ${ref(result.page)}\`.${result.in ? ` One step up: \`cogby around ${result.in}\`.` : ''}`);
  return out.join('\n');
}

module.exports = { around, text, section, resolve, folder, theme, spoken };
