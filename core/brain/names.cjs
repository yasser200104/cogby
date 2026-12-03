'use strict';

// Names in text: every concept of the brain (a person, a client or vendor, a project, an area, a
// tool or system, a process, a recurring topic) has one home page, and every line that names it, by
// any of its names, is tied to that home. Meaning comes from structure, not from a model.
// Three places use this:
//   - the index (`namedLinks`): every page that names a concept gets a link of type
//     `named` to them, kept in the index only, so lines written before linking existed are tied too,
//     and no old line is rewritten;
//   - a write (`linkLine`): a new line or fact writes `[[Name]]` where it names one, so the link
//     lives in the file and Obsidian sees it too, and names that look like a person or organization
//     with no page are returned for the session to file;
//   - the nightly pass (`unpaged`): the names the brain keeps writing that have no page yet.
// The 0.4.0 readers of links (a page's links_in, the dream's counts, meetings) leave `named` out.

const page = require('./page.cjs');

const ENTITY_RE = /^areas\/(?:people|organizations)\/(?!card$)[^/]+$/i;
const isEntity = (slug) => ENTITY_RE.test(slug);
const tail = (slug) => slug.split('/').at(-1);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Words that start a sentence or are capitalized for other reasons, never a name on their own.
const NOT_NAMES = new Set(`a an the and or but if then so of to in on at by for with from as is are was were be been it its this that these those
i we you he she they me us him her them my our your his their what when where who why how which while after before since until
yes no not all any some each every one two three new next last first today yesterday tomorrow now also just only still more most
monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december
mon tue wed thu fri sat sun jan feb mar apr jun jul aug sep sept oct nov dec
cogby claude notion slack gmail google salesforce github git node windows mac ok okay please thanks hi hello dear
decision who expect review source session agent human owner record unconfirmed confirmed retracted
done open fixed added removed sent made built found checked read wrote saved asked said told set kept moved
pm am utc api ai uat sow mad usd eur php phi url pdf csv json md`.split(/\s+/));

// First names that are also common words ("Job done", "Will it work"): at the start of a sentence
// they are read as the word, anywhere else as the name.
const COMMON = new Set('job will bill mark grace hope rose june max frank art ray dean chase page rich sky son sunny summer gene joy faith pat rob sue win guy jack nick drew bob mo amber dawn eve iris jade lily ruby'.split(' '));
const atSentenceStart = (all, offset) => offset === 0 || /(?:[.!?:]\s+|\n\s*(?:[-*]\s+)?)$/.test(all.slice(Math.max(0, offset - 4), offset));

// A home: the one page a concept lives on. A person or an organization, a project's card, an area's
// card, a routine, or any page under an area folder that holds things of one kind (areas/tools/
// clockify). Not archived work, raw resources, deliverables or meeting records.
const HOME_RE = /^(?:projects\/[^/]+\/card|areas\/[^/]+\/card|areas\/[^/]+\/(?!card$|output\/)[^/]+)$/i;
const isHome = (slug) => HOME_RE.test(slug);

// Every name of every home, with the page it names. A name is the page's title, its file name read
// as words ("bluefin-tours" is "Bluefin Tours", "demo-library" is "Demo Library"), its `name:` and its
// other names (`aliases:`). A person's first name stands for them too when no other person shares it.
//
// How a name may be written in prose decides how it is matched (`ci`):
//   - a name of two words or more, or any other name (`aliases:`) of three letters or more, is matched
//     in any case: "the demo package", "Demo Package";
//   - a one-word name taken from a title or a file name must start with a capital ("Clockify",
//     "Priya"), so the page "delivery" is not every "delivery" in the brain. A one-word name of a
//     project or area card is not a name at all: "operations" and "training" are words first.
function knownNames(db) {
  const rows = db.prepare("SELECT id, slug, title, type, frontmatter FROM pages WHERE source_id = 'brain' AND (slug LIKE 'areas/%' OR slug LIKE 'projects/%')").all()
    .filter((row) => isHome(row.slug) && row.type !== 'meeting');
  const aliasOf = (() => {
    try { return db.prepare('SELECT alias FROM aliases WHERE page_id = ?'); } catch { return null; }
  })();
  const out = new Map(); // key -> { id, slug, name, kind, ci }
  const firsts = new Map();
  const add = (raw, row, kind) => {
    const name = String(raw || '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    const key = page.nameKey(name);
    if (!key || key.length < 2 || NOT_NAMES.has(key) || /^\d+$/.test(key)) return;
    const words = key.split(' ');
    const card = /\/card$/i.test(row.slug);
    if (words.length === 1 && card && kind !== 'alias') return;
    const ci = (words.length > 1 && key.length >= 6) || (kind === 'alias' && key.length >= 3);
    const had = out.get(key);
    if (had && had.id !== row.id) { had.shared = true; return; }
    if (!had) out.set(key, { id: row.id, slug: row.slug, name, kind, ci });
  };
  for (const row of rows) {
    let fm = {};
    try { fm = JSON.parse(row.frontmatter || '{}') || {}; } catch { fm = {}; }
    const file = /\/card$/i.test(row.slug) ? row.slug.split('/').at(-2) : tail(row.slug);
    add(file, row, 'page');
    add(row.title, row, 'page');
    if (typeof fm.name === 'string') add(fm.name, row, 'page');
    if (aliasOf) { try { for (const a of aliasOf.all(row.id)) add(a.alias, row, 'alias'); } catch { /* no alias rows */ } }
    if (/^areas\/people\//i.test(row.slug)) {
      const words = page.nameKey(tail(row.slug)).split(' ');
      if (words.length > 1) {
        const first = words[0];
        firsts.set(first, firsts.has(first) && firsts.get(first).id !== row.id ? { shared: true } : { id: row.id, slug: row.slug, name: first });
      }
    }
  }
  for (const [key, hit] of firsts) if (!hit.shared && !out.has(key) && !NOT_NAMES.has(key)) out.set(key, { ...hit, kind: 'first' });
  for (const [key, hit] of out) if (hit.shared) out.delete(key);
  return out;
}

// One regular expression for all the names, longest first, so "Bluefin Tours" wins over "Bluefin".
// A match must start with a capital letter: in prose a name is written as one, so "job" (the word)
// never names Job. A possessive ('s) is part of the match.
function matcher(names) {
  const keys = [...names.keys()].sort((a, b) => b.length - a.length);
  if (!keys.length) return null;
  const alt = keys.map((key) => key.split(' ').map(escape).join('[\\s-]+')).join('|');
  return new RegExp(`(?<![\\p{L}\\p{N}\\[/-])(${alt})(?:['’]s)?(?![\\p{L}\\p{N}\\]-])`, 'giu');
}

// The pages a text names: { id -> name as written }. Text inside a wiki link, code or a URL is not
// read as a name. A capital is required on the first letter of the match.
// Read word by word, not with one large expression: a brain has thousands of pages, and this runs
// over all of them on every sync. A name is up to MAX_WORDS words, its first one capitalized.
const MAX_WORDS = 4;
function namedIn(text, names, re) {
  const found = new Map();
  if (!re || !text) return found;
  const clean = String(text).replace(/\[\[[^\]]*\]\]/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const words = [...clean.matchAll(/[\p{L}\p{N}]+/gu)];
  for (let i = 0; i < words.length; i++) {
    const first = words[i];
    const capital = /^\p{Lu}/u.test(first[0]);
    for (let n = Math.min(MAX_WORDS, words.length - i); n >= 1; n--) {
      // Only words joined by spaces or hyphens make one name.
      let ok = true;
      for (let k = i + 1; k < i + n && ok; k++) ok = /^[\s-]+$/.test(clean.slice(words[k - 1].index + words[k - 1][0].length, words[k].index));
      if (!ok) continue;
      const key = words.slice(i, i + n).map((w) => w[0].toLowerCase()).join(' ');
      const hit = names.get(key);
      if (!hit || (!capital && !hit.ci)) continue;
      if (n === 1 && COMMON.has(key) && atSentenceStart(clean, first.index)) break;
      if (!found.has(hit.id)) found.set(hit.id, { ...hit, written: words.slice(i, i + n).map((w) => w[0]).join(' ') });
      i += n - 1;
      break;
    }
  }
  return found;
}

// The index: every brain page that names a person or an organization is linked to it (type `named`).
// Rebuilt whole, after the written links are resolved; cheap next to reading the files.
// `resources/` is raw reference material, found by search, and is left out; a page is read up to
// PAGE_CHARS, where what it is about is said. With `page` (a page id), only that page's links are
// made again: what a write needs, unless the page written is a person or organization, whose name
// may be new to every other page.
const PAGE_CHARS = 60000;
function namedLinks(db, options = {}) {
  const one = options.page != null;
  if (one) db.prepare("DELETE FROM links WHERE type = 'named' AND from_page = ?").run(options.page);
  else db.prepare("DELETE FROM links WHERE type = 'named'").run();
  const names = knownNames(db);
  const re = matcher(names);
  if (!re) return 0;
  const lines = db.prepare('SELECT summary FROM timeline_entries WHERE page_id = ? AND retracted = 0');
  const written = db.prepare('SELECT to_page FROM links WHERE from_page = ? AND to_page IS NOT NULL');
  const add = db.prepare("INSERT INTO links (from_page, to_page, target, type, found_in) VALUES (?, ?, ?, 'named', 'text')");
  let count = 0;
  const pages = one
    ? db.prepare("SELECT id, truth FROM pages WHERE id = ? AND source_id = 'brain' AND type != 'meeting' AND slug NOT LIKE 'resources/%'").all(options.page)
    : db.prepare("SELECT id, substr(truth, 1, ?) AS truth FROM pages WHERE source_id = 'brain' AND type != 'meeting' AND slug NOT LIKE 'resources/%'").all(PAGE_CHARS);
  for (const row of pages) {
    const text = [String(row.truth || '').slice(0, PAGE_CHARS), ...lines.all(row.id).map((l) => l.summary)].join('\n');
    const found = namedIn(text, names, re);
    if (!found.size) continue;
    const already = new Set(written.all(row.id).map((l) => l.to_page));
    for (const [id, hit] of found) {
      if (id === row.id || already.has(id)) continue;
      add.run(row.id, id, hit.slug, ); count++;
    }
  }
  return count;
}

// The page a line is written on never links to itself ("Rafael ..." on Rafael's page).
const sameSlug = (slug, ref) => {
  const a = String(slug).toLowerCase().replace(/\/card$/, '');
  const b = String(ref).toLowerCase().replace(/\\/g, '/').replace(/\.md$/, '').replace(/\/card$/, '').replace(/^\/+|\/+$/g, '');
  return a === b || a.endsWith(`/${b}`);
};

// A line about to be written: the first time it names a person or an organization whose page a
// plain wiki link finds, the name becomes `[[Name]]`. Names that look like a person or an
// organization and have no page come back in `unpaged`, for the session to file.
function linkLine(db, text, options = {}) {
  const names = knownNames(db);
  const re = matcher(names);
  const { lookup } = require('./brain.cjs');
  const linked = [];
  let out = String(text || '');
  if (re) {
    const done = new Set();
    // Only outside existing links, code and URLs.
    const parts = out.split(/(\[\[[^\]]*\]\]|`[^`]*`|https?:\/\/\S+)/);
    for (let i = 0; i < parts.length; i += 2) {
      re.lastIndex = 0;
      parts[i] = parts[i].replace(re, (whole, name, offset, all) => {
        const hit = names.get(page.nameKey(name));
        if (!hit || (!/^\p{Lu}/u.test(name) && !hit.ci)) return whole;
        if (COMMON.has(page.nameKey(name)) && atSentenceStart(all, offset)) return whole;
        if (done.has(hit.id) || (options.self && sameSlug(hit.slug, options.self))) return whole;
        const found = lookup(db, name);
        if (!found || found.id !== hit.id) return whole;
        done.add(hit.id);
        linked.push(hit.slug);
        return whole.replace(name, `[[${name}]]`);
      });
    }
    out = parts.join('');
  }
  return { text: out, linked, unpaged: options.unpaged === false ? [] : unpagedIn(out, names, { starts: true, owner: options.owner }) };
}

// Words in a text that read as a name (capitalized, not at a sentence's start, not a common word)
// and are no page's name. A hint for the session, never written anywhere.
function unpagedIn(text, names, options = {}) {
  const clean = String(text || '').replace(/\[\[[^\]]*\]\]/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/\([^)]*\b(?:session|commit)\b[^)]*\)/gi, ' ');
  const out = [];
  const seen = new Set();
  // A line being written (`starts`) is read whole, a sentence's first word included: the session that
  // reads the hint judges it. The nightly count leaves first words out, or every sentence would count.
  const re = options.starts
    ? /(?<![\p{L}\p{N}])(\p{Lu}[\p{Ll}’']+(?:\s+\p{Lu}[\p{Ll}]+)?)/gu
    : /(?<=[\p{L}\p{N},;:)]\s+)(\p{Lu}[\p{Ll}’']+(?:\s+\p{Lu}[\p{Ll}]+)?)/gu;
  const owner = new Set((options.owner || []).map((name) => page.nameKey(name)));
  for (const m of clean.matchAll(re)) {
    const name = m[1].replace(/['’]s$/, '');
    const key = page.nameKey(name);
    // A folder or a file ("Code/cogby-plugin") is not a name.
    if (/^[\\/]/.test(clean.slice(m.index + m[1].length))) continue;
    // A sentence's first word is read only when it is a name of two words ("Orla Brandt walked…"):
    // one capital word there is most often a verb ("Installed", "Roll back"), never worth a page.
    if (options.starts && !/\s/.test(m[1]) && /(?:^|[.!?:;—–\n]\s*)$/.test(clean.slice(0, m.index))) continue;
    if (owner.has(key) || key.split(' ').some((w) => owner.has(w))) continue;
    if (!key || seen.has(key) || NOT_NAMES.has(key) || key.split(' ').some((w) => NOT_NAMES.has(w))) continue;
    if (names && (names.has(key) || partOfKnown(key, names))) continue;
    seen.add(key);
    out.push(name);
  }
  return out.slice(0, 8);
}

// "Marta Lind" when Marta has a page, "Harbor" when Harbor Lane has one: a name the brain
// already holds under a longer or shorter form is not a new one.
const firstWordsOf = new WeakMap();
function partOfKnown(key, names) {
  let set = firstWordsOf.get(names);
  if (!set) { set = new Set([...names.keys()].map((k) => k.split(' ')[0])); firstWordsOf.set(names, set); }
  return set.has(key.split(' ')[0]);
}

// The nightly pass: names written again and again across the brain's lines with no page of their own.
// A name counts once a line; one seen in at least `min` lines is listed, most seen first.
function unpaged(db, options = {}) {
  const min = options.min || 3;
  const names = knownNames(db);
  const counts = new Map();
  const where = new Map();
  const rows = db.prepare(`SELECT p.slug, t.summary, t.date FROM timeline_entries t JOIN pages p ON p.id = t.page_id
    WHERE p.source_id = 'brain' AND t.retracted = 0 AND t.record = 0 ${options.since ? 'AND t.date >= ?' : ''}`).all(...(options.since ? [options.since] : []));
  const owner = new Set((options.owner || []).map((name) => page.nameKey(name)));
  const count = (text, at) => {
    for (const name of new Set(unpagedIn(text, names))) {
      const key = page.nameKey(name);
      if (owner.has(key) || owner.has(key.split(' ')[0])) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
      if (!where.has(key)) where.set(key, { name, pages: new Set() });
      where.get(key).pages.add(at);
    }
  };
  for (const row of rows) count(row.summary, row.slug);
  // Not the current truth of the pages: it is full of product and tool names, and reads as noise here.
  // What the owner asked in the days read (dream.cjs asked): their own words.
  for (const day of options.asks || []) for (const ask of day.asks || []) count(typeof ask === "string" ? ask : ask.ask || "", `day log ${day.date}`);
  return [...counts].filter(([, n]) => n >= min)
    .sort((a, b) => b[1] - a[1])
    .slice(0, options.limit || 20)
    .map(([key, lines]) => ({ name: where.get(key).name, lines, pages: [...where.get(key).pages].slice(0, 5) }));
}

module.exports = { knownNames, matcher, namedIn, namedLinks, linkLine, unpagedIn, unpaged, isEntity, NOT_NAMES };
