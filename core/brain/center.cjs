'use strict';

// The command center page: the brain's snapshot poured into one fixed template.
//
// The look is the template's (core/templates/command-center.html); nothing here or in a session
// designs anything. `build` takes the snapshot `cogby view --json` returns, adds today's meetings
// when a session read them from a calendar, and writes the page twice inside the brain:
//   output/brain-view.html                       a whole document, to open from disk
//   .cogby/self/.gateway/command-center.html     the same page in the shape an artifact is published
//                                                in (no doctype, head or body of its own)
// The page's left bar holds Home and Inbox, then Plan, Tasks and Notes, then Projects and Apps, with My
// Cogby at its foot, and a basic view of each project (#/project/<name>), all in the one file: one snapshot, one link, one store behind it. A project's
// dashboard is a page of its own, built from the same template when the person asks for one (`build`
// with a project) and linked from the project's card and view.
// The page never writes the brain. What a person presses on it reaches a session through the
// published page's own store, written at once, or as text they copy from a file opened from disk.

const fs = require('fs');
const path = require('path');
const { BrainError, ensureIgnored } = require('./db.cjs');
const { oneLine } = require('./page.cjs');

const TEMPLATE = path.join(__dirname, '..', 'templates', 'command-center.html');
const SLOT = '__COGBY_DATA__';
const LOCAL = ['output', 'brain-view.html'];
const PUBLISHED = ['.cogby', 'self', '.gateway', 'command-center.html'];
// The same page in two files: the page with no information in it, and its information beside it.
const DATA_FILE = 'data.json';
const SHELL = ['.cogby', 'self', '.gateway', 'my-view', 'index.html'];
const DATA = ['.cogby', 'self', '.gateway', 'my-view', DATA_FILE];
const MEETINGS_MAX = 20;
const https = (value) => (typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/.test(value) ? value : '');

const line = (value, max) => oneLine(String(value == null ? '' : value)).slice(0, max);

// The clock times in a line, in minutes after midnight: "11:00 – 11:45", "9:30am-10:15am", "14h30",
// "9 – 10am". A bare hour counts only beside one that says am or pm, and takes its half of the day.
function clocks(text) {
  const found = [];
  for (const m of String(text || '').matchAll(/(\d{1,2})(?:[:.](\d{2})|(h)(\d{2})?)?\s*(?:([ap])\.?\s?m\b\.?)?/gi)) {
    const min = m[2] || m[4];
    found.push({ h: Number(m[1]), min: min ? Number(min) : 0, half: (m[5] || '').toLowerCase(), bare: !min && !m[3] && !m[5] });
  }
  const half = (found.find((one) => one.half) || {}).half || '';
  return found.filter((one) => !one.bare || half).map((one, i, all) => {
    let h = one.h;
    const own = one.half || (all[i + 1] && all[i + 1].half) || half;
    if (own === 'p' && h < 12) h += 12;
    if (own === 'a' && h === 12) h = 0;
    return h < 24 && one.min < 60 ? h * 60 + one.min : null;
  }).filter((minutes) => minutes !== null);
}

// When a meeting starts and ends, in minutes after midnight, for the day's calendar on the page. From
// `start` and `end` when the session gives them (an ISO date and time, read in this machine's time zone,
// or a clock time), otherwise from the `time` line as shown. A meeting with no end gets half an hour;
// one whose time cannot be read has none, and the page lists it apart.
function span(raw) {
  const one = (value) => {
    if (typeof value !== 'string' || !value.trim()) return null;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) { const at = new Date(value); return isNaN(at) ? null : at.getHours() * 60 + at.getMinutes(); }
    const found = clocks(value); return found.length ? found[0] : null;
  };
  let start = one(raw.start); let end = one(raw.end);
  if (start === null) { const found = clocks(raw.time); start = found.length ? found[0] : null; if (end === null && found.length > 1) end = found[1]; }
  if (start === null) return { start: null, end: null };
  // "11:00 – 1:00 PM": the start took the afternoon from the end it was written beside.
  if (end !== null && start > end && start >= 12 * 60 && start - 12 * 60 < end) start -= 12 * 60;
  if (end === null || end <= start) end = Math.min(start + 30, 24 * 60);
  return { start, end };
}

// One meeting, as a session hands it over from a calendar: text only, and a link only when it is https.
function meeting(raw, projects) {
  if (!raw || typeof raw !== 'object') return null;
  const title = line(raw.title, 160);
  const id = line(raw.id, 120).replace(/[^A-Za-z0-9_.:@-]/g, '-');
  if (!title || !id) return null;
  const url = typeof raw.url === 'string' && /^https:\/\/[^\s"'<>]+$/.test(raw.url) ? raw.url : '';
  // A meeting is about a project when its title holds the project's name.
  const about = projects.find((project) => project.name.length > 2 && title.toLowerCase().includes(project.name.toLowerCase().replace(/-/g, ' ')))
    || projects.find((project) => project.title.length > 2 && title.toLowerCase().includes(project.title.toLowerCase()));
  const last = about && about.parking_spot[0] ? about.parking_spot[0].summary : '';
  // The attendees, as a line or a list of names: the meeting's card lists each one.
  const people = Array.isArray(raw.people) ? raw.people.map((name) => line(name, 80)).filter(Boolean).join(', ') : raw.people;
  return { id, title, time: line(raw.time, 40), ...span(raw), people: line(people, 600), url, project: about ? about.title : '', project_name: about ? about.name : '', last: line(last, 160) };
}

// One open chat, as a session read it from the Claude app: text only. `state` is who has to act next:
// 'needs' (it waits for the owner), 'working' (it is running), 'finished' (it ended and was not looked at),
// anything else 'idle'. The link is Claude's own address for a session, or a claude.ai page.
const SESSIONS_MAX = 60;
const SESSION_STATES = ['needs', 'working', 'finished', 'idle'];
const SESSION_LINK = /^(claude:\/\/claude\.ai\/epitaxy\/local_[0-9a-f-]{8,64}|https:\/\/claude\.ai\/[^\s"'<>]+)$/i;
function session(raw, projects) {
  if (!raw || typeof raw !== 'object') return null;
  const title = line(raw.title, 140);
  if (!title) return null;
  const state = SESSION_STATES.includes(raw.state) ? raw.state : 'idle';
  const link = typeof raw.link === 'string' && SESSION_LINK.test(raw.link.trim()) ? raw.link.trim() : '';
  const named = line(raw.project, 80).toLowerCase();
  const about = named ? projects.find((project) => project.name.toLowerCase() === named || project.title.toLowerCase() === named) : null;
  return { id: line(raw.id, 80).replace(/[^A-Za-z0-9_.:-]/g, '-'), title, state, where: line(raw.where, 300), needs: line(raw.needs, 300), at: line(raw.at, 40), link, project: about ? about.title : line(raw.project, 80), project_name: about ? about.name : '' };
}

// A task that lives in the owner's own tool (Notion, Google Tasks, a tracker), as a session read it
// there (`options.tasks`): shown on the page with where it lives and a link to it, never copied into
// the brain. One with no words or no tool named is left out.
const TASKS_MAX = 200;
function outsideTask(raw, projects, at) {
  if (!raw || typeof raw !== 'object') return null;
  const text = line(raw.text || raw.title, 200);
  const tool = line(raw.tool, 30);
  if (!text || !tool) return null;
  const day = String(raw.due || '').slice(0, 10);
  const named = line(raw.project, 80).toLowerCase();
  const about = named ? projects.find((project) => project.name.toLowerCase() === named || project.title.toLowerCase() === named) : null;
  return {
    id: `ext:${line(raw.id, 80).replace(/[^A-Za-z0-9_.:-]/g, '-') || at}`, text, due: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '', done: raw.done === true,
    tool, link: https(typeof raw.link === 'string' ? raw.link.trim() : ''), project: about ? about.name.toLowerCase() : '',
  };
}

// The skills a brain can use: Cogby's own and the ones kept in the brain, each with its first sentence.
// One of Cogby's own that Claude is not told of (`disable-model-invocation: true`, an extra such as the
// Notion mirror, started only by typing its name) is left out: the list is what to ask for in a chat.
function skillsOf(brain) {
  const out = []; const seen = new Set();
  const from = (dir, own) => {
    let names = []; try { names = fs.readdirSync(dir); } catch (error) { return; }
    names.sort().forEach((name) => {
      if (seen.has(name)) return;
      let text = ''; try { text = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8'); } catch (error) { return; }
      const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
      if (!own && front && /^disable-model-invocation:\s*true\s*$/m.test(front[1])) return;
      const found = /^description:\s*(.+)$/m.exec(text.slice(0, 4000));
      const about = found ? found[1].trim().replace(/^["'>|-]+\s*/, '').split(/(?<=[.!?])\s/)[0] : '';
      seen.add(name); out.push({ name: line(name, 60), about: line(about, 200), own });
    });
  };
  if (brain) from(path.join(brain, '.claude', 'skills'), true);
  from(path.join(__dirname, '..', '..', '.claude', 'skills'), false);
  return out.slice(0, 80);
}

// A scheduled task's last run, as a session read it from Claude's scheduler: a link to the chat it ran in
// (Claude's own address for a session, or a claude.ai page), when it ran and its one-line summary. Text only.
const CHAT = /^(claude:\/\/claude\.ai\/epitaxy\/local_[0-9a-f-]{8,64}|https:\/\/claude\.ai\/[^\s"'<>]+)$/i;
function runOf(runs, task) {
  if (!runs || typeof runs !== 'object' || Array.isArray(runs) || !task) return null;
  const key = Object.keys(runs).find((name) => name.toLowerCase() === String(task).toLowerCase());
  const raw = key ? runs[key] : null;
  if (!raw || typeof raw !== 'object') return null;
  const link = typeof raw.link === 'string' && CHAT.test(raw.link.trim()) ? raw.link.trim() : '';
  return { link, at: line(raw.at, 40), summary: line(raw.summary, 300) };
}

// ---- what My view says in its own words, made from the brain when the page is built ----------------

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const addDays = (day, n) => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return dayOf(d); };
const weekday = (day, long) => new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { weekday: long ? 'long' : 'short' });
const count = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;
const short = (text, max = 60) => { const s = line(text, 400); return s.length > max ? `${s.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : s; };

// A meeting of the week, as a session read it from the calendar for "what the week holds": its title and
// when it starts (an ISO date and time, or a day and a clock time). Text only.
function weekMeeting(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = line(raw.title, 80);
  const start = typeof raw.start === 'string' ? raw.start.trim() : '';
  const day = /^\d{4}-\d{2}-\d{2}/.test(start) ? (/T\d{2}:\d{2}/.test(start) && !isNaN(new Date(start)) ? dayOf(new Date(start)) : start.slice(0, 10)) : String(raw.day || '').slice(0, 10);
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = span({ start: raw.start, time: raw.time }).start;
  return { day, title, at, clock: at === null ? '' : `${pad(Math.floor(at / 60))}:${pad(at % 60)}` };
}

// What a week holds, Monday to Friday: its meetings (from the calendar when a session read the week,
// today's from the day's own list, and the brain's meeting records for days gone by), what is due, and
// what was promised to the owner. A day with more than three of a kind says how many.
function holds(monday, parts) {
  const days = [];
  for (let i = 0; i < 5; i += 1) {
    const day = addDays(monday, i);
    const items = [];
    const meets = parts.meetings.filter((one) => one.day === day).sort((a, b) => (a.at === null ? 1e4 : a.at) - (b.at === null ? 1e4 : b.at));
    if (meets.length > 3) items.push({ k: 'm', text: count(meets.length, 'meeting') });
    else meets.forEach((one) => items.push({ k: 'm', text: `${short(one.title, 44)}${one.clock ? ` · ${one.clock}` : ''}` }));
    const due = parts.todos.filter((todo) => !todo.done && todo.due === day);
    if (due.length > 2) items.push({ k: 'd', text: `${due.length} tasks due` });
    else due.forEach((todo) => items.push({ k: 'd', text: short(todo.text, 44) }));
    parts.promises.filter((one) => one.dir === 'in' && one.due === day).slice(0, 3).forEach((one) => items.push({ k: 'p', text: `${one.who ? `${one.who}: ` : ''}${short(one.what, 40)}` }));
    days.push({ date: day, label: `${weekday(day)} ${Number(day.slice(8))}`, items });
  }
  return days;
}

// "Your day at a glance": one sentence and up to three lines, each with one place to go on the page.
// Made here from what the brain holds, so it is never empty and never invented; a session that read the
// day closely may hand over its own words (\`options.glance\`), kept only when they are for today.
function glance(snapshot, data, options, now) {
  const today = dayOf(now);
  const at = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const own = options.glance;
  if (own && typeof own === 'object' && line(own.text, 400) && (!own.day || String(own.day).slice(0, 10) === today)) {
    const lines = (Array.isArray(own.lines) ? own.lines : []).map((one) => ({ text: line(one && one.text, 240), label: line(one && one.label, 30), href: typeof (one && one.href) === 'string' && /^#\/[a-z]+(\/[\w%.-]+)?$/.test(one.href) ? one.href : '' })).filter((one) => one.text).slice(0, 3);
    return { at: line(own.at, 5) || at, text: line(own.text, 400), lines };
  }
  const waiting = snapshot.notifications.waiting || [];
  const p1 = waiting.filter((one) => one.priority === 'high');
  const todos = data.todos.filter((todo) => !todo.done && todo.due);
  const late = todos.filter((todo) => todo.due < today).sort((a, b) => (a.due < b.due ? -1 : 1));
  const dueToday = todos.filter((todo) => todo.due === today);
  const meets = data.meetings;
  const name = weekday(today, true);
  const first = meets && meets.length ? meets.filter((one) => one.start !== null).sort((a, b) => a.start - b.start)[0] : null;
  const day = !meets ? `It is ${name}.` : !meets.length ? `A quiet ${name}: nothing on your calendar.`
    : `${count(meets.length, 'meeting')} this ${name}${first ? `, the first at ${pad(Math.floor(first.start / 60))}:${pad(first.start % 60)}` : ''}.`;
  const lines = [];
  const owedLate = data.promises.filter((one) => one.dir === 'in' && one.late);
  const mineSoon = data.promises.filter((one) => one.dir === 'out' && one.due && one.due <= addDays(today, 2));
  if (p1.length) lines.push({ text: p1.length === 1 ? `P1: ${short(p1[0].title, 110)}.` : `${p1.length} things are P1. The oldest: ${short(p1.slice().sort((a, b) => (b.days_old || 0) - (a.days_old || 0))[0].title, 90)}.`, label: 'Open it', href: '#/inbox' });
  if (owedLate.length) { const one = owedLate[0]; lines.push({ text: `${one.who || 'Someone'} is ${count(one.days_late || 1, 'day')} late on: ${short(one.what, 90)}.`, label: one.who ? `Nudge ${short(one.who, 16)}` : 'Open it', href: '#/inbox' }); }
  if (mineSoon.length) { const one = mineSoon[0]; lines.push({ text: `You promised${one.who ? ` ${one.who}` : ''}: ${short(one.what, 90)}${one.due < today ? ', and it is late' : one.due === today ? ', due today' : `, due ${weekday(one.due, true)}`}.`, label: 'Open it', href: '#/inbox' }); }
  if (late.length) lines.push({ text: `${count(late.length, 'task is', 'tasks are')} past due. The oldest: ${short(late[0].text, 90)}.`, label: 'See tasks', href: '#/todos' });
  else if (dueToday.length) lines.push({ text: `${count(dueToday.length, 'task is', 'tasks are')} due today: ${short(dueToday[0].text, 90)}${dueToday.length > 1 ? ', and more' : ''}.`, label: 'See tasks', href: '#/todos' });
  const worth = lines.length;
  const text = `${day} ${!worth ? 'Nothing needs you right now.' : worth === 1 ? 'One thing is worth a look.' : `${worth > 3 ? 'A few' : worth === 2 ? 'Two' : 'Three'} things are worth a look.`}`;
  return { at, text, lines: lines.slice(0, 3) };
}

// A page of the owner's in Claude, as a session listed them for "+ Add an app": a name and an https
// link. Text only; anything else is left out.
const CATALOG_MAX = 300;
function catalogEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = line(raw.name || raw.title, 120);
  const url = https(typeof raw.url === 'string' ? raw.url.trim() : '');
  if (!name || !url) return null;
  const date = String(raw.date || raw.updated || '').slice(0, 10);
  return { name, url, kind: line(raw.kind, 30) || 'claude page', date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '' };
}

function pageData(snapshot, options = {}) {
  const given = options.meetings;
  if (given !== undefined && given !== null && !Array.isArray(given)) throw new BrainError('BAD_MEETINGS', 'Meetings are a list.', 'Pass a JSON array of { id, title, time, people, url }.');
  const data = basics(snapshot, options, given);
  // A project's own dashboard page shows that project only: none of what follows is on it.
  if (options.project) return data;
  const now = snapshot.generated_at ? new Date(snapshot.generated_at) : new Date();
  const today = dayOf(now);
  // The open promises: the brain's commitments, who owes whom and by when (core/brain/promises.cjs).
  data.promises = (snapshot.promises || []).map((one) => ({ id: line(one.id, 200), dir: one.dir === 'out' ? 'out' : 'in', who: line(one.who, 60), what: line(one.what, 300), due: /^\d{4}-\d{2}-\d{2}$/.test(one.due || '') ? one.due : '', source: line(one.source, 120), page: line(one.page, 200), page_title: line(one.page_title, 120), late: !!one.late, days_late: one.days_late || 0 }));
  // What the owner opened and tagged on the page, as the brain keeps it (core/brain/viewstate.cjs).
  const kept = snapshot.page_state || {};
  data.state = { seen: kept.seen || [], labels: kept.labels || [], labelled: kept.labelled || {} };
  // The links the owner keeps as Apps, and their pages in Claude to pick more from when a session
  // listed them for this page (\`options.artifacts\`): null says they were not listed.
  const apps = snapshot.apps || {};
  data.apps = { items: apps.items || [], tags: apps.tags || [], catalog: Array.isArray(options.artifacts) ? options.artifacts.map(catalogEntry).filter(Boolean).slice(0, CATALOG_MAX) : null };
  // The week's plan (core/brain/plan.cjs), and what each of its three weeks holds day by day.
  if (snapshot.plan) {
    const week = (Array.isArray(options.week) ? options.week : []).map(weekMeeting).filter(Boolean);
    const seen = new Set(week.map((one) => `${one.day}|${one.title.toLowerCase()}`));
    // Today's own meetings stand in when the week was not read; the brain's records fill the days gone by.
    const todays = (data.meetings || []).map((one) => ({ day: today, title: one.title, at: one.start, clock: one.start === null || one.start === undefined ? '' : `${pad(Math.floor(one.start / 60))}:${pad(one.start % 60)}` }));
    // A record's title often ends on its date: the day's box says the day already.
    const records = (snapshot.held || []).filter((one) => one.date < today).map((one) => ({ day: one.date, title: line(String(one.title || '').replace(/[,\s]+\d{4}-\d{2}-\d{2}\s*$/, ''), 80), at: null, clock: '' }));
    const meetings = week.slice();
    todays.concat(records).forEach((one) => { const key = `${one.day}|${one.title.toLowerCase()}`; if (!seen.has(key)) { seen.add(key); meetings.push(one); } });
    const parts = { meetings, todos: data.todos, promises: data.promises };
    const of = (one) => (one && one.week ? holds(one.week, parts) : []);
    data.plan = { ...snapshot.plan, holds: { this: of(snapshot.plan.this), next: of(snapshot.plan.next), last: of(snapshot.plan.last) } };
  } else data.plan = null;
  data.glance = glance(snapshot, data, options, now);
  // "Since yesterday": what left the inbox, what became P1, and the routines that missed their run.
  const since = snapshot.notifications.since || {};
  data.since = { cleared: since.cleared || 0, answered: Number.isInteger(options.answered) && options.answered > 0 ? Math.min(options.answered, since.cleared || 0) : 0, new_p1: since.new_p1 || 0, missed: data.routine_runs.filter((one) => one.state === 'overdue').length };
  return data;
}

// What a routine does, as a sentence: its own words when its page gives a sentence, else the skill it runs.
const does = (runs) => { const text = line(runs, 300); return !text ? '' : text.split(/s+/).length > 3 ? text : `runs its ${text.replace(/,.*/, '')}`; };

function basics(snapshot, options, given) {
  return {
    // Set on a project's own dashboard page: the folder name of the one project it shows.
    only: options.project || '',
    generated_at: snapshot.generated_at, owner: line(options.owner, 60),
    // Where the page is published, and its own id there: the prompt it hands to a chat names them.
    artifact: { url: https(snapshot.artifact || ''), slug: line(snapshot.artifact_slug, 64) },
    // Which Cogby made the page, from its plugin.json, shown as written at the page's foot.
    version: require('../lib/version.cjs').pluginVersion(),
    // How much the brain holds (`unconfirmed`: what an agent wrote that the owner has not confirmed, one
    // row of "Needs you"), whether its index is kept, and whether this page is made unasked.
    counts: snapshot.counts, index: snapshot.index, stale_after_days: snapshot.stale_after_days, auto: snapshot.auto,
    notifications: snapshot.notifications,
    // The owner's routines that are due today or late, also in "Needs you": only what the row shows.
    routines: ((snapshot.routines && snapshot.routines.due) || []).map((routine) => ({ title: routine.title, rhythm: routine.rhythm, state: routine.state, days_overdue: routine.days_overdue })),
    // Every active routine and what its last run found, for the Routines part of Today: the result is
    // shown as written, broken into lines on the page, so the owner reads it without opening anything.
    // A routine opens on the page: its last five runs, and the chat its scheduled task last ran in when a
    // session read that from Claude's scheduler (`options.runs`, keyed by the task's name).
    routine_runs: ((snapshot.routines && snapshot.routines.all) || []).map((routine) => {
      const ran = runOf(options.runs, routine.scheduled_as);
      return {
        title: line(routine.title, 80), runs: line(routine.runs, 120), rhythm: line(routine.rhythm, 60), scheduled: !!routine.scheduled, scheduled_as: line(routine.scheduled_as, 80),
        state: routine.state, days_overdue: routine.days_overdue || 0, next_due: routine.next_due || '', due_time: line(routine.due_time, 10),
        // In the routine's own words: what it does (a full sentence of its page, or the skill it runs), why
        // it exists, and what is wrong with it when something is.
        does: does(routine.runs), why: line(routine.why, 400), problem: routine.problem ? line(routine.problem.text || routine.problem, 300) : '',
        last_date: routine.last_run ? routine.last_run.date : '', last_result: routine.last_run ? line(routine.last_run.result, 700) : '',
        history: (routine.history || []).map((one) => ({ date: one.date, source: line(one.source, 160), result: line(one.result, 700) })),
        chat: ran ? ran.link : '', chat_at: ran ? ran.at : '', chat_summary: ran ? ran.summary : '',
      };
    }),
    // The owner's own to-dos and notes. On the page a tick or a new line is saved to the page's store
    // at once; a session applies it to the brain's files later.
    // A to-do opens on the page too: its details (`body`), the day it was added and where it came from.
    todos: snapshot.todos.items.map((item) => ({ id: item.id, text: item.text, body: String(item.body || '').slice(0, 4000), due: item.due, project: item.project, done: item.status === 'done', done_at: item.status === 'done' ? String(item.done_at || '').slice(11, 16) : '', added: String(item.created || '').slice(0, 10), source: line(item.source, 60), by: item.by === 'cogby' ? 'cogby' : '', plan: String(item.plan || '').slice(0, 4000) })),
    // The owner's open chats with Claude, as a session read them from the app (`options.sessions`): null
    // says none were read for this page.
    sessions: Array.isArray(options.sessions) ? options.sessions.map((raw) => session(raw, snapshot.projects)).filter(Boolean).slice(0, SESSIONS_MAX) : null,
    // The tasks the owner keeps in a tool of their own, when a session read them for this page.
    tasks: Array.isArray(options.tasks) ? options.tasks.map((raw, at) => outsideTask(raw, snapshot.projects, at)).filter(Boolean).slice(0, TASKS_MAX) : [],
    // Cogby's own skills and the brain's, by name, for My Cogby.
    skills: skillsOf(options.brain),
    // `body`: the longer text kept with a note, shown when the note is opened on the page.
    notes: snapshot.notes.map((item) => ({ id: item.id, text: item.text, body: String(item.body || '').slice(0, 4000), date: item.created.slice(0, 10), project: item.project })),
    // null says no calendar was read; an empty list says there is nothing today.
    meetings: Array.isArray(given) ? given.map((raw) => meeting(raw, snapshot.projects)).filter(Boolean).slice(0, MEETINGS_MAX) : null,
    meetings_read_at: Array.isArray(given) ? line(options.meetingsReadAt, 40) : '',
    projects: snapshot.projects.map((project) => ({
      // `name` is the project's folder name: what its dashboard's address and a meeting's `project_name` use.
      title: project.title, slug: project.slug, name: project.name, dashboard: https((snapshot.dashboards || {})[project.name.toLowerCase()]), truth: project.truth, stale: project.stale, days_since: project.days_since,
      // As the old Console showed a project: its status, the project it is part of, when it last moved and
      // the files in its folder (paths inside the folder only, never where the brain sits on this machine).
      status: project.status || '', parent: project.parent || '', updated: project.updated || '',
      files: { count: (project.files || {}).count || 0, items: ((project.files || {}).items || []).map((file) => ({ path: line(file.path, 200), size: file.size, modified: file.modified })) },
      waiting: project.waiting, parking_spot: project.parking_spot.slice(0, 1), now: project.now, next: project.next,
      commitments: project.commitments.map((fact) => ({ claim: fact.claim, source: fact.source })),
      // A line an agent wrote and the owner has not confirmed is tagged on the page (`confirmed` false).
      timeline: project.timeline.map((entry) => ({ date: entry.date, source: entry.source, summary: entry.summary, actor: entry.actor, confirmed: !!entry.confirmed })),
    })),
    recent: snapshot.recent.map((entry) => ({ date: entry.date, source: entry.source, summary: entry.summary, actor: entry.actor, confirmed: !!entry.confirmed, slug: entry.slug, title: entry.title })),
    // A folder's place on this machine names its user: the published page gets the folder's name only.
    // `builtin`: the brain itself and its day log, listed after the owner's own folders.
    sources: snapshot.sources.map((source) => ({ id: source.id, name: line(path.basename(String(source.path || '').replace(/[\\/]+$/, '')) || source.id, 80), path: options.published ? '' : source.path, mode: source.mode, files: source.files, last_sync: source.last_sync, missing: source.missing, builtin: !!source.builtin })),
  };
}

// JSON inside a script element: nothing in it may end the element or start a comment.
// The two line separators JSON allows raw and a script does not.
const SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`, 'g');
const embed = (data) => JSON.stringify(data).replace(/</g, '\\u003c').replace(SEPARATORS, (ch) => `\\u${ch.charCodeAt(0).toString(16)}`);

function render(data, published = data, title = '') {
  const escaped = String(title).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const template = fs.readFileSync(TEMPLATE, 'utf8').replace(/\r\n/g, '\n').replace(/<title>[^<]*<\/title>/, (found) => (title ? `<title>${escaped}</title>` : found));
  if (template.split(SLOT).length !== 2) throw new BrainError('BAD_TEMPLATE', 'The command center template has no single data slot.', '');
  const fill = (what) => template.replace(SLOT, () => embed(what));
  const page = fill(published);
  // The page as it is published once per design: no information in it, only the name of the file
  // beside it. A refresh then sends that file alone, and the page itself is left as it is.
  const shell = fill({ data_file: DATA_FILE });
  const whole = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n</head>\n<body>\n${fill(data)}</body>\n</html>\n`;
  return { page, whole, shell, data: JSON.stringify(published) };
}

// `page_on_artifact`: the sha256 the artifact serves this very page under, when it was published there
// and recorded (`cogby view artifact <url> --page <built>:<served>`); empty when it was not, or the page
// changed since (a new Cogby). The artifact rewrites a page a little, so the two sha256 differ.
function twoFiles(put, shell, data, published) {
  const sha = require('crypto').createHash('sha256').update(shell).digest('hex');
  return { shell: put(SHELL, shell), data: put(DATA, data), shell_sha256: sha, page_on_artifact: published && published.built === sha ? String(published.served || '') : '' };
}

function build(brain, options = {}) {
  const snapshot = require('./view.cjs').view(brain, { now: options.now });
  // With a project, the page is that project's own dashboard: its own files, its own link, no store.
  let project = null;
  if (options.project !== undefined && options.project !== null && options.project !== '') {
    const key = String(options.project).trim().toLowerCase();
    project = snapshot.projects.find((one) => one.name.toLowerCase() === key) || snapshot.projects.find((one) => one.title.toLowerCase() === key);
    if (!project) throw new BrainError('NO_PROJECT', `This brain has no project "${options.project}".`, snapshot.projects.length ? `Name one by its folder: ${snapshot.projects.map((one) => one.name).join(', ')}.` : 'It has no projects yet.');
  }
  const given = { ...options, brain, project: project ? project.name : '' };
  const { page, whole, shell, data } = render(pageData(snapshot, given), pageData(snapshot, { ...given, published: true }), project ? `${line(project.title, 60)} dashboard` : '');
  ensureIgnored(brain);   // the copy kept for publishing is this machine's, never committed
  const put = (parts, text) => { const file = path.join(brain, ...parts); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
  const name = project ? `dashboard-${project.name.replace(/[^A-Za-z0-9_.-]/g, '-')}.html` : '';
  return {
    file: put(project ? ['output', name] : LOCAL, whole), publish: put(project ? [...PUBLISHED.slice(0, -1), name] : PUBLISHED, page),
    ...(project ? { project: project.name } : {}),
    // My view in two files: `shell` is published as index.html when the artifact has none or another
    // one (compare `shell_sha256` with the artifact's own index.html), `data` as data.json at every refresh.
    ...(project ? {} : twoFiles(put, shell, data, snapshot.artifact_page)),
    generated_at: snapshot.generated_at, artifact: project ? https((snapshot.dashboards || {})[project.name.toLowerCase()]) || null : snapshot.artifact, auto: snapshot.auto,
    waiting: snapshot.notifications.count, meetings: Array.isArray(options.meetings) ? options.meetings.length : null,
    // What the published page must declare. The command center keeps its own small store, so that what
    // the owner presses on it reaches a session; a project's dashboard keeps none, and what is chosen
    // on it leaves as copied text.
    capabilities: project ? {} : { db: {} },
  };
}

module.exports = { build, render, pageData, meeting, session, skillsOf, span, embed, runOf, TEMPLATE };
