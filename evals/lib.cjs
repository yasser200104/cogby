'use strict';

// Shared by the eval scripts (snapshot, found, answered): the named configurations, the environment
// an eval runs in, the case file's shape, and how a page counts as "named" in a text.
//
// Every eval runs on a frozen copy of a brain (snapshot.cjs), never on a live one, with a fixed day
// (COGBY_NOW) and a Cogby config folder of its own, so neither the person's real brain nor their
// config is read or written. Paths are always arguments: nothing here knows whose brain it is.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HOOK = path.join(ROOT, '.claude', 'hooks', 'plugin-hook.cjs');
const CLI = path.join(ROOT, 'core', 'brain', 'cli.cjs');
const BIN = path.join(ROOT, 'bin');
const NOW = '2026-11-30';

// One switch per part of the memory-map work (build plan, hard rule 8). With all four set, Cogby is
// 0.4.0; each other configuration turns one part off.
const SWITCHES = ['COGBY_NO_TAGS', 'COGBY_NO_MAP', 'COGBY_NO_RICH_SEARCH', 'COGBY_NO_WORKING_MEMORY'];
const CONFIGS = {
  baseline: Object.fromEntries(SWITCHES.map((name) => [name, '1'])),
  'all-on': {},
  'no-tags': { COGBY_NO_TAGS: '1' },
  'no-map': { COGBY_NO_MAP: '1' },
  'no-rich-search': { COGBY_NO_RICH_SEARCH: '1' },
  'no-working-memory': { COGBY_NO_WORKING_MEMORY: '1' },
};

// What a person's shell may carry that would steer Cogby elsewhere or change what it says.
const DROP = ['CLAUDE_PROJECT_DIR', 'COGBY_BRAIN', 'BRAIN_DIR', 'COGBY_CONTEXT', 'COGBY_CONFIG_DIR', 'COGBY_NOW',
  'BRAIN_WRAPUP_MODE', 'BRAIN_NO_WRAPUP', 'BRAIN_WRAPUP_DRYRUN', 'BRAIN_WRAPUP', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT',
  'COGBY_ACTOR', 'COGBY_AGENT', 'COGBY_AUTHOR', 'BRAIN_HEADLESS', 'BRAIN_NO_CAPTURE', 'BRAIN_NO_GOAL', 'BRAIN_NO_INDUCT',
  'BRAIN_NO_POINTERS', 'BRAIN_CLAUDE_BIN', 'COGBY_SYNC_LOCK', ...SWITCHES];

const isCogbyBin = (dir) => { try { return fs.existsSync(path.join(dir, 'cogby')) || fs.existsSync(path.join(dir, 'cogby.cmd')); } catch { return false; } };

// The environment of one eval call. The PATH loses every other Cogby's bin/ and starts with this
// one's, as Claude Code puts an enabled plugin's bin/ there: `cogby` is this branch and nothing else.
function evalEnv({ base = process.env, configDir, config = 'baseline', now = NOW, extra = {} } = {}) {
  if (!configDir) throw new Error('evalEnv needs a configDir of its own');
  if (!CONFIGS[config]) throw new Error(`no configuration "${config}" (known: ${Object.keys(CONFIGS).join(', ')})`);
  const env = { ...base };
  for (const key of Object.keys(env)) if (DROP.includes(key.toUpperCase())) delete env[key];
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') || 'PATH';
  const kept = String(env[pathKey] || '').split(path.delimiter).filter((dir) => dir && !isCogbyBin(dir));
  env[pathKey] = [BIN, ...kept].join(path.delimiter);
  Object.assign(env, {
    COGBY_CONFIG_DIR: path.resolve(configDir), COGBY_NOW: now,
    // A frozen copy stays frozen: no sync starts behind a read, and nothing is captured or wrapped up.
    COGBY_NO_BACKGROUND_SYNC: '1', BRAIN_HEADLESS: '1',
  }, CONFIGS[config], extra);
  return env;
}

// ---- arguments ------------------------------------------------------------------------------------

// `--name value` and `--flag` pairs; repeated names collect into a list when `lists` names them.
function parseArgs(argv, { flags = [], lists = [] } = {}) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const name = arg.slice(2);
    if (flags.includes(name)) { out[name] = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`${arg} needs a value`);
    if (lists.includes(name)) (out[name] = out[name] || []).push(value);
    else out[name] = value;
  }
  return out;
}

// ---- cases ----------------------------------------------------------------------------------------

// A case: { id, kind, ask, must_pages: [slug], must_line_dates: {slug: date}, must_facts: [text],
// evidence: [{ page, date, quote }] }. The file is a list of cases, or { cases: [...] }.
// `must_line_dates` may also be a list of { page, date } or of dates in the order of must_pages; a
// page given several dates is found when any one of them is shown. The evidence quotes say WHICH
// line of that day is meant (requiredLines).
function readCases(file) {
  return normalCases(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')), file);
}

function normalCases(data, label = 'cases') {
  const list = Array.isArray(data) ? data : data && Array.isArray(data.cases) ? data.cases : null;
  if (!list) throw new Error(`${label}: expected a list of cases or { cases: [...] }`);
  return list.map((raw, index) => {
    if (!raw || typeof raw.ask !== 'string' || !raw.ask.trim()) throw new Error(`${label}: case ${index + 1} has no ask`);
    const pages = (Array.isArray(raw.must_pages) ? raw.must_pages : []).map(String);
    const evidence = (Array.isArray(raw.evidence) ? raw.evidence : [])
      .filter((entry) => entry && typeof entry === 'object' && entry.page && typeof entry.quote === 'string' && entry.quote.trim())
      .map((entry) => ({ page: String(entry.page), date: String(entry.date || ''), quote: entry.quote }));
    return {
      id: String(raw.id || `case-${index + 1}`), kind: String(raw.kind || ''), ask: raw.ask.trim(),
      must_pages: pages, must_line_dates: lineDates(raw.must_line_dates, pages), must_facts: (raw.must_facts || []).map(String), evidence,
    };
  });
}

function lineDates(raw, pages) {
  const out = {};
  const put = (page, date) => {
    const dates = (Array.isArray(date) ? date : [date]).map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    if (page && dates.length) out[pageKey(page)] = [...new Set([...(out[pageKey(page)] || []), ...dates])];
  };
  if (Array.isArray(raw)) {
    raw.forEach((entry, i) => {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) put(entry.page || entry.slug, entry.date || entry.dates);
      else put(pages[i], entry);
    });
  } else if (raw && typeof raw === 'object') {
    for (const [page, date] of Object.entries(raw)) put(page, date);
  }
  return out;
}

// ---- naming a page --------------------------------------------------------------------------------

// One spelling per page: a slug, a folder, a file path, `projects/x/`, `projects/x/card.md` and
// `projects\x\card` all come to `projects/x`.
const pageKey = (text) => String(text).replace(/\\/g, '/').trim().replace(/\.md$/i, '').replace(/\/+$/, '').replace(/\/card$/i, '').toLowerCase();

// The brain's pages, as key -> slug, read from the snapshot's index with this branch's code.
function knownPages(brain) {
  const { withIndex } = require(path.join(ROOT, 'core', 'brain', 'brain.cjs'));
  return withIndex(brain, (db) => new Map(db.prepare("SELECT slug FROM pages WHERE source_id = 'brain'").all().map((row) => [pageKey(row.slug), row.slug])), { create: false, kick: false });
}

const PATHISH = /[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)+\/?/gu;

// The pages a text names, by slug or path. A path under the brain's folder is read from the brain.
// Only names count: a page called by its title alone is not "named" (the agent cannot open it).
function namedIn(text, known, brain) {
  let flat = String(text || '').replace(/\\/g, '/');
  if (brain) {
    const prefix = `${path.resolve(brain).replace(/\\/g, '/')}/`;
    flat = flat.split(new RegExp(prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')).join(' ');
  }
  const found = new Set();
  for (const token of flat.match(PATHISH) || []) {
    const parts = pageKey(token).split('/');
    // The longest tail that is a page: `x/projects/acme/card.md` is projects/acme.
    for (let i = 0; i <= parts.length - 2; i++) {
      const tail = parts.slice(i).join('/');
      if (known.has(tail)) { found.add(known.get(tail)); break; }
    }
  }
  return found;
}

// The dates on a line that are the date OF a line of a page, not a date mentioned in its text: one
// that opens the line ("- 2026-11-29 | …", "  2026-11-29: …") or one that a timeline line puts before
// its bar ("**2026-11-29** | source — …", as a search snippet shows a page's own text). "session
// c919685c 2026-11-29" inside a line of 30 Nov is a mention, and does not count.
const LEADING = /^\s*(?:[-*+]\s+)?\**(\d{4}-\d{2}-\d{2})\**(?=[\s|:,;)\]—–-]|$)/;
const BARRED = /\**(\d{4}-\d{2}-\d{2})\**\s*\|/g;
function datesOf(line) {
  const dates = new Set();
  const lead = LEADING.exec(line);
  if (lead) dates.add(lead[1]);
  for (const match of line.matchAll(BARRED)) dates.add(match[1]);
  return dates;
}

// Which dated lines a text shows, page by page: slug -> [{ date, words }], `words` being that text
// line in plain words (wordsIn). A date counts for the pages named on its own line or on the nearest
// line above that names one, up to a blank line or a heading, so both "- 2026-11-29 | projects/x/card
// | …" and a page followed by its indented lines are read.
function linesShown(text, known, brain) {
  const shown = new Map();
  let current = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim() || /^\s*#{1,6}\s/.test(line)) { current = new Set(); continue; }
    const named = namedIn(line, known, brain);
    if (named.size) current = named;
    const dates = datesOf(line);
    if (!dates.size) continue;
    const words = ` ${wordsIn(line).join(' ')} `;
    for (const date of dates) {
      for (const slug of current) {
        if (!shown.has(slug)) shown.set(slug, []);
        shown.get(slug).push({ date, words });
      }
    }
  }
  return shown;
}

// ---- which line is required -----------------------------------------------------------------------

// A text in plain words: lower case, letters and digits only, accents kept. Both sides of a match go
// through it, so a cut "…", bold marks or a changed apostrophe do not decide anything.
const wordsIn = (text) => String(text || '').normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// A required line is shown when a text line carries its date AND this many of its words in a row
// (all of them when the line is shorter): a day alone is not the line, since a page often holds several
// lines of one day, and the one that matters is the one the case's evidence quotes. Six words in a row
// is about the first 40 characters, well inside what the map (90) and search (160) show of a line.
const FRAGMENT_WORDS = 6;

function holdsFragment(shownWords, lineWords) {
  const k = Math.min(FRAGMENT_WORDS, lineWords.length);
  if (!k) return false;
  for (let i = 0; i + k <= lineWords.length; i++) if (shownWords.includes(` ${lineWords.slice(i, i + k).join(' ')} `)) return true;
  return false;
}

// The lines each required date stands for, read from the brain's index: page key -> [{ date, words }].
//   1. the lines of that page and day that hold one of the case's evidence quotes for that page and day;
//   2. when no line holds one (a quote that spans a format mark, say), the quotes themselves;
//   3. when the case gives no evidence for that page and day, every line of that page and day.
// `how` says which, per page key, and `warnings` what could not be resolved, so a loose case is seen.
function requiredLines(db, testCase, known) {
  const lines = {};
  const how = {};
  const warnings = [];
  const pageId = db.prepare("SELECT id FROM pages WHERE source_id = 'brain' AND slug = ?");
  const ofDay = db.prepare('SELECT date, summary FROM timeline_entries WHERE page_id = ? AND date = ? AND retracted = 0 ORDER BY rowid');
  for (const [key, dates] of Object.entries(testCase.must_line_dates || {})) {
    const slug = known && known.get(key);
    const row = slug ? pageId.get(slug) : null;
    const rows = row ? dates.flatMap((date) => ofDay.all(row.id, date)) : [];
    const quotes = (testCase.evidence || []).filter((e) => pageKey(e.page) === key && dates.includes(e.date));
    const flat = (text) => ` ${wordsIn(text).join(' ')} `;
    let picked = rows.filter((r) => quotes.some((q) => wordsIn(q.quote).length && flat(r.summary).includes(flat(q.quote))));
    how[key] = 'evidence';
    if (!picked.length && quotes.length) { picked = quotes.map((q) => ({ date: q.date, summary: q.quote })); how[key] = 'quote'; warnings.push(`${testCase.id}: no line of ${key} on ${dates.join('/')} holds an evidence quote; the quotes stand for it`); }
    if (!picked.length) { picked = rows; how[key] = 'date'; warnings.push(`${testCase.id}: no evidence quote for ${key} on ${dates.join('/')}; any line of that day counts`); }
    if (!picked.length) warnings.push(`${testCase.id}: ${key} has no line on ${dates.join('/')}; it cannot be found`);
    lines[key] = picked.map((r) => ({ date: r.date, words: wordsIn(r.summary) }));
  }
  return { lines, how, warnings };
}

// One text scored against one case: which must-pages it names, which required lines it shows, and
// what else it names (noise). `testCase.must_lines` (requiredLines) says which lines; a case without
// it is read with its evidence quotes as the lines, and a required date with neither cannot be found.
function score(text, testCase, known, brain) {
  const named = namedIn(text, known, brain);
  const lines = linesShown(text, known, brain);
  const wanted = new Map(testCase.must_pages.map((slug) => [pageKey(slug), slug]));
  const namedKeys = new Set([...named].map(pageKey));
  const pages = testCase.must_pages.filter((slug) => namedKeys.has(pageKey(slug)));
  const lineWanted = Object.entries(testCase.must_line_dates);
  const shownByKey = new Map([...lines].map(([slug, list]) => [pageKey(slug), list]));
  const required = (key, dates) => (testCase.must_lines && testCase.must_lines[key])
    || (testCase.evidence || []).filter((e) => pageKey(e.page) === key && dates.includes(e.date)).map((e) => ({ date: e.date, words: wordsIn(e.quote) }));
  const linesFound = lineWanted.filter(([key, dates]) => {
    const shownHere = shownByKey.get(key) || [];
    return required(key, dates).some((line) => shownHere.some((s) => s.date === line.date && holdsFragment(s.words, line.words)));
  }).map(([key]) => wanted.get(key) || key);
  const noise = [...named].filter((slug) => !wanted.has(pageKey(slug))).sort();
  return {
    pages_found: pages.length, pages_total: testCase.must_pages.length, pages,
    lines_found: linesFound.length, lines_total: lineWanted.length, lines: linesFound,
    noise: noise.length, noise_pages: noise,
  };
}

const tokens = (text) => Math.ceil(String(text || '').length / 4);

// The required lines of every case, from the brain's index: the cases with `must_lines` and `line_how`
// set, and what could not be resolved.
function withRequiredLines(brain, cases, known) {
  const { withIndex } = require(path.join(ROOT, 'core', 'brain', 'brain.cjs'));
  return withIndex(brain, (db) => {
    const warnings = [];
    const out = cases.map((testCase) => {
      const resolved = requiredLines(db, testCase, known);
      warnings.push(...resolved.warnings);
      return { ...testCase, must_lines: resolved.lines, line_how: resolved.how };
    });
    return { cases: out, warnings };
  }, { create: false, kick: false });
}

module.exports = { ROOT, HOOK, CLI, BIN, NOW, SWITCHES, CONFIGS, FRAGMENT_WORDS, evalEnv, parseArgs, readCases, normalCases, pageKey, knownPages, namedIn, linesShown, wordsIn, requiredLines, withRequiredLines, score, tokens };
