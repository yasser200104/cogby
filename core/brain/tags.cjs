'use strict';

// Tags: the themes a brain's pages, lines and facts are tagged with, and the list they come from.
//
// The list is one file in the brain, .cogby/tags.md, one theme a line: its name, one line on what it
// means, and the other spellings that mean the same.
//
//   - **hiring** — finding and taking on new people · also: recruiting, recruitment
//
// A person, an organization, a project or an area is a tag already, by the name of its page
// (`dana-reyes` for areas/people/dana-reyes, `payroll` for projects/payroll/card): only themes are
// listed. Where a tag sits on a page, a line and a fact is page.cjs's; the index keeps each one as it
// is written (db.cjs `tags`), and this file reads them through the list when asked. So a merge or a
// rename changes the list alone, never a page: the old name stays as an other spelling.
//
//   cogby tags                        the themes and how often each is used, the page names used
//                                     as tags, and the tags in use that are on no list
//   cogby tags add | merge | rename   change the list
//   cogby tags suggest                themes for pages one chat worked on together, and other names
//                                     for pages, as proposals for the owner: it writes nothing
//   cogby tags check                  near-duplicates, tags used once, tags on no list (weekly)
//
// A write (`log`, `remember`) names its tags with --tags. One that is not known is refused, with the
// nearest known ones named, unless --new-tag says that no listed tag fits: it is then written, added
// to the list with no meaning yet, and the result says so.

const fs = require('fs');
const path = require('path');
const { BrainError } = require('./db.cjs');
const brainLib = require('./brain.cjs');
const page = require('./page.cjs');

const { LIST, readThemeList } = require('../lib/theme-list.cjs');
const LIST_REL = LIST.join('/');
const HEADER = [
  '# Tags',
  '',
  'The themes this brain tags its pages and lines with, one a line: its name, what it means, and the',
  'other spellings that mean the same. A person, an organization, a project or an area is a tag',
  'already, by the name of its page, and needs no line here. `cogby tags` lists them with how often',
  'each is used; `cogby tags add`, `merge` and `rename` change this list and never rewrite a page.',
];
// The pages that are tags by their name: a project, an area or an archived entry by its folder (or
// its single file), a person or an organization by its page.
const PAGE_RE = /^(?:projects|areas|archive)\/([^/]+?)(?:\/card)?$|^areas\/(?:people|organizations)\/([^/]+?)(?:\/card)?$/i;
// suggest: a chat that wrote on more than this many pages was a sweep (a wrap-up, a review), not one
// piece of work; pages are proposed together when they were worked on together in this many chats.
const MAX_PAGES_A_CHAT = 6;
const MIN_CHATS = 2;
const MAX_GROUP = 5;
const MAX_THEMES = 15;
const MAX_ALIASES = 60;
const SESSION_RE = /\bsession\s+([0-9a-f]{8})\b/gi;
const GENERIC = new Set(('card project projects area areas and for the of with to in on new plan work page notes output '
  + 'phase setup next now update review v1 v2 v3').split(' '));
const SMALL = new Set(['of', 'and', 'the', 'for', 'a', 'an', 'de', 'la', 'le', 'du', 'des', 'et', 'in', 'on', 'at', 'to', '&']);

const tailOf = (slug) => { const m = PAGE_RE.exec(slug); return m ? (m[1] || m[2]) : String(slug).split('/').filter((part) => part !== 'card').at(-1) || ''; };

// ---- the list -----------------------------------------------------------------------------------

// The list as it stands (core/lib/theme-list.cjs, the one parser of it).
const readThemes = (brain) => readThemeList(brain);

const meaningOf = (text) => page.oneLine(text).replace(/·/g, ',').slice(0, 200).trim();
const renderTheme = (theme) => `- **${theme.name}**${theme.meaning ? ` — ${theme.meaning}` : ''}${theme.also.length ? ` · also: ${theme.also.join(', ')}` : ''}`;

// The list written back: every line that is not an entry stays where it is, an entry is rewritten
// in place or taken out, and a new one goes after the last entry.
function renderList(state, themes) {
  const lines = state.exists ? state.lines : HEADER;
  const kept = new Map(themes.filter((theme) => theme.line !== undefined).map((theme) => [theme.line, theme]));
  const dropped = new Set(state.themes.map((theme) => theme.line).filter((at) => !kept.has(at)));
  const out = [];
  let after = -1;
  lines.forEach((line, index) => {
    if (dropped.has(index)) return;
    if (kept.has(index)) { out.push(renderTheme(kept.get(index))); after = out.length; return; }
    out.push(line);
  });
  const added = themes.filter((theme) => theme.line === undefined).map(renderTheme);
  if (after !== -1) out.splice(after, 0, ...added);
  else if (added.length) { while (out.length && !out.at(-1).trim()) out.pop(); out.push('', ...added); }
  return `${out.join('\n')}\n`;
}

// Read, changed by `mutate(state)` -> { themes, changed, result }, written and committed, behind the
// brain's write lock so two edits never lose one another.
function editThemes(brain, mutate, message) {
  const { withLock, commitFile } = require('./write.cjs');
  return withLock(brain, () => {
    const state = readThemes(brain);
    const out = mutate(state);
    if (!out.changed) return { ...out.result, changed: false, file: state.file, commit: { committed: false, why: 'nothing changed' } };
    fs.mkdirSync(path.dirname(state.file), { recursive: true });
    const tmp = `${state.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, renderList(state, out.themes));
    fs.renameSync(tmp, state.file);
    return { ...out.result, changed: true, file: state.file, commit: commitFile(brain, LIST_REL, `tags: ${message}`) };
  });
}

// ---- what is known --------------------------------------------------------------------------------

// The pages that are tags by their name: name -> slug. A project comes before an area of the same
// name, an area before an archived entry.
function pageNames(db) {
  const out = new Map();
  const rows = db.prepare("SELECT slug FROM pages WHERE source_id = 'brain' ORDER BY (slug LIKE 'projects/%') DESC, (slug LIKE 'areas/%') DESC, slug").all();
  for (const row of rows) {
    const m = PAGE_RE.exec(row.slug);
    const name = m ? page.tagName(m[1] || m[2]) : '';
    if (page.isTag(name) && !out.has(name)) out.set(name, row.slug);
  }
  return out;
}

// Every spelling a tag may be given in -> { tag, kind, slug }: a theme's name and its other spellings
// (kind 'theme' and 'spelling', tag: the theme), and the page names ('page'). A theme wins over a page
// of the same name.
function knownTags(db, themes) {
  const known = new Map();
  for (const theme of themes) known.set(theme.name, { tag: theme.name, kind: 'theme' });
  for (const theme of themes) for (const spelling of theme.also) if (!known.has(spelling)) known.set(spelling, { tag: theme.name, kind: 'spelling' });
  for (const [name, slug] of pageNames(db)) if (!known.has(name)) known.set(name, { tag: name, kind: 'page', slug });
  return known;
}

function distance(a, b) {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = row;
  }
  return previous[b.length];
}

// The known names closest to one that is not: a few letters apart, one inside the other, or sharing
// a word of four letters or more.
function nearest(name, candidates, limit = 3) {
  const parts = new Set(name.split('-').filter((part) => part.length >= 4));
  const scored = [];
  for (const candidate of candidates) {
    if (candidate === name) continue;
    const d = distance(name, candidate);
    const close = d <= Math.max(1, Math.floor(Math.max(name.length, candidate.length) / 4))
      || (Math.min(name.length, candidate.length) >= 4 && (candidate.includes(name) || name.includes(candidate)));
    const shared = candidate.split('-').some((part) => parts.has(part));
    if (close || shared) scored.push([close ? d : d + 100, candidate]);
  }
  return scored.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)).slice(0, limit).map(([, candidate]) => candidate);
}

// `--tags a,b` (or a list) as names: each one cleaned to a tag's form, the same one once.
function asked(given) {
  const raw = Array.isArray(given) ? given : String(given == null ? '' : given).split(',');
  const out = [];
  for (const item of raw) {
    const text = String(item == null ? '' : item).trim();
    if (!text) continue;
    const name = page.tagName(text);
    if (!page.isTag(name)) throw new BrainError('BAD_TAG', `"${text}" cannot be a tag.`, 'A tag is a word, or a few joined by hyphens, with a letter in it: hiring, field-kit.');
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

// The tags of one write, checked against the list and the page names: { tags, added, spelled }.
// `tags` is what goes on the line, each by its theme's name; `spelled` says which were given in an
// other spelling; `added` the ones --new-tag let through, for the list.
function forWrite(brain, given, options = {}) {
  const names = asked(given);
  if (!names.length) return { tags: [], added: [], spelled: {} };
  const { themes } = readThemes(brain);
  const known = brainLib.withIndex(brain, (db) => knownTags(db, themes), { kick: false });
  const tags = [];
  const unknown = [];
  const spelled = {};
  for (const name of names) {
    const hit = known.get(name);
    if (!hit) { unknown.push(name); continue; }
    if (hit.tag !== name) spelled[name] = hit.tag;
    if (!tags.includes(hit.tag)) tags.push(hit.tag);
  }
  if (unknown.length && !options.newTag) {
    const near = [...new Set(nearest(unknown[0], [...known.keys()], 5).map((name) => known.get(name).tag))].slice(0, 3);
    const listed = themes.slice(0, 8).map((theme) => theme.name);
    throw new BrainError('UNKNOWN_TAG', `${unknown.map((name) => `"${name}"`).join(', ')} ${unknown.length === 1 ? 'is not a tag' : 'are not tags'} of this brain.`,
      `${near.length ? `Closest: ${near.join(', ')}. ` : listed.length ? `Its themes: ${listed.join(', ')}${themes.length > listed.length ? ', …' : ''}. ` : 'It lists no themes yet. '}`
      + 'Use a known one (`cogby tags` lists them; a project, area, person or organization is a tag by its page\'s name), or, when none fits, pass --new-tag (tool: new_tag) and say so.');
  }
  for (const name of unknown) if (!tags.includes(name)) tags.push(name);
  return { tags, added: unknown, spelled };
}

// After a write that --new-tag let through: the new tags go on the list, with no meaning yet.
function addNew(brain, names, where) {
  if (!names || !names.length) return null;
  return editThemes(brain, (state) => {
    const fresh = names.filter((name) => !state.themes.some((theme) => theme.name === name || theme.also.includes(name)));
    return { themes: [...state.themes, ...fresh.map((name) => ({ name, meaning: '', also: [] }))], changed: fresh.length > 0, result: { added: fresh } };
  }, `new tag ${names.join(', ')}, first used on ${where}`);
}

// What a write's result says about its tags.
function withTags(brain, result, tagged) {
  if (!tagged || !tagged.tags.length) return result;
  const out = { ...result, tags: tagged.tags };
  if (Object.keys(tagged.spelled).length) out.tags_spelled = tagged.spelled;
  if (tagged.added.length && result.status !== 'duplicate') {
    const listed = addNew(brain, tagged.added, result.slug);
    out.new_tags = tagged.added;
    if (listed) out.tags_list = { file: listed.file, commit: listed.commit };
  }
  return out;
}

// ---- how much each is used ------------------------------------------------------------------------

// canonical tag -> { kind, slug, pages: Set, on_pages, lines, facts, live, spellings: Set, where }.
// `live` counts the uses outside archive/: what is archived is done, and the weekly check leaves its
// tags alone.
const ARCHIVED = /^archive\//i;
function usage(db, known) {
  const out = new Map();
  let rows = [];
  try { rows = db.prepare('SELECT t.tag, t.kind, p.slug, t.date FROM tags t JOIN pages p ON p.id = t.page_id ORDER BY p.slug, t.date').all(); } catch { rows = []; }
  for (const row of rows) {
    const hit = known.get(row.tag);
    const key = hit ? hit.tag : row.tag;
    if (!out.has(key)) out.set(key, { kind: hit ? (hit.kind === 'spelling' ? 'theme' : hit.kind) : 'unknown', slug: hit ? hit.slug || null : null, pages: new Set(), on_pages: 0, lines: 0, facts: 0, live: 0, spellings: new Set(), where: null });
    const use = out.get(key);
    use.pages.add(row.slug);
    if (row.kind === 'page') use.on_pages++; else if (row.kind === 'line') use.lines++; else use.facts++;
    if (!ARCHIVED.test(row.slug)) use.live++;
    if (row.tag !== key) use.spellings.add(row.tag);
    if (!use.where || (ARCHIVED.test(use.where.page) && !ARCHIVED.test(row.slug))) use.where = { page: row.slug, date: row.date || null };
  }
  return out;
}

const counts = (use) => {
  const on = use ? { pages: use.pages.size, on_pages: use.on_pages, lines: use.lines, facts: use.facts } : { pages: 0, on_pages: 0, lines: 0, facts: 0 };
  return { ...on, uses: on.on_pages + on.lines + on.facts };
};
const asOf = (stats) => ({ index: stats.index, index_as_of: stats.synced_at || null });

// `cogby tags`.
function list(brain) {
  const state = readThemes(brain);
  return brainLib.withIndex(brain, (db, stats) => {
    const known = knownTags(db, state.themes);
    const uses = usage(db, known);
    const others = [...uses].filter(([, use]) => use.kind !== 'theme').sort((a, b) => counts(b[1]).uses - counts(a[1]).uses || (a[0] < b[0] ? -1 : 1));
    return {
      action: 'list', file: state.file, exists: state.exists,
      themes: state.themes.map((theme) => ({ name: theme.name, meaning: theme.meaning, also: theme.also, ...counts(uses.get(theme.name)) })),
      pages: others.filter(([, use]) => use.kind === 'page').map(([name, use]) => ({ name, page: use.slug, ...counts(use) })),
      unlisted: others.filter(([, use]) => use.kind === 'unknown').map(([name, use]) => ({ name, ...counts(use), where: use.where })),
      ...asOf(stats),
    };
  });
}

// ---- changing the list --------------------------------------------------------------------------

// A new theme, or the meaning of one that has none yet (one --new-tag added).
function add(brain, name, meaning, options = {}) {
  const tag = asked([name])[0];
  if (!tag) throw new BrainError('USAGE', 'tags add needs a name.', 'cogby tags add <name> "<what it means>" [--also "<other spelling>, …"]');
  const said = meaningOf(meaning);
  if (!said) throw new BrainError('USAGE', `Say what "${tag}" means, in one line.`, `cogby tags add ${tag} "<what it means>"`);
  const also = options.also ? asked(options.also).filter((spelling) => spelling !== tag) : [];
  return editThemes(brain, (state) => {
    const owner = state.themes.find((theme) => theme.also.includes(tag));
    if (owner) throw new BrainError('TAG_TAKEN', `"${tag}" is already an other spelling of ${owner.name}.`, `Use ${owner.name}, or make it a theme of its own: cogby tags rename ${owner.name} ${tag}.`);
    for (const spelling of also) {
      const taken = state.themes.find((theme) => theme.name !== tag && (theme.name === spelling || theme.also.includes(spelling)));
      if (taken) throw new BrainError('TAG_TAKEN', `"${spelling}" is already ${taken.name === spelling ? 'a theme' : `an other spelling of ${taken.name}`}.`, `Leave it out of --also, or merge: cogby tags merge ${spelling} ${tag}.`);
    }
    const had = state.themes.find((theme) => theme.name === tag);
    if (had && had.meaning && had.meaning !== said) throw new BrainError('TAG_TAKEN', `"${tag}" is a theme already: ${had.meaning}`, 'Its meaning stays. A theme is renamed with `cogby tags rename`, two are joined with `cogby tags merge`.');
    const themes = state.themes.map((theme) => (theme === had ? { ...theme, meaning: said, also: [...new Set([...theme.also, ...also])] } : theme));
    if (!had) themes.push({ name: tag, meaning: said, also });
    const changed = !had || had.meaning !== said || also.some((spelling) => !had.also.includes(spelling));
    return { themes, changed, result: { action: 'add', tag, meaning: said, also: had ? [...new Set([...had.also, ...also])] : also, status: had ? (changed ? 'updated' : 'unchanged') : 'added' } };
  }, `add ${tag}`);
}

// `from` becomes an other spelling of the theme `into`. Pages are not touched: what carries `from`
// counts as `into` from now on.
function merge(brain, from, into) {
  const [old] = asked([from]);
  const [kept] = asked([into]);
  if (!old || !kept) throw new BrainError('USAGE', 'tags merge needs two tags.', 'cogby tags merge <old> <kept>');
  return editThemes(brain, (state) => {
    const target = state.themes.find((theme) => theme.name === kept) || state.themes.find((theme) => theme.also.includes(kept));
    if (!target) throw new BrainError('NO_TAG', `"${kept}" is not a theme on the list.`, `Add it first: cogby tags add ${kept} "<what it means>".`);
    if (target.name === old) throw new BrainError('USAGE', `"${old}" and "${kept}" are the same theme.`, 'Nothing to merge.');
    if (target.also.includes(old)) return { themes: state.themes, changed: false, result: { action: 'merge', from: old, into: target.name, also: target.also, status: 'unchanged' } };
    const source = state.themes.find((theme) => theme.name === old);
    const holder = state.themes.find((theme) => theme !== target && theme.also.includes(old));
    const moving = source ? [source.name, ...source.also] : [old];
    const themes = state.themes.filter((theme) => theme !== source).map((theme) => {
      if (theme === target) return { ...theme, also: [...new Set([...theme.also, ...moving])].filter((spelling) => spelling !== theme.name) };
      if (theme === holder) return { ...theme, also: theme.also.filter((spelling) => spelling !== old) };
      return theme;
    });
    const also = themes.find((theme) => theme.name === target.name).also;
    return { themes, changed: true, result: { action: 'merge', from: old, into: target.name, also, removed_theme: !!source, status: 'merged' } };
  }, `merge ${old} into ${kept}`);
}

// A theme under a new name; the old one stays as an other spelling, so every page that carries it
// still counts.
function rename(brain, from, to) {
  const [old] = asked([from]);
  const [name] = asked([to]);
  if (!old || !name) throw new BrainError('USAGE', 'tags rename needs the old name and the new one.', 'cogby tags rename <old> <new>');
  return editThemes(brain, (state) => {
    const theme = state.themes.find((entry) => entry.name === old);
    if (!theme) {
      const owner = state.themes.find((entry) => entry.also.includes(old));
      throw new BrainError('NO_TAG', `"${old}" is not a theme on the list.`, owner ? `It is an other spelling of ${owner.name}: rename that one.` : '`cogby tags` lists the themes.');
    }
    if (old === name) return { themes: state.themes, changed: false, result: { action: 'rename', from: old, to: name, also: theme.also, status: 'unchanged' } };
    const taken = state.themes.find((entry) => entry !== theme && (entry.name === name || entry.also.includes(name)));
    if (taken) throw new BrainError('TAG_TAKEN', `"${name}" is already ${taken.name === name ? 'a theme' : `an other spelling of ${taken.name}`}.`, `To join the two: cogby tags merge ${old} ${taken.name}.`);
    const also = [...new Set([old, ...theme.also])].filter((spelling) => spelling !== name);
    const themes = state.themes.map((entry) => (entry === theme ? { ...entry, name, also } : entry));
    return { themes, changed: true, result: { action: 'rename', from: old, to: name, also, status: 'renamed' } };
  }, `rename ${old} to ${name}`);
}

// ---- hygiene: cogby tags check ------------------------------------------------------------------

const stem = (word) => (word.length >= 4 ? word.replace(/(?:ing|ed|es|s|e)$/, '') : word);
function alike(a, b) {
  if (a.replace(/-/g, '') === b.replace(/-/g, '')) return true;
  const sa = a.split('-').map(stem).join('-');
  const sb = b.split('-').map(stem).join('-');
  if (sa === sb) return true;
  return Math.min(a.length, b.length) >= 5 && distance(a, b) <= 1;
}

function check(brain) {
  const state = readThemes(brain);
  return brainLib.withIndex(brain, (db, stats) => {
    const known = knownTags(db, state.themes);
    const uses = usage(db, known);
    const used = (tag) => counts(uses.get(tag)).uses;
    const isTheme = (tag) => state.themes.some((theme) => theme.name === tag);
    const names = [];
    for (const theme of state.themes) { names.push({ name: theme.name, tag: theme.name }); for (const spelling of theme.also) names.push({ name: spelling, tag: theme.name }); }
    for (const [tag, use] of uses) if (use.kind === 'unknown' && use.live) names.push({ name: tag, tag });
    const near = [];
    const seen = new Set();
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const [a, b] = [names[i], names[j]];
        const key = [a.tag, b.tag].sort().join('|');
        if (a.tag === b.tag || seen.has(key) || !alike(a.name, b.name)) continue;
        seen.add(key);
        // Keep the theme, else the one used more; the other is merged into it.
        const keep = isTheme(a.tag) && !isTheme(b.tag) ? a.tag : isTheme(b.tag) && !isTheme(a.tag) ? b.tag : used(b.tag) > used(a.tag) ? b.tag : a.tag;
        const drop = keep === a.tag ? b.tag : a.tag;
        near.push({ tags: [a.tag, b.tag], spelled: [a.name, b.name], keep, merge: drop, ...(isTheme(keep) ? {} : { add_first: true }) });
      }
    }
    const pages = pageNames(db);
    const once = [...uses].filter(([, use]) => use.kind !== 'page' && use.live === 1 && counts(use).uses === 1).map(([tag, use]) => ({ tag, where: use.where }));
    const unlisted = [...uses].filter(([, use]) => use.kind === 'unknown' && use.live).map(([tag, use]) => ({ tag, ...counts(use) }));
    return {
      action: 'check', file: state.file, near, once, unlisted,
      no_meaning: state.themes.filter((theme) => !theme.meaning).map((theme) => theme.name),
      unused: state.themes.filter((theme) => !uses.has(theme.name)).map((theme) => theme.name),
      // A theme with a page's name: the page's tag is read as the theme from then on.
      page_names: state.themes.filter((theme) => pages.has(theme.name)).map((theme) => ({ tag: theme.name, page: pages.get(theme.name) })),
      ...asOf(stats),
    };
  });
}

// ---- proposals: cogby tags suggest ---------------------------------------------------------------

// Pages one chat worked on together, by the session a line's source names ("session 5a1b2c3d"):
// groups of up to MAX_GROUP pages, each pair of them worked on together in MIN_CHATS chats or more.
function themesFromChats(db, known) {
  const rows = db.prepare(`SELECT p.slug, p.title, t.source FROM timeline_entries t JOIN pages p ON p.id = t.page_id
    WHERE p.source_id = 'brain' AND t.retracted = 0 AND t.record = 0`).all();
  const chats = new Map();
  const titles = new Map();
  for (const row of rows) {
    if (!PAGE_RE.test(row.slug)) continue;
    titles.set(row.slug, row.title);
    for (const m of String(row.source).matchAll(SESSION_RE)) {
      const id = m[1].toLowerCase();
      if (!chats.has(id)) chats.set(id, new Set());
      chats.get(id).add(row.slug);
    }
  }
  const pairs = new Map();
  const key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  for (const [id, slugs] of chats) {
    if (slugs.size < 2 || slugs.size > MAX_PAGES_A_CHAT) continue;
    const list = [...slugs].sort();
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const k = key(list[i], list[j]);
      if (!pairs.has(k)) pairs.set(k, new Set());
      pairs.get(k).add(id);
    }
  }
  const together = (a, b) => pairs.get(key(a, b)) || new Set();
  const strong = [...pairs].filter(([, ids]) => ids.size >= MIN_CHATS).sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : 1));
  // The themes each page carries already, on the page or on its lines.
  const carried = new Map();
  try {
    for (const row of db.prepare("SELECT DISTINCT p.slug, t.tag FROM tags t JOIN pages p ON p.id = t.page_id WHERE p.source_id = 'brain'").all()) {
      const hit = known.get(row.tag);
      if (!hit || hit.kind === 'page') continue;
      if (!carried.has(row.slug)) carried.set(row.slug, new Set());
      carried.get(row.slug).add(hit.tag);
    }
  } catch { /* no tag table yet */ }
  const groups = [];
  for (const [k] of strong) {
    const [a, b] = k.split('|');
    if (groups.some((group) => group.pages.includes(a) && group.pages.includes(b))) continue;
    const group = [a, b];
    const near = new Set();
    for (const [other] of strong) {
      const [x, y] = other.split('|');
      if (group.includes(x) && !group.includes(y)) near.add(y);
      if (group.includes(y) && !group.includes(x)) near.add(x);
    }
    for (const candidate of [...near].sort()) if (group.length < MAX_GROUP && group.every((member) => together(member, candidate).size >= MIN_CHATS)) group.push(candidate);
    group.sort();
    const ids = new Set();
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) for (const id of together(group[i], group[j])) ids.add(id);
    const shared = group.map((slug) => carried.get(slug) || new Set()).reduce((acc, set) => new Set([...acc].filter((tag) => set.has(tag))));
    groups.push({ pages: group, chats: [...ids].sort(), name: nameFor(group, titles, known), ...(shared.size ? { already: [...shared].sort() } : {}) });
    if (groups.length >= MAX_THEMES) break;
  }
  return groups;
}

// A word the group's pages share in their names or titles, as a name to start from.
function nameFor(group, titles, known) {
  const tally = new Map();
  for (const slug of group) {
    const words = new Set([...tailOf(slug).split('-'), ...page.nameKey(titles.get(slug) || '').split(' ')]
      .map((word) => word.toLowerCase()).filter((word) => word.length >= 3 && !GENERIC.has(word) && !/^\d+$/.test(word)));
    for (const word of words) tally.set(word, (tally.get(word) || 0) + 1);
  }
  const best = [...tally].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1))[0];
  if (!best) return null;
  const name = page.tagName(best[0]);
  const hit = known.get(name);
  return hit && hit.kind !== 'page' ? hit.tag : name;
}

// Other names a page is already called by in the brain: what a link calls it (`[[page|text]]`), its
// heading or its `name:` when they differ from its title, the initials of a long title when the brain
// uses them, and the first word of a person's or an organization's name when the brain calls it so.
// Read from the pages only.
function aliasesFromPages(db, names) {
  const rows = db.prepare("SELECT id, slug, title, truth, frontmatter FROM pages WHERE source_id = 'brain' ORDER BY slug").all().filter((row) => PAGE_RE.test(row.slug));
  const bySlug = new Map(rows.map((row) => [row.slug, row]));
  const aliasesFor = db.prepare('SELECT alias FROM aliases WHERE page_id = ?');
  const titleKeys = new Map();
  for (const row of rows) { const k = page.nameKey(row.title); titleKeys.set(k, titleKeys.has(k) ? null : row.slug); }
  const out = [];
  const seen = new Set();
  const pagesWith = (word, not) => {
    try { return db.prepare(`SELECT COUNT(DISTINCT c.page_id) AS n FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid JOIN pages p ON p.id = c.page_id WHERE chunks_fts MATCH ? AND p.source_id = 'brain' AND c.page_id != ?`).get(`text : "${word.toLowerCase().replace(/"/g, '')}"`, not).n; } catch { return 0; }
  };
  const propose = (row, alias, why) => {
    const text = page.oneLine(alias).replace(/^["'*_`]+|["'*_`]+$/g, '').trim();
    const k = page.nameKey(text);
    if (!k || k.length < 2 || text.length > 80) return;
    let had = [];
    try { had = aliasesFor.all(row.id).map((entry) => page.nameKey(entry.alias)); } catch { had = []; }
    if (k === page.nameKey(row.title) || k === page.nameKey(tailOf(row.slug)) || had.includes(k) || seen.has(`${row.slug}|${k}`)) return;
    // A name that is another page's title or page name would make the two hard to tell apart.
    const other = names.get(page.tagName(k)) || (titleKeys.has(k) ? titleKeys.get(k) || '?' : null);
    if (other && other !== row.slug) return;
    seen.add(`${row.slug}|${k}`);
    out.push({ page: row.slug, alias: text, why });
  };
  const LINK = /\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?\|([^\]\n]+)\]\]/g;
  for (const chunk of db.prepare("SELECT c.text, p.slug FROM chunks c JOIN pages p ON p.id = c.page_id WHERE p.source_id = 'brain' AND c.text LIKE '%[[%|%]]%' ORDER BY p.slug, c.id").all()) {
    for (const m of chunk.text.matchAll(LINK)) {
      const target = brainLib.lookup(db, m[1].trim(), { aliases: false, source: 'brain' });
      if (target && bySlug.has(target.slug) && target.slug !== chunk.slug) propose(bySlug.get(target.slug), m[2], `a link on ${chunk.slug} calls it so`);
    }
  }
  for (const row of rows) {
    let fm = {};
    try { fm = JSON.parse(row.frontmatter) || {}; } catch { fm = {}; }
    const heading = /^#\s+(.+)$/m.exec(row.truth);
    if (heading) propose(row, heading[1], 'its heading says so');
    if (typeof fm.name === 'string' && fm.name) propose(row, fm.name, 'its `name:` says so');
    const words = row.title.split(/\s+/).filter((word) => /^\p{Lu}/u.test(word) && !SMALL.has(word.toLowerCase()));
    if (words.length >= 3) {
      const initials = words.map((word) => word[0]).join('');
      const n = pagesWith(initials, row.id);
      if (n >= 2) propose(row, initials, `the brain uses it on ${n} pages`);
    }
    if (/^areas\/(?:people|organizations)\//i.test(row.slug)) {
      const parts = row.title.split(/\s+/);
      const first = (parts[0] || '').replace(/[^\p{L}\p{N}-]/gu, '');
      const shared = rows.some((other) => other !== row && page.nameKey(other.title).split(' ')[0] === first.toLowerCase());
      if (parts.length >= 2 && first.length >= 4 && !SMALL.has(first.toLowerCase()) && !shared) {
        const n = pagesWith(first, row.id);
        if (n >= 3) propose(row, first, `named so on ${n} other pages`);
      }
    }
  }
  return out.sort((a, b) => (a.page < b.page ? -1 : a.page > b.page ? 1 : a.alias < b.alias ? -1 : 1)).slice(0, MAX_ALIASES);
}

// `cogby tags suggest`. A read: nothing is written, here or anywhere.
function suggest(brain) {
  const state = readThemes(brain);
  return brainLib.withIndex(brain, (db, stats) => {
    const known = knownTags(db, state.themes);
    return { action: 'suggest', themes: themesFromChats(db, known), aliases: aliasesFromPages(db, pageNames(db)), ...asOf(stats) };
  });
}

// ---- text for people ------------------------------------------------------------------------------

const times = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const used = (entry) => [entry.on_pages ? times(entry.on_pages, 'page') : '', entry.lines ? times(entry.lines, 'line') : '', entry.facts ? times(entry.facts, 'fact') : ''].filter(Boolean).join(', ') || 'not used yet';
const commitLine = (commit) => (commit.committed ? `commit ${commit.sha}` : `not committed: ${commit.why}`);
const indexLine = (result) => (result.index === 'off' ? 'Index off: the files were read just now.' : `Index as of ${result.index_as_of ? `${result.index_as_of.slice(0, 19).replace('T', ' ')} UTC` : 'no full sync yet'}.`);

function text(result) {
  if (result.action === 'list') {
    const lines = [];
    if (!result.themes.length) lines.push(result.exists ? `No themes on the list yet (${result.file}).` : 'No tag list yet. Start one: cogby tags add <name> "<what it means>".');
    else {
      lines.push(`Themes (${result.themes.length}, ${result.file})`);
      const width = Math.min(24, Math.max(...result.themes.map((theme) => theme.name.length)));
      for (const theme of result.themes) lines.push(`  ${theme.name.padEnd(width)}  ${used(theme)} · ${theme.meaning || 'no meaning yet'}${theme.also.length ? ` · also: ${theme.also.join(', ')}` : ''}`);
    }
    if (result.pages.length) lines.push('', 'Page names used as tags', ...result.pages.slice(0, 20).map((entry) => `  ${entry.name} (${entry.page}): ${used(entry)}`), ...(result.pages.length > 20 ? [`  … ${result.pages.length - 20} more (--json)`] : []));
    if (result.unlisted.length) lines.push('', 'In use, on no list (add or merge each: cogby tags add | merge)', ...result.unlisted.map((entry) => `  ${entry.name}: ${used(entry)}`));
    lines.push('', 'A person, an organization, a project or an area is a tag by its page\'s name. Tag a line: cogby log <page> "…" --source "…" --tags a,b', indexLine(result));
    return lines.join('\n');
  }
  if (result.action === 'add') {
    if (result.status === 'unchanged') return `${result.tag} is on the list already, as it is; nothing written.`;
    return `${result.status === 'added' ? 'Added' : 'Updated'} ${result.tag}: ${result.meaning}${result.also.length ? ` · also: ${result.also.join(', ')}` : ''} (${commitLine(result.commit)})`;
  }
  if (result.action === 'merge') {
    if (result.status === 'unchanged') return `${result.from} is already an other spelling of ${result.into}; nothing written.`;
    return `Merged ${result.from} into ${result.into}: also ${result.also.join(', ')}. No page was rewritten; what carries ${result.from} counts as ${result.into}. (${commitLine(result.commit)})`;
  }
  if (result.action === 'rename') {
    if (result.status === 'unchanged') return `${result.from} already has that name; nothing written.`;
    return `Renamed ${result.from} to ${result.to}; ${result.from} stays as an other spelling, so no page needs rewriting. (${commitLine(result.commit)})`;
  }
  if (result.action === 'check') {
    const lines = [];
    for (const entry of result.near) lines.push(`  near-duplicates: ${entry.spelled.join(' / ')} → ${entry.add_first ? `cogby tags add ${entry.keep} "<what it means>", then ` : ''}cogby tags merge ${entry.merge} ${entry.keep}`);
    for (const entry of result.once) lines.push(`  used once: ${entry.tag}${entry.where ? ` (${entry.where.page}${entry.where.date ? `, ${entry.where.date}` : ''})` : ''}`);
    for (const entry of result.unlisted) lines.push(`  on no list: ${entry.tag} (${used(entry)})`);
    for (const name of result.no_meaning) lines.push(`  no meaning yet: ${name} → cogby tags add ${name} "<what it means>"`);
    for (const name of result.unused) lines.push(`  never used: ${name}`);
    for (const entry of result.page_names) lines.push(`  a theme with a page's name: ${entry.tag} (${entry.page}); that page's tag now reads as the theme`);
    return [lines.length ? 'Tags to look at:' : 'The tags are in order: no near-duplicates, nothing used once, nothing on no list.', ...lines, indexLine(result)].join('\n');
  }
  if (result.action === 'suggest') {
    const lines = ['Proposals for the owner. Nothing was written; each is made only on a yes.'];
    lines.push('', result.themes.length ? 'Themes, from pages one chat worked on together:' : 'No pages were worked on together in two chats or more.');
    for (const group of result.themes) {
      lines.push(`  - ${group.pages.join(', ')}`,
        `    ${times(group.chats.length, 'chat')} (${group.chats.slice(0, 4).join(', ')}${group.chats.length > 4 ? ', …' : ''})${group.already ? ` · they share ${group.already.join(', ')} already` : ''}${group.name ? ` · a name to start from: ${group.name}` : ''}`);
    }
    lines.push('', result.aliases.length ? 'Other names, as the pages already call them:' : 'No other names found in the pages.');
    for (const entry of result.aliases) lines.push(`  - ${entry.page}: "${entry.alias}" (${entry.why})`);
    lines.push('', 'On a yes: cogby tags add <name> "<what it means>", then `tags: [<name>]` on each page; an other name goes in `aliases: [...]` on its page.', indexLine(result));
    return lines.join('\n');
  }
  return JSON.stringify(result, null, 2);
}

module.exports = { LIST, readThemes, knownTags, pageNames, nearest, forWrite, addNew, withTags, list, add, merge, rename, check, suggest, text, PAGE_RE };
