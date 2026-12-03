'use strict';

// Work in motion: what the session start says about the work, instead of the brain's eight newest
// lines (which one busy project fills, so quieter work that moved yesterday is not there at all).
// One line per piece of active work that moved in the last 14 days: a project or an area, by its
// card. Pages that share a theme fold into one line that names the theme and its pages. Each line
// says what the work is for (the first sentence under its title, cut), what is in flight on it (the
// first item under "## Now" on its card, when the card keeps one), the day it last moved, when its
// summary lags behind its lines, and the pages to read. Newest first, at most eight lines, then how
// many more; under 2,000 characters. It is the index a session walks from: the line under the
// heading says how (around a page, then into it, search last). Pointers only: the agent reads the page before it answers
// about that work. No model; one read of the index.
//
// The day it moved is written inside the line ("moved 2026-11-29"), never at its head: it is when the
// page last changed, not a line of the page, and must not read as one.
//
// COGBY_NO_WORKING_MEMORY=1 gives back the old block (context.cjs); COGBY_NO_TAGS=1 folds nothing.

const { cardSummary, CONTAINER_AREAS } = require('../lib/card-summary.cjs');
const { off } = require('../lib/switches.cjs');

const DAYS = 14;
const MAX_LINES = 8;
const MAX_PAGES_A_LINE = 4;
const CAP = 2000;
// How long the aim may be, longest first: shorter aims before fewer lines, and no aim only last.
const AIMS = [60, 40, 24];
// What is in flight is cut to this, and left out before an aim is shortened below its middle length.
const NOW_CHARS = 70;
const DAY_MS = 86400000;
const HEADING = '## Work in motion';
const ABOUT = `What moved in the last ${DAYS} days, newest first. Pointers only: read the page before answering about it. The brain is a map you walk by your own judgment: \`cogby map\` is the top of it, \`cogby around <page, folder, theme or name>\` shows what is next to any point of it (people, clients, meetings, filed documents, the archive, a tool with no page), \`cogby get <page>\` opens a page. Search is an extra tool for when a walk does not get you there.`;

const CARD_RE = /^(projects|areas)\/([^/]+)\/card$/i;
// A card by its folder (`projects/payroll`): what `cogby get` and search take, five letters shorter.
const ref = (slug) => slug.replace(/\/card$/i, '');
const dayBefore = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) - n * DAY_MS).toISOString().slice(0, 10);
const flat = (text, max) => {
  const one = String(text || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

// The pieces of work that moved, folded by theme: [{ name, theme, aim, moved, pages: [{ slug, behind }] }].
function pieces(db, brain, today, options = {}) {
  const env = options.env || process.env;
  const since = dayBefore(today, DAYS);
  const { behindOf, newestLine } = require('./map-for.cjs');
  const rows = db.prepare(
    `SELECT p.id, p.slug, p.truth, p.frontmatter, MAX(t.date) AS moved FROM pages p JOIN timeline_entries t ON t.page_id = p.id
      WHERE p.source_id = 'brain' AND p.type NOT IN ('routine', 'meeting') AND t.retracted = 0 AND t.record = 0 AND t.date >= ? AND t.date <= ?
      GROUP BY p.id`,
  ).all(since, today).filter((row) => { const m = CARD_RE.exec(row.slug); return m && !(m[1].toLowerCase() === 'areas' && CONTAINER_AREAS.has(m[2].toLowerCase())); });
  const work = rows.map((row) => {
    let fm = {};
    try { fm = JSON.parse(row.frontmatter) || {}; } catch { fm = {}; }
    let now = '';
    try { now = require('./around.cjs').section(row.truth, 'Now').filter((item) => !/^\(.*\)$/.test(item.trim()))[0] || ''; } catch { now = ''; }
    return { id: row.id, slug: row.slug, moved: row.moved, aim: cardSummary(row.truth) || '', now, behind: behindOf(fm, newestLine(db, row.id)) };
  });
  // Themes, by any spelling, on the page or its lines. A page's name used as a tag is not a theme.
  const carried = new Map();
  let meaning = new Map();
  if (!off('COGBY_NO_TAGS', env)) {
    const { carriedThemes } = require('./map-for.cjs');
    const all = carriedThemes(db, brain);
    let names = new Set();
    try { names = new Set(require('./tags.cjs').pageNames(db).keys()); } catch { names = new Set(); }
    for (const piece of work) carried.set(piece.id, [...(all.get(piece.id) || [])].filter((tag) => !names.has(tag)));
    try { meaning = new Map(require('../lib/theme-list.cjs').readThemeList(brain).themes.map((theme) => [theme.name, theme.meaning])); } catch { meaning = new Map(); }
  }
  // Greedy: the theme that gathers the most of the pages still unplaced goes first (on a tie, the one
  // whose pages moved last, then the name); a theme gathering fewer than two is not a fold.
  const out = [];
  const placed = new Set();
  for (;;) {
    const groups = new Map();
    for (const piece of work) {
      if (placed.has(piece.id)) continue;
      for (const theme of carried.get(piece.id) || []) { if (!groups.has(theme)) groups.set(theme, []); groups.get(theme).push(piece); }
    }
    const best = [...groups].filter(([, members]) => members.length >= 2)
      .sort((a, b) => b[1].length - a[1].length || (maxMoved(b[1]) < maxMoved(a[1]) ? -1 : maxMoved(b[1]) > maxMoved(a[1]) ? 1 : 0) || (a[0] < b[0] ? -1 : 1))[0];
    if (!best) break;
    const [theme, members] = best;
    members.sort((a, b) => (b.moved < a.moved ? -1 : b.moved > a.moved ? 1 : a.slug < b.slug ? -1 : 1));
    for (const piece of members) placed.add(piece.id);
    out.push({ name: theme, theme: true, aim: meaning.get(theme) || '', moved: maxMoved(members), pages: members.map(({ slug, behind }) => ({ slug, behind })) });
  }
  for (const piece of work) if (!placed.has(piece.id)) out.push({ name: piece.slug, theme: false, aim: piece.aim, now: piece.now, moved: piece.moved, pages: [{ slug: piece.slug, behind: piece.behind }] });
  return out.sort((a, b) => (b.moved < a.moved ? -1 : b.moved > a.moved ? 1 : a.name < b.name ? -1 : 1));
}

const maxMoved = (list) => list.reduce((most, piece) => (piece.moved > most ? piece.moved : most), '');
const behindMark = (days) => (days ? `summary ${days} days behind` : '');

// A theme's line names its pages, which say more than its meaning: the meaning is shown only at full
// length, and the room goes to the aims of single pages.
function lineOf(piece, aimMax) {
  const aim = aimMax && (!piece.theme || aimMax >= AIMS[0]) ? flat(piece.aim, aimMax) : '';
  if (!piece.theme) {
    const [only] = piece.pages;
    const now = piece.now && aimMax >= AIMS[1] ? flat(piece.now, NOW_CHARS) : '';
    return `- ${ref(only.slug)}${aim ? `: ${aim}` : ''}${now ? ` · now: ${now}` : ''} · moved ${piece.moved}${only.behind ? ` · ${behindMark(only.behind)}` : ''}`;
  }
  const shown = piece.pages.slice(0, MAX_PAGES_A_LINE).map((entry) => `${ref(entry.slug)}${entry.behind ? ` (${behindMark(entry.behind)})` : ''}`);
  const more = piece.pages.length - shown.length;
  return `- ${piece.name}${aim ? `: ${aim}` : ''} · moved ${piece.moved} · ${shown.join(', ')}${more ? `, +${more} more` : ''}`;
}

// The block's lines (heading included), or [] when nothing moved. As many lines as fit under CAP,
// up to eight, each aim as long as fits (60, 40, then 24 characters); without aims only when even one
// line with an aim does not fit.
function block(db, brain, today, options = {}) {
  const all = pieces(db, brain, today, options);
  if (!all.length) return { lines: [], motion: [] };
  const since = dayBefore(today, DAYS);
  const build = (count, aimMax) => {
    const shown = all.slice(0, count).map((piece) => lineOf(piece, aimMax));
    const rest = all.length - count;
    return [HEADING, ABOUT, ...shown, ...(rest > 0 ? [`- +${rest} more that moved since ${since}: \`cogby search "<words>" --since ${since}\`; every project and area: \`cogby map\``] : [])];
  };
  const fits = (lines) => lines.join('\n').length <= CAP;
  let lines = null;
  for (let count = Math.min(MAX_LINES, all.length); count >= 1 && !lines; count--) {
    for (const aimMax of AIMS) { const tried = build(count, aimMax); if (fits(tried)) { lines = tried; break; } }
  }
  for (let count = Math.min(MAX_LINES, all.length); count >= 1 && !lines; count--) { const tried = build(count, 0); if (fits(tried)) lines = tried; }
  if (!lines) lines = build(1, 0);
  return { lines, motion: all.map(({ name, theme, aim, now, moved, pages }) => ({ name, theme, aim, ...(now ? { now } : {}), moved, pages })) };
}

module.exports = { block, pieces, HEADING, ABOUT, CAP, DAYS, MAX_LINES };
