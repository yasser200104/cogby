#!/usr/bin/env node
'use strict';

// UserPromptSubmit: the map for this ask (core/brain/map-for.cjs), put in front of the agent before
// it does anything. A handful of pages with the day each last moved and its newest lines, worded as
// pointers to read, never as the answer. Most asks get nothing: the map speaks only when the ask
// names a page, an other name or a theme, and says so when it names something the brain has not
// written down.
//
// It runs in any folder, as the session start does: in a brain, that brain's map; elsewhere, the
// default brain's (brainFor).
//
// Fast and quiet, because it runs on every message:
//   - the index is read as it is, read-only: no file is walked, no sync is started, nothing is made.
//     No index (a new brain, the index switched off) is silence;
//   - plugin-hook.cjs runs it inside its own process (`respond`), so a message pays for one Node
//     start, not two; run on its own, it reads the payload from stdin as any hook does;
//   - on any error it says nothing. What bounds its time is the hook's own timeout in plugin.json:
//     Claude Code stops it there and the message goes on without a map. A check of the time inside
//     could only come after the work, and would throw away a map already made;
//   - a page shown once in a session, with all its lines, is not shown again unless it moved since
//     (one whose lines the cap dropped may be), or it carries a line about this ask that was not shown
//     yet: what was shown is kept per session in .cogby/self/.gateway/pointers/<session>.json, this
//     machine's only;
//   - the pages the last map named are kept there too (`_on`): an ask that names nothing ("and the
//     budget?") is read against them and the pages next to them, so a chat can go on about its work
//     without naming it each time.
//
// Silent for slash commands (they carry their own instructions) and empty prompts. Off with
// COGBY_NO_MAP=1, or BRAIN_NO_POINTERS=1, the older name of the same switch.

const fs = require('fs');
const path = require('path');

const SEEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// How many shown lines a session remembers: enough for a long chat, small enough to read on every message.
const KEPT_LINES = 200;

const isOff = (env) => {
  const { off } = require('../../core/lib/switches.cjs');
  return off('COGBY_NO_MAP', env) || String(env.BRAIN_NO_POINTERS == null ? '' : env.BRAIN_NO_POINTERS).trim() === '1';
};

// The brain this session uses, found exactly as the session-start hook finds it (brain-context.cjs,
// brain.cjs findBrain): the brain the folder is in, else the one COGBY_BRAIN names, else the person's
// default brain; a private brain only from its own folder. null when there is none.
function brainFor(payload, env) {
  const cwd = env.CLAUDE_PROJECT_DIR || (payload && payload.cwd) || process.cwd();
  try { return require('../../core/brain/brain.cjs').findBrain({ cwd, env }); } catch { return null; }
}

// The index, opened to read only. null when there is none, or it is not one this Cogby reads.
function openIndex(brain) {
  const file = path.join(brain, '.cogby', 'index.db');
  if (!fs.existsSync(file)) return null;
  let local = {};
  try { local = JSON.parse(fs.readFileSync(path.join(brain, '.cogby', 'local.json'), 'utf8')) || {}; } catch { /* none: the index is on */ }
  if (local.index === false) return null;
  const { loadSqlite, SCHEMA_VERSION } = require('../../core/brain/db.cjs');
  const { DatabaseSync } = loadSqlite();
  let db;
  try { db = new DatabaseSync(file, { readOnly: true }); } catch { db = new DatabaseSync(file); }
  try {
    db.exec('PRAGMA busy_timeout = 50');
    if (db.prepare('PRAGMA user_version').get().user_version !== SCHEMA_VERSION) { db.close(); return null; }
  } catch { try { db.close(); } catch { /* closed */ } return null; }
  return db;
}

const seenFile = (brain, session) => {
  const id = String(session || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return id ? path.join(brain, '.cogby', 'self', '.gateway', 'pointers', `${id}.json`) : null;
};

function loadSeen(file) {
  if (!file) return {};
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    // An older hook kept a list of paths: nothing in it is a page shown with its day.
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

function saveSeen(file, seen) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(seen));
    const now = Date.now();
    for (const name of fs.readdirSync(path.dirname(file))) {
      const other = path.join(path.dirname(file), name);
      try { if (now - fs.statSync(other).mtimeMs > SEEN_TTL_MS) fs.rmSync(other, { force: true }); } catch { /* raced */ }
    }
  } catch { /* the map was still right; it may be shown again */ }
}

// The additionalContext for one payload, or '' for silence. Never throws.
function respond(payload, options = {}) {
  const env = options.env || process.env;
  let db = null;
  try {
    if (isOff(env)) return '';
    const prompt = String((payload && payload.prompt) || '').trim();
    if (!prompt || prompt.startsWith('/')) return '';
    const brain = options.brain || brainFor(payload, env);
    if (!brain) return '';
    db = openIndex(brain);
    if (!db) return '';
    const file = seenFile(brain, payload && payload.session_id);
    const seen = loadSeen(file);
    const { mapFor } = require('../../core/brain/map-for.cjs');
    const on = Array.isArray(seen._on) ? seen._on.filter((slug) => typeof slug === 'string') : [];
    const shownLines = Array.isArray(seen._lines) ? seen._lines : [];
    const map = mapFor(db, prompt, { brain, env, seen, seenLines: shownLines, context: on, cap: options.cap });
    if (map.silent || !map.text) return '';
    for (const entry of map.pages) if (entry.full) seen[entry.slug] = entry.changed || '';
    seen._lines = [...new Set([...shownLines, ...map.pages.flatMap((entry) => (entry.full ? entry.keys || [] : []))])].slice(-KEPT_LINES);
    if (map.seeds && map.seeds.length) seen._on = map.seeds.slice(0, 3);
    saveSeen(file, seen);
    return map.text;
  } catch { return ''; } finally { if (db) { try { db.close(); } catch { /* closed */ } } }
}

// What Claude Code reads from a UserPromptSubmit hook: the text as additionalContext.
const reply = (text) => (text ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } }) : '');

module.exports = { respond, reply };

if (require.main === module) {
  let input = '';
  const quit = setTimeout(() => process.exit(0), 3000);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    clearTimeout(quit);
    let payload = {};
    try { payload = JSON.parse(input || '{}'); } catch { process.exit(0); }
    const out = reply(respond(payload));
    if (out) process.stdout.write(out);
    process.exit(0);
  });
}
