'use strict';

// `cogby plan`: the owner's weeks, and the goals above them.
//
// A week is a plain markdown note, areas/weekly/<its Monday>.md, as the owner's brain already keeps
// them:
//
//   # Week of 2026-11-30 to 2026-12-04
//
//   Draft by Cogby on 2026-11-30, from …; not yet set by Mira. Change it in chat …
//
//   ## Priorities
//
//   - **Harbor call on Tuesday.** Go through the proposal. → projects/harbor · done 5 Dec
//   - **Clean the revenue data.** Close the open issues. → projects/metrics
//     - Check November's data.
//     - why: carried over, still open
//
//   ## How it went
//   …
//
// An item is one line: a title in bold, a detail, ` → ` and the projects it serves, and a tail when
// it is no longer open (` · done 5 Dec`, ` · not this week`, ` · moved to next week`). A line with no
// bold title or no project is an item too. The indented lines under it are its steps; one that
// starts with `why:` is the reason Cogby proposed it. The paragraph under the title says who set the
// week: a draft, a proposal of Cogby's, or approved by the owner. `## How it went` is the recap.
//
// The goals are one file, areas/weekly/goals.md, a list under `## Month 2026-12`,
// `## Quarter 2026-Q4` and `## Year 2027`, made when the first goal is added.
//
// These notes are the owner's own text, with no frontmatter and no revision, so they are not written
// through writePage (which would give them both). Every change here rewrites only the lines it
// must and keeps every other line as it is, behind the lock page writes take, and ends in a commit
// of that one file. The index reads the note again at its next sync.

const fs = require('fs');
const path = require('path');
const { BrainError } = require('./db.cjs');
const { oneLine } = require('./page.cjs');

const FOLDER = ['areas', 'weekly'];
const GOALS = 'goals.md';
const MAX_PROPOSED = 7;
const TITLE_MAX = 140;
const TEXT_MAX = 400;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const LEVELS = ['month', 'quarter', 'year'];
const STATUSES = ['', 'done', 'dropped', 'moved'];

const pad = (n) => String(n).padStart(2, '0');
const isoDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const isDay = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`));
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
// The Monday of the week a day is in; Saturday and Sunday belong to the Monday before them.
const mondayOf = (day) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const weekdayOf = (day) => WEEKDAYS[new Date(`${String(day).slice(0, 10)}T00:00:00Z`).getUTCDay()] || '';
// A done day as the notes write it: "5 Dec".
const doneDay = (now) => `${now.getDate()} ${MONTHS[now.getMonth()].slice(0, 3)}`;
const clock = (options) => (options && options.now ? new Date(options.now) : new Date());
const norm = (text) => String(text || '').toLowerCase().replace(/[.\s]+$/, '').replace(/\s+/g, ' ').trim();
const line = (value, max) => oneLine(String(value == null ? '' : value)).slice(0, max);
const noteRel = (week) => [...FOLDER, `${week}.md`].join('/');
const noteFile = (brain, week) => path.join(brain, ...FOLDER, `${week}.md`);
const goalsFile = (brain) => path.join(brain, ...FOLDER, GOALS);
const locked = (brain, work) => require('./write.cjs').withLock(brain, work);

// Which week is meant: this, next, last, or any day of it. Always given back as its Monday.
function weekOf(ref, now = new Date()) {
  const today = mondayOf(isoDay(now));
  const word = String(ref == null ? 'this' : ref).trim().toLowerCase();
  if (!word || word === 'this') return today;
  if (word === 'next') return addDays(today, 7);
  if (word === 'last') return addDays(today, -7);
  if (!isDay(word)) throw new BrainError('BAD_WEEK', `"${ref}" is not a week.`, 'Use this, next, last, or a day of the week as YYYY-MM-DD.');
  return mondayOf(word);
}

// The owner's name as USER.md gives it, for "Approved by …". A brain that never said it reads "you".
function ownerName(brain) {
  try {
    const name = require('./dream.cjs').ownerNames(brain)[0];
    return name && !/^\[.*\]$/.test(name) ? name : 'you';
  } catch { return 'you'; }
}

// ---- one item line ------------------------------------------------------------------------------

const TAIL_RE = / · (done(?: [^·]*)?|not this week|moved to next week)\s*$/;
const ARROW_RE = / (?:→|->) (?!.* (?:→|->) )/;
const projectName = (value) => String(value).trim().replace(/\\/g, '/').replace(/\/card$/i, '').replace(/^projects\//i, '').replace(/\/+$/, '');
const statusOf = (tail) => (!tail ? '' : /^done/.test(tail) ? 'done' : tail === 'not this week' ? 'dropped' : 'moved');

// The parts of an item's line, and where its title ends in the line (for a rename in place).
function parseItemLine(text) {
  const bullet = /^[-*]\s+/.exec(text)[0];
  let body = text.slice(bullet.length).replace(/\s+$/, '');
  let tail = '';
  const tailed = TAIL_RE.exec(body);
  if (tailed) { tail = tailed[1].trim(); body = body.slice(0, tailed.index); }
  let projects = [];
  const arrow = ARROW_RE.exec(body);
  if (arrow) {
    const names = body.slice(arrow.index + arrow[0].length).split(',').map((name) => name.trim()).filter(Boolean);
    // Only names of pages follow the arrow; an arrow inside a sentence is part of the sentence.
    if (names.length && names.every((name) => /^[\w./-]+$/.test(name))) { projects = names.map(projectName); body = body.slice(0, arrow.index); }
  }
  const bold = /^\*\*(.+?)\*\*\s*(.*)$/.exec(body.trim());
  return {
    title: bold ? bold[1].trim().replace(/\.$/, '') : body.trim(), detail: bold ? bold[2].trim() : '', projects,
    status: statusOf(tail), tail, bold: !!bold, bullet, plain_end: bullet.length + body.length,
  };
}

const titleOf = (value) => {
  const title = line(value, TITLE_MAX).replace(/\*\*/g, '');
  if (!title) throw new BrainError('NO_TITLE', 'A priority needs words.', 'cogby plan add "<title>"');
  return title;
};
const boldTitle = (title) => `**${title}${/[.!?]$/.test(title) ? '' : '.'}**`;
const tailFor = (status, day, had) => (status === 'done' ? (had && /^done/.test(had) ? had : `done ${day}`) : status === 'dropped' ? 'not this week' : status === 'moved' ? 'moved to next week' : '');

// An item written out: its line, its steps, and the reason it was proposed.
function renderItem(item, day, hadTail) {
  const projects = (item.projects || []).map(projectName).filter(Boolean).map((name) => (name.includes('/') ? name : `projects/${name}`));
  const tail = tailFor(item.status || '', day, hadTail);
  const detail = line(item.detail, TEXT_MAX);
  return [
    `- ${boldTitle(titleOf(item.title))}${detail ? ` ${detail}` : ''}${projects.length ? ` → ${projects.join(', ')}` : ''}${tail ? ` · ${tail}` : ''}`,
    ...(item.steps || []).map((step) => line(step, TEXT_MAX)).filter(Boolean).map((step) => `  - ${step}`),
    ...(line(item.why, TEXT_MAX) ? [`  - why: ${line(item.why, TEXT_MAX)}`] : []),
  ];
}

// ---- one note -----------------------------------------------------------------------------------

// A note taken apart by lines, so a change can touch the ones it must and leave the rest.
function parseNote(text) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const isSection = (at) => /^##\s/.test(lines[at]);
  const heading = lines.findIndex((entry) => /^##\s+Priorities\b/i.test(entry));
  // Without a "## Priorities" heading, the bullets before the first section are the items.
  const from = heading === -1 ? 0 : heading + 1;
  let to = lines.length;
  for (let at = from; at < lines.length; at++) if (isSection(at)) { to = at; break; }
  const items = [];
  for (let at = from; at < to; at++) {
    if (!/^[-*]\s+\S/.test(lines[at])) continue;
    let end = at + 1;
    while (end < to && /^\s+\S/.test(lines[end])) end++;
    const steps = [];
    let why = '';
    for (const under of lines.slice(at + 1, end)) {
      const step = /^\s+[-*]\s+(.*\S)\s*$/.exec(under);
      if (!step) continue;
      const reason = /^why:\s*(.*)$/i.exec(step[1]);
      if (reason) why = reason[1].trim(); else steps.push(step[1]);
    }
    items.push({ n: items.length + 1, start: at, end, ...parseItemLine(lines[at]), steps, why });
    at = end - 1;
  }
  // The paragraph under the title: who set the week.
  const title = lines.findIndex((entry) => /^#\s/.test(entry));
  const stop = Math.min(...[lines.findIndex((entry, at) => at > title && /^##\s/.test(entry)), items.length ? items[0].start : -1, lines.length].filter((at) => at !== -1));
  let said = null;
  for (let at = title + 1; at < stop; at++) {
    if (!lines[at].trim()) { if (said) break; continue; }
    said = said ? { ...said, end: at + 1 } : { start: at, end: at + 1 };
  }
  const status = said ? lines.slice(said.start, said.end).join(' ').trim() : '';
  const approved = /^Approved by .+ on \d{4}-\d{2}-\d{2}/i.test(status);
  const recapAt = lines.findIndex((entry) => /^##\s+How it went\b/i.test(entry));
  let recapEnd = lines.length;
  if (recapAt !== -1) for (let at = recapAt + 1; at < lines.length; at++) if (isSection(at)) { recapEnd = at; break; }
  return {
    eol, lines, heading, from, to, items, title, said, status,
    approved, proposed: !approved && /^Proposed by Cogby\b/i.test(status), draft: !approved && /^Draft\b[\s\S]*\bnot yet\b/i.test(status),
    recapAt, recapEnd, recap: recapAt === -1 ? '' : lines.slice(recapAt + 1, recapEnd).join('\n').trim(),
  };
}

const shownItem = (item) => ({ n: item.n, title: item.title, detail: item.detail || '', projects: item.projects || [], steps: item.steps || [], why: item.why || '', status: item.status || '' });
const shownWeek = (week, note) => ({
  week, ends: addDays(week, 4), exists: !!note, draft: !!note && note.draft, proposed: !!note && note.proposed, approved: !!note && note.approved,
  items: note ? note.items.map(shownItem) : [], recap: note ? note.recap : '',
});

function open(brain, week) {
  let text;
  try { text = fs.readFileSync(noteFile(brain, week), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  return parseNote(text);
}

// One week as the page and a person read it.
function week(brain, monday) {
  const day = weekOf(monday);
  return shownWeek(day, open(brain, day));
}

// The lines back in the file, then that one file committed.
function save(brain, rel, lines, eol, message) {
  const file = path.join(brain, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const out = lines[lines.length - 1] === '' ? lines : [...lines, ''];
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, out.join(eol));
    fs.renameSync(tmp, file);
  } catch (error) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left behind */ } throw error; }
  return require('./write.cjs').commitFile(brain, rel, message);
}
const saveNote = (brain, monday, note, what) => save(brain, noteRel(monday), note.lines, note.eol, `plan(${monday}): ${String(what).slice(0, 72)}`);

// A new note's text: the standard heading, who set it (when said), and its items.
function newNote(monday, said, items, now) {
  const day = doneDay(now);
  return [`# Week of ${monday} to ${addDays(monday, 4)}`, '', ...(said ? [said, ''] : []), '## Priorities', '',
    ...items.flatMap((item) => renderItem(item, day)), ''].join('\n');
}
const proposedLine = (now, note) => `Proposed by Cogby on ${isoDay(now)}; not yet approved.${line(note, TEXT_MAX) ? ` ${line(note, TEXT_MAX)}` : ''}`;
const approvedLine = (brain, now) => `Approved by ${ownerName(brain)} on ${isoDay(now)}.`;

// The item a change means. The page names an item by its place in the list, and the list may have
// moved since the page was built: so its words, when given, are looked for first.
function locate(note, ref, monday) {
  const wanted = ref && typeof ref === 'object' ? ref : { n: ref };
  const byTitle = wanted.title ? note.items.find((item) => norm(item.title) === norm(wanted.title)) : null;
  const n = Number.parseInt(wanted.n, 10);
  const item = byTitle || note.items.find((entry) => entry.n === n);
  if (!item) throw new BrainError('NO_ITEM', `No priority ${wanted.title ? `"${wanted.title}"` : `#${wanted.n}`} in the week of ${monday}.`, `It has ${note.items.length}. \`cogby plan --week ${monday}\` lists them.`);
  return item;
}

// Where a new item's lines go: after the last item, or under the heading of a week that has none.
function insertAt(note) {
  if (note.items.length) return note.items[note.items.length - 1].end;
  if (note.heading === -1) {
    // A note with no Priorities section gets one, before its first section or at its end.
    let at = note.to;
    while (at > 0 && !note.lines[at - 1].trim()) at--;
    const section = [...(at > 0 ? [''] : []), '## Priorities', ''];
    note.lines.splice(at, 0, ...section);
    return at + section.length;
  }
  const at = note.heading + 1;
  if (at < note.lines.length && !note.lines[at].trim()) return at + 1;
  note.lines.splice(at, 0, '');
  return at + 1;
}

// The items written again as the blocks given, in that order. Only the lines from the first item to
// the last are replaced; a line between two items that is no item's own is kept, after them.
function rewriteItems(note, blocks) {
  if (!note.items.length) {
    const at = insertAt(note);
    const flat = blocks.flat();
    note.lines.splice(at, 0, ...flat, ...(note.lines[at] !== undefined && note.lines[at].trim() ? [''] : []));
    return;
  }
  const first = note.items[0].start;
  const last = note.items[note.items.length - 1].end;
  const own = new Set();
  for (const item of note.items) for (let at = item.start; at < item.end; at++) own.add(at);
  const strays = [];
  for (let at = first; at < last; at++) if (!own.has(at) && note.lines[at].trim()) strays.push(note.lines[at]);
  note.lines.splice(first, last - first, ...blocks.flat(), ...(strays.length ? ['', ...strays] : []));
}

const blockOf = (note, item) => note.lines.slice(item.start, item.end);

// ---- what Cogby proposes --------------------------------------------------------------------------

// A proposal for one week, made from the brain with no model: what the week before left open, what
// waits in the inbox marked P1, and what the owner promised for that week. Seven at most.
function proposeFor(brain, monday, now = new Date()) {
  const items = [];
  const covered = (title) => items.some((item) => norm(item.title) === norm(title));
  const add = (item) => { if (item.title && !covered(item.title)) items.push({ detail: '', projects: [], steps: [], ...item, status: '' }); };
  const before = open(brain, addDays(monday, -7));
  for (const item of before ? before.items : []) {
    if (!item.status) add({ title: item.title, detail: item.detail, projects: item.projects, steps: item.steps, why: 'carried over, still open' });
  }
  let waiting = [];
  try { waiting = require('./notify.cjs').forView(brain, now).waiting; } catch { waiting = []; }
  for (const entry of waiting.filter((one) => one.priority === 'high')) {
    const project = /^projects\/([\w.-]+)/i.exec(String(entry.context || '').trim());
    add({ title: entry.title.replace(/\.\s*$/, ''), projects: project ? [project[1].toLowerCase()] : [], why: `from your inbox: P1 since ${weekdayOf(entry.created) || 'it arrived'}` });
  }
  let promised = [];
  try { promised = require('./promises.cjs').list(brain, { now }); } catch { promised = []; }
  for (const promise of promised.filter((one) => one.dir === 'out' && one.due >= monday && one.due <= addDays(monday, 6))) {
    add({ title: promise.what, why: `you promised ${promise.to || 'it'} by ${weekdayOf(promise.due)}` });
  }
  return {
    week: monday, ends: addDays(monday, 4), exists: false, draft: false, proposed: true, approved: false,
    items: items.slice(0, MAX_PROPOSED).map((item, at) => shownItem({ ...item, n: at + 1 })), recap: '',
  };
}

// Next week's proposal.
const propose = (brain, now = new Date()) => proposeFor(brain, addDays(mondayOf(isoDay(now)), 7), now);

// ---- changes (each one behind the lock; the `_` ones are called with it held) -----------------------

const result = (brain, monday, did, commit, more = {}) => ({ did, plan: week(brain, monday), commit, ...more });

// The note of a week that is about to be changed. A week that has none: a coming week starts from
// Cogby's proposal, which is what the page showed for it; this week or a past one starts empty when
// something is being added, and is refused when an item of it was named.
function _ensure(brain, monday, now, forNew) {
  const note = open(brain, monday);
  if (note) return note;
  const coming = monday > mondayOf(isoDay(now));
  if (!coming && !forNew) throw new BrainError('NO_WEEK', `The week of ${monday} has no note yet.`, `Add its first priority: cogby plan add "<title>" --week ${monday}`);
  const text = coming ? newNote(monday, proposedLine(now), proposeFor(brain, monday, now).items, now) : newNote(monday, '', [], now);
  save(brain, noteRel(monday), text.split('\n'), '\n', `plan(${monday}): ${coming ? 'proposed by Cogby' : 'week started'}`);
  return open(brain, monday);
}

function _add(brain, monday, fields, now) {
  const note = _ensure(brain, monday, now, true);
  const block = renderItem({ title: fields.title, detail: fields.detail, projects: fields.projects, steps: fields.steps, why: fields.why, status: '' }, doneDay(now));
  const at = insertAt(note);
  note.lines.splice(at, 0, ...block, ...(note.lines[at] !== undefined && note.lines[at].trim() ? [''] : []));
  return saveNote(brain, monday, note, `added ${titleOf(fields.title)}`);
}

const projectList = (value) => (Array.isArray(value) ? value : String(value == null ? '' : value).split(',')).map(projectName).filter(Boolean);

function add(brain, fields = {}, options = {}) {
  const now = clock(options);
  const monday = weekOf(options.week, now);
  const title = titleOf(fields.title);
  return locked(brain, () => result(brain, monday, `Added "${title}" to the week of ${monday}`, _add(brain, monday, { ...fields, title, projects: projectList(fields.projects) }, now)));
}

// One change to one item's line.
function onItem(brain, ref, options, work) {
  const now = clock(options);
  const monday = weekOf(options.week, now);
  return locked(brain, () => {
    const note = _ensure(brain, monday, now, false);
    const item = locate(note, ref, monday);
    const { did, unchanged, after } = work(note, item, now, monday);
    const commit = unchanged ? { committed: false, why: 'nothing changed' } : saveNote(brain, monday, note, did);
    const more = after && !unchanged ? after() : {};
    return result(brain, monday, `${did} (week of ${monday})`, commit, more);
  });
}

function rename(brain, ref, title, options = {}) {
  const next = titleOf(title);
  return onItem(brain, ref, options, (note, item) => {
    if (item.title === next) return { did: `"${next}" already reads so`, unchanged: true };
    const text = note.lines[item.start];
    note.lines[item.start] = item.bold ? text.replace(/\*\*.+?\*\*/, () => boldTitle(next)) : `${item.bullet}${next}${text.slice(item.plain_end)}`;
    return { did: `Renamed "${item.title}" to "${next}"` };
  });
}

// The tail of an item's line set or taken off; every other character of the line stays.
function setTail(note, item, tail) {
  const text = note.lines[item.start].replace(/\s+$/, '');
  const had = TAIL_RE.exec(text);
  note.lines[item.start] = `${had ? text.slice(0, had.index) : text}${tail ? ` · ${tail}` : ''}`;
}

function mark(brain, ref, status, options = {}) {
  const words = { done: 'Done', '': 'Reopened', dropped: 'Not this week', moved: 'Moved to next week' }[status];
  return onItem(brain, ref, options, (note, item, now) => {
    if (item.status === status) return { did: `"${item.title}" is already ${status || 'open'}`, unchanged: true };
    setTail(note, item, tailFor(status, doneDay(now)));
    return { did: `${words}: ${item.title}` };
  });
}
const done = (brain, ref, options) => mark(brain, ref, 'done', options);
const reopen = (brain, ref, options) => mark(brain, ref, '', options);
const drop = (brain, ref, options) => mark(brain, ref, 'dropped', options);

// Moved to next week: marked so here, and added there with the reason. Next week's note is made
// from Cogby's proposal when it does not exist yet.
function defer(brain, ref, options = {}) {
  return onItem(brain, ref, options, (note, item, now, monday) => {
    if (item.status === 'moved') return { did: `"${item.title}" is already moved`, unchanged: true };
    setTail(note, item, tailFor('moved'));
    const next = addDays(monday, 7);
    return {
      did: `Moved to next week: ${item.title}`,
      after: () => {
        const there = _ensure(brain, next, now, true);
        const have = there.items.some((entry) => norm(entry.title) === norm(item.title) && !entry.status);
        const commit = have ? { committed: false, why: 'already in that week' } : _add(brain, next, { title: item.title, detail: item.detail, projects: item.projects, steps: item.steps, why: 'moved by you' }, now);
        return { next: week(brain, next), next_commit: commit };
      },
    };
  });
}

function move(brain, ref, to, options = {}) {
  const place = Number.parseInt(to, 10);
  return onItem(brain, ref, options, (note, item) => {
    if (!Number.isInteger(place) || place < 1 || place > note.items.length) throw new BrainError('BAD_PLACE', `"${to}" is not a place in this week's list.`, `It has ${note.items.length} priorities: use 1 to ${note.items.length}.`);
    if (place === item.n) return { did: `"${item.title}" is already number ${place}`, unchanged: true };
    const blocks = note.items.filter((entry) => entry !== item).map((entry) => blockOf(note, entry));
    blocks.splice(place - 1, 0, blockOf(note, item));
    rewriteItems(note, blocks);
    return { did: `Moved "${item.title}" to number ${place}` };
  });
}

const sameList = (a, b) => a.length === b.length && a.every((value, at) => value === b[at]);

// The whole list of a week as the page sends it, in its order. An item the note already holds, by
// its title, keeps what the list does not say about it (its detail, projects, steps and reason), and
// keeps its own lines untouched when nothing about it changed: so an item done before keeps the day
// it was done. Only the item lines are rewritten.
function _setWeek(brain, monday, items, options, now) {
  const list = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === 'object');
  for (const item of list) {
    titleOf(item.title);
    if (item.status !== undefined && !STATUSES.includes(item.status || '')) throw new BrainError('BAD_STATUS', `"${item.status}" is not what a priority can be.`, 'Use done, dropped, moved, or nothing for open.');
  }
  const day = doneDay(now);
  const note = open(brain, monday);
  if (!note) {
    const said = options.approved ? approvedLine(brain, now) : options.proposed ? proposedLine(now, options.note) : '';
    const fresh = list.map((item) => ({ ...item, projects: projectList(item.projects) }));
    return save(brain, noteRel(monday), newNote(monday, said, fresh, now).split('\n'), '\n', `plan(${monday}): ${options.approved ? 'approved' : options.proposed ? 'proposed by Cogby' : 'set'}, ${list.length} priorities`);
  }
  const used = new Set();
  const blocks = list.map((given) => {
    const had = note.items.find((item) => !used.has(item) && norm(item.title) === norm(given.title));
    if (!had) return renderItem({ ...given, projects: projectList(given.projects) }, day);
    used.add(had);
    const next = {
      title: titleOf(given.title), detail: given.detail === undefined ? had.detail : line(given.detail, TEXT_MAX),
      projects: given.projects === undefined ? had.projects : projectList(given.projects),
      steps: given.steps === undefined ? had.steps : (Array.isArray(given.steps) ? given.steps : []).map((step) => line(step, TEXT_MAX)).filter(Boolean),
      why: given.why === undefined ? had.why : line(given.why, TEXT_MAX), status: given.status === undefined ? had.status : given.status || '',
    };
    const same = next.title === had.title && next.detail === had.detail && sameList(next.projects, had.projects) && sameList(next.steps, had.steps) && next.why === had.why && next.status === had.status;
    return same ? blockOf(note, had) : renderItem(next, day, had.tail);
  });
  const before = note.lines.join('\n');
  rewriteItems(note, blocks);
  if (options.approved) _approveIn(brain, note, now);
  if (note.lines.join('\n') === before) return { committed: false, why: 'nothing changed' };
  return saveNote(brain, monday, note, `${options.approved ? 'approved, ' : ''}set ${list.length} priorities`);
}

function setWeek(brain, monday, items, options = {}) {
  const now = clock(options);
  const day = weekOf(monday, now);
  return locked(brain, () => result(brain, day, `Set the week of ${day}: ${(Array.isArray(items) ? items : []).length} priorities${options.approved ? ', approved' : ''}`, _setWeek(brain, day, items, options, now)));
}

// "Approved by <owner> on <today>." in place of the line that said draft or proposed; a paragraph of
// the owner's own is left, and the line goes above it. False when the note already says approved.
function _approveIn(brain, note, now) {
  if (note.approved) return false;
  const said = approvedLine(brain, now);
  if (note.said && /^(?:Draft|Proposed)\b/i.test(note.status)) note.lines.splice(note.said.start, note.said.end - note.said.start, said);
  else if (note.title !== -1) note.lines.splice(note.title + 1, 0, '', said);
  else note.lines.splice(0, 0, said, '');
  return true;
}

// Cogby's proposal written as the note of a week: its own, or the items given. An approved week is
// the owner's and is not written over unless forced.
function writeProposal(brain, items, options = {}) {
  const now = clock(options);
  const monday = weekOf(options.week === undefined ? 'next' : options.week, now);
  return locked(brain, () => {
    const note = open(brain, monday);
    if (note && note.approved && !options.force) throw new BrainError('APPROVED', `The week of ${monday} is approved: a proposal would write over it.`, 'Change it item by item with `cogby plan add|rename|drop`, or pass --force to replace it.');
    const list = Array.isArray(items) ? items.map((item) => ({ ...item, title: titleOf(item && item.title), projects: projectList(item.projects) })) : proposeFor(brain, monday, now).items;
    const commit = save(brain, noteRel(monday), newNote(monday, proposedLine(now, options.note), list.slice(0, Array.isArray(items) ? list.length : MAX_PROPOSED), now).split('\n'), '\n', `plan(${monday}): proposed by Cogby, ${list.length} priorities`);
    return result(brain, monday, `Proposed the week of ${monday}: ${list.length} priorities, not yet approved`, commit);
  });
}

// The owner's yes to a week. With `items` (the page approving a proposal as it showed it, edited or
// not), those are written first; a week with no note and no items is approved as Cogby proposes it.
function approve(brain, options = {}) {
  const now = clock(options);
  const monday = weekOf(options.week === undefined ? 'next' : options.week, now);
  return locked(brain, () => {
    if (Array.isArray(options.items)) return result(brain, monday, `Approved the week of ${monday}`, _setWeek(brain, monday, options.items, { approved: true }, now));
    let note = open(brain, monday);
    if (!note) {
      save(brain, noteRel(monday), newNote(monday, proposedLine(now), proposeFor(brain, monday, now).items, now).split('\n'), '\n', `plan(${monday}): proposed by Cogby`);
      note = open(brain, monday);
    }
    const commit = _approveIn(brain, note, now) ? saveNote(brain, monday, note, 'approved') : { committed: false, why: 'nothing changed' };
    return result(brain, monday, commit.why === 'nothing changed' ? `The week of ${monday} is already approved` : `Approved the week of ${monday}`, commit);
  });
}

// How the week went, in Cogby's words: the text under "## How it went", replaced whole.
function recap(brain, words, options = {}) {
  const now = clock(options);
  const monday = weekOf(options.week, now);
  const body = String(words == null ? '' : words).replace(/\r\n?/g, '\n').trim();
  if (!body) throw new BrainError('NO_TEXT', 'A recap needs words.', 'cogby plan recap "<how the week went>"');
  return locked(brain, () => {
    const note = _ensure(brain, monday, now, true);
    if (note.recapAt !== -1) note.lines.splice(note.recapAt + 1, note.recapEnd - note.recapAt - 1, '', ...body.split('\n'), '');
    else {
      while (note.lines.length && !note.lines[note.lines.length - 1].trim()) note.lines.pop();
      note.lines.push('', '## How it went', '', ...body.split('\n'), '');
    }
    return result(brain, monday, `Recap written for the week of ${monday}`, saveNote(brain, monday, note, 'how it went'));
  });
}

// ---- goals --------------------------------------------------------------------------------------

// The month, the quarter and the year a goal is set for, as of a day. In December the year looked at
// is the next one: this year's goals are behind by then.
function periods(now = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth();
  const quarter = Math.floor(month / 3);
  const goalYear = month === 11 ? year + 1 : year;
  return {
    month: { key: `${year}-${pad(month + 1)}`, label: `${MONTHS[month]} ${year}`, heading: 'Month' },
    quarter: { key: `${year}-Q${quarter + 1}`, label: `${MONTHS[quarter * 3]} to ${MONTHS[quarter * 3 + 2]} ${year}`, heading: 'Quarter' },
    year: { key: String(goalYear), label: String(goalYear), heading: 'Year' },
  };
}

function readGoals(brain) {
  let text = null;
  try { text = fs.readFileSync(goalsFile(brain), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const eol = text && /\r\n/.test(text) ? '\r\n' : '\n';
  return { exists: text !== null, eol, lines: text === null ? [] : text.replace(/^﻿/, '').split(/\r?\n/) };
}

// One section of the goals file: where its heading is, and each goal's line.
function goalSection(lines, period) {
  const heading = lines.findIndex((entry) => new RegExp(`^##\\s+${period.heading}\\s+${period.key}\\s*$`, 'i').test(entry));
  const items = [];
  if (heading !== -1) {
    for (let at = heading + 1; at < lines.length && !/^##\s/.test(lines[at]); at++) {
      const goal = /^[-*]\s+(.*\S)\s*$/.exec(lines[at]);
      if (goal) items.push({ at, text: goal[1] });
    }
  }
  return { heading, items };
}

function goals(brain, now = new Date()) {
  const { lines } = readGoals(brain);
  const all = periods(now);
  return Object.fromEntries(LEVELS.map((level) => [level, { key: all[level].key, label: all[level].label, items: goalSection(lines, all[level]).items.map((item) => item.text) }]));
}

function onGoals(brain, level, options, work) {
  const now = clock(options);
  const name = String(level || '').toLowerCase();
  if (!LEVELS.includes(name)) throw new BrainError('BAD_LEVEL', `"${level || ''}" is not a level of goals.`, `Use one of: ${LEVELS.join(', ')}.`);
  const period = periods(now)[name];
  return locked(brain, () => {
    const file = readGoals(brain);
    if (!file.exists) file.lines = ['# Goals', ''];
    const did = work(file.lines, period, goalSection(file.lines, period));
    const commit = save(brain, [...FOLDER, GOALS].join('/'), file.lines, file.eol, `goals: ${String(did).slice(0, 72)}`);
    return { did, level: name, goals: goals(brain, now), commit };
  });
}

const goalText = (value) => {
  const goal = line(value, TEXT_MAX);
  if (!goal) throw new BrainError('NO_TEXT', 'A goal needs words.', 'cogby plan goal add month|quarter|year "<goal>"');
  return goal;
};
function goalAt(section, n, period) {
  const item = section.items[Number.parseInt(n, 10) - 1];
  if (!item) throw new BrainError('NO_GOAL', `No goal #${n} for ${period.label}.`, `It has ${section.items.length}. \`cogby plan\` lists them.`);
  return item;
}

function addGoal(brain, level, goal, options = {}) {
  const words = goalText(goal);
  return onGoals(brain, level, options, (lines, period, section) => {
    if (section.items.length) lines.splice(section.items[section.items.length - 1].at + 1, 0, `- ${words}`);
    else if (section.heading !== -1) {
      const blank = section.heading + 1 < lines.length && !lines[section.heading + 1].trim();
      lines.splice(section.heading + (blank ? 2 : 1), 0, ...(blank ? [] : ['']), `- ${words}`);
    } else {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines.push('', `## ${period.heading} ${period.key}`, '', `- ${words}`, '');
    }
    return `Goal added for ${period.label}: ${words}`;
  });
}

function renameGoal(brain, level, n, goal, options = {}) {
  const words = goalText(goal);
  return onGoals(brain, level, options, (lines, period, section) => {
    const item = goalAt(section, n, period);
    lines[item.at] = `- ${words}`;
    return `Goal for ${period.label} now reads: ${words}`;
  });
}

// A goal taken off the list is taken out of the file; the brain's git history keeps it.
function removeGoal(brain, level, n, options = {}) {
  return onGoals(brain, level, options, (lines, period, section) => {
    const item = goalAt(section, n, period);
    lines.splice(item.at, 1);
    return `Goal removed from ${period.label}: ${item.text}`;
  });
}

// ---- what the page needs --------------------------------------------------------------------------

// This week, the next (Cogby's proposal when it has no note), the last, the goals, and every week of
// the month counted.
function forView(brain, now = new Date()) {
  const today = isoDay(now);
  const monday = mondayOf(today);
  const next = addDays(monday, 7);
  const last = week(brain, addDays(monday, -7));
  const weeks = [];
  for (let day = mondayOf(`${today.slice(0, 8)}01`); day.slice(0, 7) <= today.slice(0, 7); day = addDays(day, 7)) {
    if (day.slice(0, 7) !== today.slice(0, 7)) continue;
    const one = week(brain, day);
    weeks.push({ week: one.week, ends: one.ends, exists: one.exists, open: one.items.filter((item) => !item.status).length, done: one.items.filter((item) => item.status === 'done').length, total: one.items.length, proposed: one.proposed });
  }
  return {
    this: week(brain, monday),
    next: open(brain, next) ? week(brain, next) : proposeFor(brain, next, now),
    last: last.exists ? last : null,
    goals: goals(brain, now),
    weeks,
  };
}

// ---- text for people ------------------------------------------------------------------------------

function weekText(one) {
  const said = one.approved ? 'approved' : one.proposed ? 'proposed by Cogby, not yet approved' : one.draft ? 'draft' : one.exists ? '' : 'no note yet';
  const box = { '': '[ ]', done: '[x]', dropped: '[-]', moved: '[>]' };
  return [`Week of ${one.week} to ${one.ends}${said ? ` · ${said}` : ''}`,
    ...one.items.flatMap((item) => [`  ${item.n}. ${box[item.status]} ${item.title}${item.detail ? ` · ${item.detail}` : ''}${item.projects.length ? ` (${item.projects.join(', ')})` : ''}`,
      ...item.steps.map((step) => `       - ${step}`), ...(item.why ? [`       why: ${item.why}`] : [])]),
    ...(one.items.length ? [] : ['  no priorities']),
    ...(one.recap ? ['  How it went:', ...one.recap.split('\n').map((text) => `    ${text}`)] : [])].join('\n');
}

function text(out) {
  const commit = out.commit ? `\n  ${out.commit.committed ? `commit ${out.commit.sha}` : `not committed: ${out.commit.why}`}` : '';
  if (out.goals && !out.plan) return `${out.did}${commit}`;
  const goalLines = out.goals ? LEVELS.flatMap((level) => (out.goals[level].items.length ? [`Goals for ${out.goals[level].label}`, ...out.goals[level].items.map((goal, at) => `  ${at + 1}. ${goal}`)] : [])) : [];
  return [...(out.did ? [`${out.did}${commit}`] : []), weekText(out.plan), ...(out.next ? [weekText(out.next)] : []), ...goalLines].join('\n');
}

module.exports = {
  week, weekOf, forView, propose, proposeFor, goals, periods,
  add, rename, move, done, reopen, drop, defer, setWeek, writeProposal, approve, recap,
  addGoal, renameGoal, removeGoal, text, parseNote, FOLDER, LEVELS,
};
