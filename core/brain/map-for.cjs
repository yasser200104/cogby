'use strict';

// The map for one ask: the few pages of the brain an agent should read before it answers, each with
// the day it last moved, whether its summary lags behind its lines, and its newest lines. Pointers,
// never the answer: the agent still reads the page. Put in front of the agent on every message by
// the prompt-pointers hook, and printed by `cogby map "<ask>"`. No model; a few reads of the index.
//
// How the pages are found:
//
//   seeds      pages the ask names: by title, page name, other name (`aliases:`), or the first word
//              of a person's or an organization's name when only one or two start with it; pages
//              carrying a theme the ask names (`harbor-brains` in "Harbor brain rollout"); then pages
//              the ask's other words single out (one to three pages hold them all). At most three.
//   expanded   from the seeds, by what links them, in this order: the theme the ask names, a page
//              name used as a tag, a theme they share (related.cjs), a written link. A weak link (a
//              theme on many pages, a written link) counts only when the page is also among the first
//              the ask's other words find. At most five pages in all.
//
// Silence is the default. The map says nothing unless a seed is a name, an other name or a theme of
// several words, a single name (with a capital inside a sentence, or in any case when the brain itself
// writes that word as a name: "rosalind" may be, "team" is not), or a passage holding every word: one
// common word ("work", "sales") is a hint for ranking, never a reason to speak.
//
// A name the brain has never written down (a capitalized phrase inside a sentence with no hit in any
// page: a person it does not know, a typo) is left out of the ask, and the map says so in one line,
// so pages that share the ask's other words are not taken for that name. Only when nothing else in
// the ask is known does it stay silent. Days and months are not names.
//
// Off switch, read at the moment of the call: COGBY_NO_TAGS leaves out other names and themes. The
// map itself is switched off by the hook (COGBY_NO_MAP, or BRAIN_NO_POINTERS).

const { off } = require('../lib/switches.cjs');
const related = require('./related.cjs');

const MAX_SEEDS = 3;
const MAX_PAGES = 5;
const LINES_A_PAGE = 2;
const LINE_CHARS = 90;
const CAP = 1200;
// A line that bears on the ask is cut around the words it shares with it, and given more room.
const MATCH_CHARS = 150;
// How many pages near a shown one are named beside it; how far back a name must have been written on
// a page for that page to count as speaking of it, and how many such pages are shown.
const NEAR_A_PAGE = 2;
const SPEAKS_DAYS = 21;
const SPEAKS_PAGES = 2;
// With no name in the ask, a line must hold this share of its words (and at least two) to point at its page.
const LINE_SHARE = 0.6;
const BEHIND_DAYS = 14;
const FIRST_NAME_MAX_PAGES = 2;
// A page reached by a weak link counts only when it is among the first pages the ask's words find.
const RELEVANT_TOP = 5;
// The ask's words single out a page when they find this few, or fewer.
const WORDS_SINGLE_OUT = 3;
// A word on more than this share of the passages singles out nothing.
const COMMON_SHARE = 0.04;
// A theme shared by three pages or fewer is a link that needs no other backing.
const STRONG_THEME_WEIGHT = 0.5;
const RECENT_DAYS = 14;
const DAY_MS = 86400000;
// Words that say nothing about which page: question words, the owner's verbs of work, and the words
// a brain uses for its own parts.
const STOP = new Set(`a an the and or but if then than that this these those there here of in on at to for with from by about into
against around between via per many much put
over after before under above is are was were be been being do does did done have has had can could should would will shall may
might must i you he she it we they me him her them my your his its our their what which who whom whose when where why how all
any both each few more most other some such no nor not only own same so too very just now also please make made get got give
gave take took go went come came see saw look looked want wanted need needed try tried use used run ran fix fixed add added
check checked read write wrote tell told say said know knew think thought again yet still let lets us one ok okay yes yeah
summary summarize status update thing things stuff work working right going next last first new`.split(/\s+/).filter(Boolean));

const HEADER = 'Brain pages for this ask (pointers to read, not the answer: open a page before you answer from it):';
// The next step, said once under the pages: the map is where a walk starts, not where it ends.
const FOOTER = 'These are starting points, not the answer and not the whole map. Walk from them as you judge useful: `cogby around <page, folder, theme or name>` shows what is next to it. Search is there if a walk does not get you there.';

// ---- words ----------------------------------------------------------------------------------------

// Plurals and the possessive only: names and themes are nouns, and a heavier stemmer matches words
// that are not the same thing.
function stem(word) {
  let w = String(word).toLowerCase().replace(/['’]s$/, '').replace(/['’]/g, '');
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith('sses')) return w.slice(0, -2);
  if (w.endsWith('s') && !/(?:us|ss|is)$/.test(w)) w = w.slice(0, -1);
  return w;
}

// The ask as tokens: what was typed, its stem, whether it was capitalized (or all capitals), whether
// it opens a sentence (its capital is then the sentence's), and whether it is a word worth matching
// (not a stop word, not a lone letter). Code, links and file paths are not the ask.
function tokens(ask) {
  const text = String(ask || '')
    .replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ')
    .replace(/\bhttps?:\/\/\S+/gi, ' ').replace(/[\w./\\-]+\.(?:md|cjs|mjs|js|json|html|png|pdf|csv)\b/gi, ' ');
  const out = [];
  for (const m of text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)) {
    const raw = m[0];
    const base = raw.replace(/['’].*$/, '');
    const s = stem(raw);
    out.push({
      raw, base, stem: s, at: out.length, cap: /^\p{Lu}/u.test(raw),
      caps: base.length >= 2 && /^[\p{Lu}\p{N}]+$/u.test(base) && /\p{Lu}/u.test(base),
      start: /(?:^|[.?!:;\n])["'“‘(\s]*$/u.test(text.slice(0, m.index)),
      word: base.length > 1 && !STOP.has(base.toLowerCase()) && !STOP.has(s),
    });
  }
  return out;
}

// Days and months are written with a capital and name no page: "Thursday Dec 3" is a date.
const CALENDAR = new Set(`monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun
january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec`.split(/\s+/));
const isCalendar = (token) => CALENDAR.has(token.base.toLowerCase());

const wordsOf = (text) => (String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map(stem).filter((w) => w.length > 1 && !STOP.has(w));

// A looser form, for matching a line to an ask only: "closes" and "closed", "forward" and "forwarded".
// Never used to name a page.
const loose = (word) => { const s = stem(word); return s.length > 5 ? s.replace(/(?:ing|ed|es|e)$/, '') : s; };
const looseOf = (text) => (String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map(stem).filter((w) => w.length > 1 && !STOP.has(w)).map(loose);

// ---- what the brain calls things ----------------------------------------------------------------

const tailOf = (slug) => {
  const parts = String(slug).split('/');
  return parts.at(-1) === 'card' ? parts.at(-2) : parts.at(-1);
};
const isPersonOrOrg = (slug) => /^areas\/(?:people|organizations)\//i.test(slug);

// Every page a map may show, with its names: [{ id, slug, title, names: [{ words, kind }] }]. Only
// these rows are read: a brain holds thousands of pages a map never shows.
function universe(db, useTags) {
  const pages = db.prepare("SELECT id, slug, title FROM pages WHERE source_id = 'brain' AND (slug LIKE 'projects/%/card' OR slug LIKE 'areas/%')").all()
    .filter((row) => related.shown(row.slug) && !related.CONTAINER_RE.test(row.slug));
  const aliases = new Map();
  if (useTags) {
    try {
      for (const row of db.prepare('SELECT page_id, alias FROM aliases').all()) {
        if (!aliases.has(row.page_id)) aliases.set(row.page_id, []);
        aliases.get(row.page_id).push(row.alias);
      }
    } catch { /* no alias table yet */ }
  }
  for (const row of pages) {
    const names = new Map();
    const put = (text, kind) => { const words = wordsOf(text); if (words.length && !names.has(words.join(' '))) names.set(words.join(' '), { words, kind }); };
    put(row.title, 'title');
    put(tailOf(row.slug).replace(/-/g, ' '), 'name');
    for (const alias of aliases.get(row.id) || []) put(alias, 'alias');
    row.names = [...names.values()];
    // As written: how another page's line would name this one (speaksOf).
    row.written = [...new Set([row.title, tailOf(row.slug), tailOf(row.slug).replace(/-/g, ' '), ...(aliases.get(row.id) || [])].map((name) => String(name || '').trim()).filter(Boolean))];
  }
  return pages;
}

// The themes in use, by every spelling: spelling -> theme. A tag that is a page's name is a name,
// not a theme, and is left out.
function themes(db, brain, pageNames) {
  const out = new Map();
  let listed = [];
  try { listed = brain ? require('../lib/theme-list.cjs').readThemeList(brain).themes : []; } catch { listed = []; }
  for (const theme of listed) { out.set(theme.name, theme.name); for (const spelling of theme.also) if (!out.has(spelling)) out.set(spelling, theme.name); }
  try { for (const row of db.prepare('SELECT DISTINCT tag FROM tags').all()) if (!out.has(row.tag) && !pageNames.has(row.tag)) out.set(row.tag, row.tag); } catch { /* no tag table yet */ }
  return out;
}

// Where `words` occur in the ask's words, in order, with at most one other word between two of them:
// [{ start, end }] in positions of `list`.
function find(list, words) {
  const spans = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].stem !== words[0]) continue;
    let at = i;
    let ok = true;
    for (let j = 1; j < words.length; j++) {
      const next = list.slice(at + 1, at + 3).findIndex((token) => token.stem === words[j]);
      if (next === -1) { ok = false; break; }
      at += 1 + next;
    }
    if (ok) spans.push({ start: i, end: at });
  }
  return spans;
}

// ---- the index ------------------------------------------------------------------------------------

const plain = (token) => token.base.toLowerCase();
const ftsWord = (word) => /^[\p{L}\p{N}]+$/u.test(word);

// The words worth asking the full-text index about: not ones on so many passages that they single out
// nothing ("project", or the name of the firm in its own brain). Counting a word is cheap; ranking every
// passage that holds a common one is not.
function specific(db, list) {
  let total = 0;
  try { total = Number((db.prepare('SELECT MAX(id) AS n FROM chunks').get() || {}).n) || 0; } catch { total = 0; }
  const most = Math.max(40, Math.round(total * COMMON_SHARE));
  const count = db.prepare('SELECT COUNT(*) AS n FROM chunks_fts WHERE chunks_fts MATCH ?');
  const out = [];
  for (const word of [...new Set(list.map(plain).filter(ftsWord))]) {
    let n = 0;
    try { n = count.get(`text : "${word}"`).n; } catch { n = 0; }
    if (n && n <= most) out.push(word);
  }
  return out;
}

// The pages a map may show whose passages hold the words, best first: page id -> rank (0 is best).
function ranked(db, words, joiner, shown, limit = 300) {
  const out = new Map();
  if (!words.length) return out;
  try {
    const rows = db.prepare(`SELECT rowid AS id FROM chunks_fts WHERE chunks_fts MATCH ? ORDER BY rank LIMIT ${limit}`).all(`text : (${words.map((w) => `"${w}"`).join(joiner)})`);
    if (!rows.length) return out;
    const pageOf = new Map(db.prepare(`SELECT id, page_id FROM chunks WHERE id IN (${rows.map(() => '?').join(', ')})`).all(...rows.map((row) => row.id)).map((row) => [row.id, row.page_id]));
    for (const row of rows) { const id = pageOf.get(row.id); if (shown.has(id) && !out.has(id)) out.set(id, out.size); }
  } catch { /* a word FTS cannot read: no hit */ }
  return out;
}

// True when the brain has written the phrase down anywhere: a page of the brain, its archive included.
function known(db, phrase) {
  const words = phrase.map(plain).filter(ftsWord);
  if (!words.length) return true;
  try { return !!db.prepare('SELECT 1 AS found FROM chunks_fts WHERE chunks_fts MATCH ? LIMIT 1').get(`"${words.join(' ')}"`); } catch { return true; }
}

// True when the brain itself writes the word as a name: with a capital in at least NAME_SHARE of its
// uses inside a sentence (after a lower-case word, a digit or a comma), in the passages that hold it
// most. This is how a single name typed in lower case ("pending with rosalind") still names its page,
// while a name that is also a common word in this brain ("team", "website", "garden" in a brain full
// of garden beds) needs its capital, as before.
const NAME_SHARE = 0.8;
const NAME_MIN_USES = 3;
const NAME_PASSAGES = 100;
function writtenAsName(db, word) {
  if (!ftsWord(word)) return false;
  let rows = [];
  try { rows = db.prepare(`SELECT c.text FROM chunks_fts f JOIN chunks c ON c.id = f.rowid WHERE chunks_fts MATCH ? ORDER BY rank LIMIT ${NAME_PASSAGES}`).all(`text : "${word}"`); } catch { return false; }
  const re = new RegExp(String.raw`(?<=[\p{Ll}\p{N},;] )(${word})(?:['’]s|s)?(?![\p{L}\p{N}])`, 'giu');
  let capital = 0;
  let uses = 0;
  for (const row of rows) for (const m of String(row.text).matchAll(re)) { uses++; if (/^\p{Lu}/u.test(m[1])) capital++; }
  return uses >= NAME_MIN_USES && capital / uses >= NAME_SHARE;
}

const days = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const isoDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// The day of a page's newest line: what its summary is measured against (behindOf).
function newestLine(db, pageId) {
  const row = db.prepare('SELECT MAX(date) AS d FROM timeline_entries WHERE page_id = ? AND retracted = 0 AND record = 0').get(pageId);
  return row && row.d ? row.d : null;
}

// The day a page last moved: its newest line, or the newest day a fact was recorded.
function changedOn(db, pageId) {
  const row = db.prepare(`SELECT MAX(d) AS d FROM (
    SELECT MAX(date) AS d FROM timeline_entries WHERE page_id = ? AND retracted = 0 AND record = 0
    UNION ALL SELECT MAX(COALESCE(recorded, valid_from)) AS d FROM facts WHERE page_id = ? AND retracted_at IS NULL)`).get(pageId, pageId);
  return row && row.d ? row.d : null;
}

// How many days a page's summary lags behind its newest line: the newest line's day minus
// `last-reviewed`, when that is more than 14 days. null when it does not lag, or says no review day.
function behindOf(frontmatter, newest) {
  let fm = frontmatter;
  if (typeof fm === 'string') { try { fm = JSON.parse(fm) || {}; } catch { fm = {}; } }
  const reviewed = fm && fm['last-reviewed'];
  if (!isDay(reviewed) || !isDay(newest)) return null;
  const lag = days(reviewed, newest);
  return lag > BEHIND_DAYS ? lag : null;
}

const cut = (text, max = LINE_CHARS) => {
  const flat = String(text || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

// A long line cut to the stretch that holds the most of the ask's words, so what bears on the ask is
// what is shown, wherever it sits in the line. A line that fits is shown whole.
function windowOf(text, wanted, width) {
  const flat = String(text || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (flat.length <= width || !wanted.size) return cut(flat, width);
  const hits = [];
  for (const m of flat.matchAll(/[\p{L}\p{N}]+/gu)) { const w = loose(m[0]); if (wanted.has(w)) hits.push({ at: m.index, w }); }
  if (!hits.length) return cut(flat, width);
  let best = { start: 0, n: -1 };
  for (const hit of hits) {
    const start = Math.max(0, hit.at - 24);
    const n = new Set(hits.filter((h) => h.at >= start && h.at < start + width - 2).map((h) => h.w)).size;
    if (n > best.n) best = { start, n };
  }
  if (best.start === 0) return cut(flat, width);
  let start = Math.min(best.start, flat.length - (width - 2));
  const space = flat.indexOf(' ', start);
  if (space !== -1 && space - start < 16) start = space + 1;
  const piece = flat.slice(start, start + width - 2).trimEnd();
  return `…${piece}${start + width - 2 < flat.length ? '…' : ''}`;
}

// The lines of a page scored against the ask: each with how many of the ask's words it holds.
function scoredLines(db, pageId, words, limit = 200) {
  const rows = db.prepare(`SELECT date, summary FROM timeline_entries WHERE page_id = ? AND retracted = 0 AND record = 0 ORDER BY date DESC, rowid DESC LIMIT ${limit}`).all(pageId);
  const wanted = new Set(words.map(loose));
  return { wanted, rows: rows.map((row, index) => ({ ...row, index, hits: wanted.size ? new Set(looseOf(row.summary).filter((w) => wanted.has(w))).size : 0 })) };
}

// One or two of a page's lines: the one that holds the most of the ask's words (the newest such), cut
// around them, and the newest of all, so the agent sees both what bears on the ask and where the page
// stands. `matched` marks the first kind.
function linesOf(db, pageId, words, max = LINES_A_PAGE, width = LINE_CHARS, first = []) {
  const { wanted, rows: scored } = scoredLines(db, pageId, [...words, ...first]);
  if (!scored.length) return [];
  // The word a page was picked for (the name it speaks of) weighs more than the ask's other words.
  if (first.length) {
    const prefer = new Set(first.map(loose));
    for (const row of scored) if (row.hits && looseOf(row.summary).some((w) => prefer.has(w))) row.hits += 10;
  }
  const best = scored.filter((row) => row.hits).sort((a, b) => b.hits - a.hits || a.index - b.index)[0];
  const picked = [];
  if (best) picked.push(best);
  for (const row of scored) { if (picked.length >= max) break; if (!picked.includes(row)) picked.push(row); }
  return picked.slice(0, max).sort((a, b) => a.index - b.index)
    .map((row) => ({ date: row.date, key: `${row.date}|${String(row.summary).slice(0, 40)}`,
      ...(row === best ? { text: windowOf(row.summary, wanted, Math.max(width, MATCH_CHARS)), matched: true } : { text: cut(row.summary, width) }) }));
}

// The newest lines that hold a word of the query, up to `max`; when none does, the newest line, so a
// hit never shows the summary alone (search.cjs). With `since`, only the lines of that day or later.
function matchingLines(db, pageId, words, max = LINES_A_PAGE, width = 160, since = null) {
  const rows = db.prepare('SELECT date, summary FROM timeline_entries WHERE page_id = ? AND retracted = 0 AND record = 0 AND date >= ? ORDER BY date DESC, rowid DESC LIMIT 200').all(pageId, since || '');
  const wanted = new Set(words);
  const hits = wanted.size ? rows.filter((row) => wordsOf(row.summary).some((w) => wanted.has(w))).slice(0, max) : [];
  return { matched: hits.length > 0, lines: (hits.length ? hits : rows.slice(0, 1)).map(({ date, summary }) => ({ date, text: cut(summary, width) })) };
}

// The themes a text names, by any of their spellings: [{ theme, words }], longest first. One word
// counts here (a search for "hiring" means the theme); the map asks for more (mapFor).
function themesIn(db, brain, text) {
  const content = tokens(text).filter((token) => token.word);
  if (!content.length) return [];
  let names = new Set();
  try { names = new Set(require('./tags.cjs').pageNames(db).keys()); } catch { names = new Set(); }
  const found = new Map();
  for (const [spelling, theme] of themes(db, brain, names)) {
    const words = spelling.split('-').map(stem).filter((w) => w.length > 1 && !STOP.has(w));
    if (words.length && find(content, words).length && (!found.has(theme) || found.get(theme) < words.length)) found.set(theme, words.length);
  }
  return [...found].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([theme, words]) => ({ theme, words }));
}

// Page id -> the themes it carries, on the page or on its lines, each by its theme's name.
function carriedThemes(db, brain) {
  const out = new Map();
  let names = new Set();
  try { names = new Set(require('./tags.cjs').pageNames(db).keys()); } catch { names = new Set(); }
  const themeOf = themes(db, brain, names);
  try {
    for (const row of db.prepare('SELECT DISTINCT page_id, tag FROM tags').all()) {
      const tag = themeOf.get(row.tag) || row.tag;
      if (!out.has(row.page_id)) out.set(row.page_id, new Set());
      out.get(row.page_id).add(tag);
    }
  } catch { /* no tag table yet */ }
  return out;
}

// ---- pointing without a page's name ----------------------------------------------------------------

const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);
const nameRe = (word) => new RegExp(`(?<![\\p{L}\\p{N}])${capital(word).replace(/[^\p{L}\p{N}]/gu, '')}(?:['’]s)?(?![\\p{L}\\p{N}])`, 'u');

// The pages whose recent lines speak of a page the ask names, the ones that do so most first: a
// person, an organization, a project, an area. What is on someone's plate, where a client came up,
// which other work mentions a project: none of that is on the named page itself.
//
// How a page is spoken of: by its name of several words as written (its title, its folder name, one
// of its other names), in any case; a person or an organization also by the single word the ask used,
// with its capital (a person called Job, not every job). A project named by one plain word ("website")
// is not looked for by that word: it would be found everywhere.
//
// A person or an organization needs no more than that. For a project or an area, when the ask says
// more than the name, a page must also be among the first its other words find (`need`).
function speaksOf({ db, seeds, kept, content, byId, today, hasRest }) {
  const out = [];
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - SPEAKS_DAYS * DAY_MS).toISOString().slice(0, 10);
  const find = db.prepare('SELECT page_id, date, summary FROM timeline_entries WHERE retracted = 0 AND record = 0 AND date >= ? AND summary LIKE ?');
  for (const seed of seeds) {
    const page = byId.get(seed.id);
    if (!page) continue;
    const who = isPersonOrOrg(page.slug);
    const tests = [];
    for (const name of page.written || []) {
      if (!/[\s-]/.test(name) || name.length < 6) continue;
      const lower = name.toLowerCase();
      tests.push({ like: `%${name.replace(/[%_]/g, ' ')}%`, ok: (text) => text.toLowerCase().includes(lower), word: null });
    }
    let label = (page.written || [])[0] || '';
    const match = kept.find((m) => m.page === seed.id && m.kind !== 'theme');
    if (who && match) {
      const word = plain(content[match.start]);
      if (word.length >= 3 && ftsWord(word)) {
        const re = nameRe(word);
        tests.push({ like: `%${capital(word)}%`, ok: (text) => re.test(text), word });
        label = capital(word);
      }
    }
    if (!tests.length) continue;
    const counts = new Map();
    const seenRows = new Set();
    for (const check of tests) {
      let rows = [];
      try { rows = find.all(since, check.like); } catch { rows = []; }
      for (const row of rows) {
        const key = `${row.page_id}|${row.date}|${row.summary.slice(0, 40)}`;
        if (seenRows.has(key) || row.page_id === seed.id || !byId.has(row.page_id) || isPersonOrOrg(byId.get(row.page_id).slug) || !check.ok(row.summary)) continue;
        seenRows.add(key);
        const got = counts.get(row.page_id) || { n: 0, last: '' };
        counts.set(row.page_id, { n: got.n + 1, last: row.date > got.last ? row.date : got.last });
      }
    }
    const best = [...counts].sort((a, b) => b[1].n - a[1].n || (b[1].last < a[1].last ? -1 : b[1].last > a[1].last ? 1 : 0) || a[0] - b[0]).slice(0, SPEAKS_PAGES);
    const words = [...new Set(wordsOf(label))];
    for (const [id] of best) out.push({ id, why: `speaks of ${label}`, need: !who && hasRest, words, weight: 0 });
  }
  return out;
}

// See mapFor: a written-down name with no page, named beside a page. At most two names, one page each.
function alsoNamed({ db, rest, shownIds, asName }) {
  const out = [];
  const names = [];
  for (const token of rest) {
    const word = plain(token);
    if (word.length < 3 || !ftsWord(word) || isCalendar(token) || names.includes(word)) continue;
    let named = token.caps || (token.cap && !token.start);
    if (!named) { if (!asName.has(word)) asName.set(word, writtenAsName(db, word)); named = asName.get(word); }
    if (named) names.push(word);
  }
  for (const word of names.slice(0, 2)) {
    const holders = ranked(db, [word], ' AND ', shownIds);
    for (const id of [...holders.keys()].slice(0, 3)) {
      if (scoredLines(db, id, [stem(word)]).rows.some((row) => row.hits)) { out.push({ id, why: `speaks of ${capital(word)}`, need: true, words: [stem(word)], weight: 0 }); break; }
    }
  }
  return out;
}

// With no page named: [{ id, why, words }] or null. See mapFor.
function elsewhere({ db, asked, byId, shownIds, context, asName }) {
  const words = specific(db, asked);
  if (!words.length) return null;
  const tokenOf = new Map(asked.map((token) => [plain(token), token]));
  const isName = (word) => {
    const token = tokenOf.get(word);
    if (!token || word.length < 3) return false;
    if (token.caps || (token.cap && !token.start)) return true;
    if (!asName.has(word)) asName.set(word, writtenAsName(db, word));
    return asName.get(word);
  };
  const stems = words.map(stem);
  const bestLine = (id, wanted) => scoredLines(db, id, wanted).rows.reduce((most, row) => (row.hits > most ? row.hits : most), 0);
  const order = ranked(db, words, ' OR ', shownIds);
  const rank = (id) => (order.has(id) ? order.get(id) : 1e9);

  // 1. A name with no page of its own: the pages that speak of it, the ones that also hold the ask's
  //    other words first.
  const names = words.filter(isName);
  if (names.length) {
    const holders = ranked(db, names, ' AND ', shownIds);
    const nameStems = names.map(stem);
    const others = Math.min(2, stems.length);
    const picked = [...holders.keys()].filter((id) => bestLine(id, nameStems) > 0)
      .sort((a, b) => rank(a) - rank(b) || holders.get(a) - holders.get(b)).slice(0, 2)
      .filter((id, index) => index === 0 || bestLine(id, stems) >= others);
    if (picked.length) return picked.map((id) => ({ id, why: `speaks of ${names.map(capital).join(' ')}`, words: stems, first: nameStems }));
  }
  // 2. The pages this chat is on, and the ones next to them, when a line of theirs holds the ask's words.
  if (context.length) {
    const bySlug = new Map([...byId.values()].map((row) => [row.slug, row.id]));
    const around = new Map();
    for (const slug of context) {
      const id = bySlug.get(slug);
      if (id === undefined) continue;
      around.set(id, slug);
      for (const link of related.of(db, id)) if (byId.has(link.page) && !around.has(link.page)) around.set(link.page, slug);
    }
    const need = stems.length >= 3 ? 2 : 1;
    const hit = [...around.keys()].map((id) => ({ id, hits: bestLine(id, stems) })).filter((entry) => entry.hits >= need)
      .sort((a, b) => b.hits - a.hits || rank(a.id) - rank(b.id) || a.id - b.id).slice(0, 2);
    if (hit.length) return hit.map((entry) => ({ id: entry.id, why: `follows ${around.get(entry.id)}`, words: stems }));
  }
  // 3. A line that holds most of the ask's words. One or two words are a topic, not a pointer.
  if (stems.length >= 3) {
    const need = Math.max(2, Math.ceil(stems.length * LINE_SHARE));
    const hit = [...order.keys()].slice(0, 8).map((id) => ({ id, hits: bestLine(id, stems) })).filter((entry) => entry.hits >= need)
      .sort((a, b) => b.hits - a.hits || rank(a.id) - rank(b.id)).slice(0, 2);
    if (hit.length) return hit.map((entry) => ({ id: entry.id, why: 'its lines', words: stems }));
  }
  return null;
}

// ---- the map ------------------------------------------------------------------------------------

// { pages: [{ slug, title, changed, behind, lines, why }], seeds, silent, why, text }.
function mapFor(db, ask, opts = {}) {
  const env = opts.env || process.env;
  const useTags = !off('COGBY_NO_TAGS', env);
  const now = opts.now ? new Date(opts.now) : require('../lib/clock.cjs').now(env);
  const today = isoDay(now);
  const silent = (why) => ({ pages: [], seeds: [], silent: true, why, text: '' });
  const list = tokens(ask);
  const content = list.filter((token) => token.word);
  if (!content.length) return silent('no words to match');

  const pages = universe(db, useTags);
  const byId = new Map(pages.map((row) => [row.id, row]));
  const pageNames = new Set(pages.map((row) => tailOf(row.slug)));
  const matches = [];
  // Names, matched on the ask's own words (stop words left out, so "Sales and Harbor brains" and
  // "sales brains" are read alike).
  for (const row of pages) {
    for (const name of row.names) for (const span of find(content, name.words)) matches.push({ ...span, len: name.words.length, page: row.id, kind: name.kind });
  }
  // The first word of a person's or an organization's name, when no more than two of them start
  // with it: "Pinecrest" for Pinecrest Trust. A word that starts many names names none of them.
  const firsts = new Map();
  for (const row of pages) {
    if (!isPersonOrOrg(row.slug)) continue;
    for (const name of row.names) {
      if (name.words.length < 2 || name.words[0].length < 4) continue;
      if (!firsts.has(name.words[0])) firsts.set(name.words[0], new Set());
      firsts.get(name.words[0]).add(row.id);
    }
  }
  for (const [first, ids] of firsts) {
    if (ids.size > FIRST_NAME_MAX_PAGES) continue;
    for (const span of find(content, [first])) for (const id of ids) matches.push({ ...span, len: 1, page: id, kind: 'first-name' });
  }
  const themeOf = useTags ? themes(db, opts.brain, pageNames) : new Map();
  const themeWords = new Map();
  for (const [spelling, theme] of themeOf) {
    const words = spelling.split('-').map(stem).filter((w) => w.length > 1 && !STOP.has(w));
    if (words.length) themeWords.set(words.join(' '), { words, theme });
  }
  for (const { words, theme } of themeWords.values()) for (const span of find(content, words)) matches.push({ ...span, len: words.length, theme, kind: 'theme' });

  // A shorter match inside a longer one is the longer one's word: "Harbor" in "Harbor brain" is not a
  // second name.
  matches.sort((a, b) => b.len - a.len || a.start - b.start);
  const kept = [];
  for (const m of matches) if (!kept.some((k) => k.len > m.len && k.start <= m.start && m.end <= k.end)) kept.push(m);
  // A word that is a page's whole name names that page, not the people or organizations whose names
  // start with it: "Harbor" is areas/harbor, not every Harbor something.
  const whole = new Set(kept.filter((m) => m.kind !== 'first-name' && m.kind !== 'theme' && m.len === 1).map((m) => m.start));
  for (let i = kept.length - 1; i >= 0; i--) if (kept[i].kind === 'first-name' && whole.has(kept[i].start)) kept.splice(i, 1);
  // A name of several words is a name however it is typed; so is one in capitals, or one with a
  // capital inside a sentence. A capital that opens a sentence is the sentence's, unless the page is
  // a person or an organization. Any other single word (in lower case, or opening a sentence) is a
  // name when the brain itself writes it as one (writtenAsName).
  const asName = new Map();
  const strong = (m) => {
    if (m.kind === 'theme') return m.len > 1;
    if (m.len > 1) return true;
    const token = content[m.start];
    if (token.caps) return true;
    if (token.cap && (!token.start || isPersonOrOrg(byId.get(m.page).slug))) return true;
    const word = plain(token);
    if (!asName.has(word)) asName.set(word, writtenAsName(db, word));
    return asName.get(word);
  };
  const used = new Set();
  for (const m of kept) if (strong(m)) for (let i = m.start; i <= m.end; i++) used.add(i);

  // A name the brain has never written down (a person it does not know, a typo): left out of the ask,
  // so pages sharing its other words are not taken for it, and said in the map. A day or a month is
  // not a name, nor is a lone capital opening a sentence ("Invoices?" may be a plain word).
  const caps = [];
  let run = [];
  content.forEach((token, index) => {
    const prev = content[index - 1];
    const free = (token.cap || token.caps) && !used.has(index) && !isCalendar(token);
    if (run.length && (!free || !prev || token.at !== prev.at + 1)) { caps.push(run); run = []; }
    if (free) run.push(token);
  });
  if (run.length) caps.push(run);
  const unknown = caps.filter((phrase) => !(phrase.length === 1 && phrase[0].start && !phrase[0].caps) && !known(db, phrase));
  const dropped = new Set(unknown.flat());
  const unknownNames = unknown.map((phrase) => phrase.map((token) => token.base).join(' '));
  const nothingKnown = () => silent(unknownNames.length ? `"${unknownNames[0]}" is not in the brain` : 'nothing in the ask names a page, an other name or a theme');
  const asked = content.filter((token) => !dropped.has(token));
  if (!asked.length) return nothingKnown();

  // What the rest of the ask is about: its words that no name took, the ones that single something out.
  const rest = content.filter((token, index) => !used.has(index) && !dropped.has(token));
  const restWords = [...new Set(rest.map((token) => token.stem))];
  const restSpecific = specific(db, rest);
  const shownIds = new Set(byId.keys());
  const relevance = ranked(db, restSpecific, ' OR ', shownIds);
  const relevant = (id) => relevance.has(id) && relevance.get(id) < RELEVANT_TOP;

  const cand = new Map();
  const at = (id) => { if (!cand.has(id)) cand.set(id, { id, strong: 0, weak: 0, themes: new Set(), words: false }); return cand.get(id); };
  const askThemes = new Set();
  const weakThemes = new Set();
  for (const m of kept) {
    if (m.kind === 'theme') { (strong(m) ? askThemes : weakThemes).add(m.theme); continue; }
    if (strong(m)) at(m.page).strong += m.len > 1 ? 2 : 1;
  }
  // Pages carrying a theme the ask names.
  const carriers = new Map(); // theme -> Set of page ids
  try {
    for (const row of db.prepare('SELECT DISTINCT page_id, tag FROM tags').all()) {
      const theme = themeOf.get(row.tag);
      if (!theme || !byId.has(row.page_id)) continue;
      if (!carriers.has(theme)) carriers.set(theme, new Set());
      carriers.get(theme).add(row.page_id);
    }
  } catch { /* no tag table */ }
  for (const theme of askThemes) for (const id of carriers.get(theme) || []) at(id).themes.add(theme);
  for (const theme of weakThemes) for (const id of carriers.get(theme) || []) if (cand.has(id)) cand.get(id).weak += 1;
  // Words that single out a page or two: at least two words that one to three pages hold together
  // (one word is a topic, not a page). With a name in the ask, the rest of its words, and also one
  // rare word that is part of the name of one or two pages ("the orchard" for orchard-rollout).
  const byWords = (words) => {
    if (words.length < 2) return [];
    const hits = ranked(db, words, ' AND ', shownIds, 60);
    return hits.size && hits.size <= WORDS_SINGLE_OUT ? [...hits.keys()] : [];
  };
  const named = [...cand.values()].some((c) => c.strong || c.themes.size);
  for (const id of named ? byWords(restSpecific) : byWords(specific(db, asked))) at(id).words = true;
  if (named) {
    const rare = new Set(restSpecific.map(stem).filter((w) => w.length >= 4));
    const holders = new Map();
    for (const row of pages) for (const name of row.names) for (const w of name.words) if (rare.has(w)) { if (!holders.has(w)) holders.set(w, new Set()); holders.get(w).add(row.id); }
    for (const ids of holders.values()) if (ids.size <= FIRST_NAME_MAX_PAGES) for (const id of ids) at(id).words = true;
  }

  const changed = new Map();
  const changedOf = (id) => { if (!changed.has(id)) changed.set(id, changedOn(db, id) || ''); return changed.get(id); };
  const newer = (a, b) => (changedOf(b) < changedOf(a) ? -1 : changedOf(b) > changedOf(a) ? 1 : 0);
  const score = (c) => c.strong * 4 + (c.themes.size ? 3 : 0) + (c.words ? 2 : 0) + c.weak + (relevance.has(c.id) ? 2 / (1 + relevance.get(c.id)) : 0);
  const seedable = [...cand.values()].filter((c) => c.strong || c.themes.size || c.words).sort((a, b) => score(b) - score(a) || newer(a.id, b.id) || a.id - b.id);
  // Nothing in the ask names a page. Three more ways to point, each needing a line that bears on it:
  // a name the brain wrote down that has no page of its own ("is Maren still blocked?": the pages that
  // speak of Maren); the pages this chat is already on, when the ask goes on about them ("and the
  // budget?"); and a line that holds most of the ask's words.
  let alt = null;
  if (!seedable.length) {
    alt = elsewhere({ db, asked, byId, shownIds, context: opts.context || [], asName });
    if (!alt) return nothingKnown();
  }

  const seeds = alt ? [] : seedable.slice(0, MAX_SEEDS);
  const whyOf = (c) => (c.strong ? 'named' : c.themes.size ? `tag ${[...c.themes][0]}` : 'its words');
  const chosen = new Map(alt ? alt.map((entry) => [entry.id, entry]) : seeds.map((c) => [c.id, { id: c.id, why: whyOf(c) }]));
  // The other pages carrying the ask's theme come first, then what the seeds link to, strongest
  // link first. A link that says little (a theme on many pages, a written link) must be
  // backed by the ask's words.
  const tiers = [seedable.slice(MAX_SEEDS).map((c) => ({ id: c.id, why: whyOf(c), need: !(c.strong || c.themes.size) }))];
  const linked = (types, need) => {
    const out = [];
    for (const seed of seeds) {
      for (const link of related.of(db, seed.id, { types })) {
        if (!byId.has(link.page)) continue;
        const from = byId.get(seed.id).slug;
        const why = link.type === 'shared-tag' ? `tag ${link.via}, like ${from}` : `tagged with ${from}`;
        out.push({ id: link.page, why, need: need(link), weight: link.weight });
      }
    }
    return out;
  };
  if (useTags) {
    tiers.push(linked(['tag'], () => false));
    tiers.push(linked(['shared-tag'], (link) => link.weight < STRONG_THEME_WEIGHT));
  }
  const written = [];
  const links = db.prepare("SELECT to_page AS page FROM links WHERE from_page = ? AND to_page IS NOT NULL AND type != 'named' UNION SELECT from_page AS page FROM links WHERE to_page = ? AND type != 'named'");
  for (const seed of seeds) {
    for (const row of links.all(seed.id, seed.id)) if (byId.has(row.page)) written.push({ id: row.page, why: `linked with ${byId.get(seed.id).slug}`, need: true, recent: true });
  }
  let entityOrgs = [];
  // The concepts the ask names (people, clients, projects, tools, topics), tied by the lines that name
  // them (links of type `named`, core/brain/names.cjs): a live page that names two of them ("Priya
  // and Omar's call" is on Bluefin Tours' page), then a person's organizations. Archived work is
  // done, and left out. Off with COGBY_NO_TAGS=1, with the other names.
  if (useTags) {
    const named = db.prepare("SELECT from_page AS page FROM links WHERE to_page = ? AND type = 'named' UNION SELECT to_page AS page FROM links WHERE from_page = ? AND type = 'named' AND to_page IS NOT NULL");
    const entitySeeds = seeds;
    const hits = new Map();
    for (const seed of entitySeeds) {
      for (const { page: id } of named.all(seed.id, seed.id)) {
        if (!byId.has(id) || /^archive\//i.test(byId.get(id).slug) || !changedOf(id)) continue;
        if (!hits.has(id)) hits.set(id, new Set());
        hits.get(id).add(seed.id);
      }
    }
    const isOrg = (id) => /^areas\/organizations\//i.test(byId.get(id).slug);
    const pick = (keep) => [...hits].filter(keep)
      .sort((a, b) => b[1].size - a[1].size || newer(a[0], b[0]) || a[0] - b[0])
      .slice(0, 3)
      .map(([id, by]) => ({ id, why: `names ${[...by].map((s) => byId.get(s).slug).join(' and ')}`, need: false, recent: true }));
    tiers.push(pick(([, by]) => by.size >= 2));
    // A person's organizations come after where they show up lately (below).
    entityOrgs = pick(([id, by]) => by.size < 2 && isOrg(id));
  }
  tiers.push(written);
  // Where a named person or organization shows up lately: the pages whose recent lines speak of them.
  // "What is on Maren's plate" is answered there, not on Maren's own page.
  tiers.push(speaksOf({ db, seeds, kept, content, byId, today, hasRest: restSpecific.length > 0 }));
  tiers.push(entityOrgs);
  // A thing the ask names beside a page, that the brain wrote down but gave no page (a tool, a product,
  // a contact): the pages whose lines speak of it, when the ask's other words find them too.
  tiers.push(alsoNamed({ db, rest, shownIds, asName }));
  // With nothing else in the ask than names, a page linked to a named one that moved in the last two
  // weeks is the best pointer there is ("and Sam?").
  const nothingElse = !restWords.length;
  const fresh = (id) => { const day = changedOf(id); return !!day && days(day, today) <= RECENT_DAYS; };
  const rank = (id) => (relevance.has(id) ? relevance.get(id) : 1e9);
  for (const tier of alt ? [] : tiers) {
    // A page reached by a link and holding no dated evidence at all says nothing about where things stand.
    const ok = tier.filter((entry) => !chosen.has(entry.id) && changedOf(entry.id) && (!entry.need || relevant(entry.id) || (nothingElse && entry.recent && fresh(entry.id))));
    ok.sort((a, b) => rank(a.id) - rank(b.id) || (b.weight || 0) - (a.weight || 0) || newer(a.id, b.id) || a.id - b.id);
    for (const entry of ok) { if (chosen.size >= MAX_PAGES) break; if (!chosen.has(entry.id)) chosen.set(entry.id, { id: entry.id, why: entry.why, words: entry.words }); }
    if (chosen.size >= MAX_PAGES) break;
  }

  const front = db.prepare('SELECT frontmatter FROM pages WHERE id = ?');
  const shown = [...chosen.values()].map((entry) => {
    const row = byId.get(entry.id);
    const newest = changedOf(entry.id) || null;
    const lines = linesOf(db, entry.id, alt ? (entry.words || []) : restWords, LINES_A_PAGE, LINE_CHARS, alt ? (entry.first || []) : (entry.words || []));
    return { id: entry.id, slug: row.slug, title: row.title, changed: newest, behind: behindOf((front.get(entry.id) || {}).frontmatter, newestLine(db, entry.id)), lines, why: entry.why };
  });
  // Where one can go next from each page: the pages nearest to it that the map does not already show.
  const nearOf = (id) => {
    const out = new Map();
    for (const link of related.of(db, id)) if (byId.has(link.page) && !chosen.has(link.page) && changedOf(link.page)) out.set(link.page, Math.max(out.get(link.page) || 0, link.weight || 0));
    for (const row of links.all(id, id)) if (byId.has(row.page) && !chosen.has(row.page) && changedOf(row.page) && !out.has(row.page)) out.set(row.page, 0.4);
    return [...out].sort((a, b) => b[1] - a[1] || newer(a[0], b[0]) || a[0] - b[0]).slice(0, NEAR_A_PAGE).map(([page]) => byId.get(page).slug.replace(/\/card$/i, ''));
  };
  for (const entry of shown) entry.near = nearOf(entry.id);
  // A page already shown in this session is shown again only when it moved since, or when it now
  // carries a line about this ask that was not shown before.
  const seen = opts.seen || null;
  const seenLines = new Set(opts.seenLines || []);
  // A line is the same line however it was cut: it is known by its day and how it starts.
  for (const entry of shown) {
    entry.keys = entry.lines.map((line) => `${entry.slug}|${line.key}`);
    entry.fresh = entry.lines.some((line) => line.matched && !seenLines.has(`${entry.slug}|${line.key}`));
    entry.lines = entry.lines.map(({ key, ...line }) => line);
  }
  const unseen = seen ? shown.filter((entry) => seen[entry.slug] !== (entry.changed || '') || entry.fresh) : shown;
  if (!unseen.length) return { ...silent('every page was shown already in this session'), seeds: (alt || seeds).map((c) => byId.get(c.id).slug) };
  const out = unseen.map(({ id, fresh, ...entry }) => entry);
  const laid = layout(out, opts.cap || CAP, unknownNames);
  return {
    // `full`: the page and every line of it are in the text. Only such a page counts as shown (the
    // hook's once-a-session rule): one whose lines the cap dropped may be shown again, with them.
    pages: out.map((entry, i) => ({ ...entry, full: laid.kept[i] === entry.lines.length })),
    seeds: (alt || seeds).map((c) => byId.get(c.id).slug), silent: false, why: '', ...(unknownNames.length ? { unknown: unknownNames } : {}),
    text: laid.text,
  };
}

// The map as text, at most `cap` characters: lines are dropped before pages (second lines first,
// from the last page up, then first lines the same way), then pages from the last. A name of the ask
// the brain has never written down is said first, in a line, so the pages are not read as about it.
// { text, kept }: kept[i] is how many of page i's lines are in the text, -1 when the page is not.
function layout(pages, cap = CAP, unknown = []) {
  let withNear = true;
  let withFooter = true;
  const head = (entry) => `- ${entry.slug}${entry.changed ? ` · changed ${entry.changed}` : ''}${entry.behind ? ` · summary ${entry.behind} days behind` : ''}${withNear && entry.near && entry.near.length ? ` · near: ${entry.near.join(', ')}` : ''}`;
  const note = unknown.length ? [`Nothing in the brain under ${unknown.slice(0, 2).map((name) => `"${cut(name, 40)}"`).join(' or ')}.`] : [];
  const count = pages.map((entry) => entry.lines.length);
  const build = (n) => [HEADER, ...note, ...pages.slice(0, n).flatMap((entry, i) => [head(entry), ...entry.lines.slice(0, count[i]).map((line) => `  ${line.date} | ${line.text}`)]), ...(withFooter ? [FOOTER] : [])].join('\n');
  let n = pages.length;
  let text = build(n);
  // What goes first when it does not fit: the neighbours' names, then lines, then the line of advice, then pages.
  if (text.length > cap) { withNear = false; text = build(n); }
  for (let round = LINES_A_PAGE; round >= 1 && text.length > cap; round--) {
    for (let i = pages.length - 1; i >= 0 && text.length > cap; i--) if (count[i] >= round) { count[i] = round - 1; text = build(n); }
  }
  if (text.length > cap) { withFooter = false; text = build(n); }
  while (text.length > cap && n > 1) { n--; text = build(n); }
  if (text.length > cap) return { text: '', kept: pages.map(() => -1) };
  return { text, kept: count.map((lines, i) => (i < n ? lines : -1)) };
}

const render = (pages, cap = CAP, unknown = []) => layout(pages, cap, unknown).text;

module.exports = { mapFor, render, scoredLines, windowOf, FOOTER, tokens, stem, wordsOf, behindOf, linesOf, matchingLines, themesIn, carriedThemes, changedOn, newestLine, HEADER, CAP, MAX_PAGES, STOP };
