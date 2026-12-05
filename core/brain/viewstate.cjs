'use strict';

// What the owner did to My view's inbox that belongs to no item's own home: which items they have
// seen, their own labels, and which item carries which label.
//
// One file, <brain>/.cogby/view/store.json:
//   { version, updated, seen: { <key>: "<when>" }, labels: [names], labelled: { <key>: [names] } }
// A key is an inbox item as the page names it: a notification's id (ntf-…), a promise
// (promise:<page>#<row>) or a routine's run (routine:<title>|<date>). The page is a snapshot and
// never reads its presses back, so they are kept here and the next build shows them.
//
// The file travels with the brain like the other stores: every write replaces it whole and ends in a
// commit of that one file, behind the lock page writes take (core/brain/todo.cjs says it all).
// On a write, what is known to be over is dropped: a notification that no longer waits and a
// routine's run, once older than 90 days. A label is never dropped that way.

const fs = require('fs');
const path = require('path');
const { BrainError, ensureIgnored } = require('./db.cjs');
const { oneLine } = require('./page.cjs');

const STORE = ['.cogby', 'view', 'store.json'];
const LABEL_MAX = 24;
const KEY_MAX = 300;
const KEEP_DAYS = 90;

const storeFile = (brain) => path.join(brain, ...STORE);
const pad = (n) => String(n).padStart(2, '0');
// Local time, as the other stores write it: "YYYY-MM-DD HH:MM:SS".
const stamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const names = (list) => (Array.isArray(list) ? list.filter((name) => typeof name === 'string' && name.trim()).map((name) => oneLine(name)) : []);
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

function keyOf(value) {
  const key = oneLine(String(value == null ? '' : value)).slice(0, KEY_MAX);
  if (!key) throw new BrainError('NO_KEY', 'Name the item: its key as the page gives it.', 'A notification\'s id (ntf-…), promise:<page>#<row>, or routine:<title>|<date>.');
  return key;
}

// A label is one line of at most 24 characters. "Urgent" and "urgent" are one label: the first
// spelling written is the one kept.
function labelName(value) {
  const name = oneLine(String(value == null ? '' : value));
  if (!name) throw new BrainError('NO_LABEL', 'A label needs a name.', '');
  if (name.length > LABEL_MAX) throw new BrainError('BAD_LABEL', `"${name}" is too long for a label: ${LABEL_MAX} characters at most.`, 'Pick a shorter name.');
  return name;
}

// A store that is not there yet is empty. One that is there and cannot be read is not empty: a write
// goes through `load`, which refuses and leaves the file exactly as it is.
function read(brain) {
  const file = storeFile(brain);
  const empty = (unreadable) => ({ seen: {}, labels: [], labelled: {}, unreadable });
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (error) { return empty(error.code === 'ENOENT' ? null : { file, why: error.message }); }
  let parsed;
  try { parsed = JSON.parse(raw.replace(/^﻿/, '')); } catch (error) { return empty({ file, why: `it is not JSON: ${error.message}` }); }
  if (!isObject(parsed)) return empty({ file, why: 'it is not an object' });
  const seen = {};
  for (const [key, when] of Object.entries(isObject(parsed.seen) ? parsed.seen : {})) if (typeof when === 'string') seen[key] = when;
  const labelled = {};
  for (const [key, list] of Object.entries(isObject(parsed.labelled) ? parsed.labelled : {})) if (names(list).length) labelled[key] = names(list);
  return { seen, labels: names(parsed.labels), labelled, unreadable: null };
}

function load(brain) {
  const store = read(brain);
  if (store.unreadable) {
    throw new BrainError('STORE_UNREADABLE', `The view store cannot be read, so nothing was written: ${store.unreadable.file} (${store.unreadable.why}).`,
      `The file is left as it is. Repair it, or move it aside to start an empty one; an earlier version may be in the brain's git history (git log -- ${STORE.join('/')}).`);
  }
  return store;
}

// What is over and old is dropped from `seen` and `labelled`. Only what can be told from the key and
// the notification store: anything else stays.
function prune(brain, store, now) {
  const limit = now.getTime() - KEEP_DAYS * 86400000;
  let waiting = null;
  const notification = (key) => {
    if (!waiting) {
      waiting = new Map();
      try { for (const item of require('./notify.cjs').read(brain).items) waiting.set(item.id, item); } catch { /* none can be told: none is dropped */ }
    }
    return waiting.get(key);
  };
  const when = (text) => new Date(String(text || '').replace(' ', 'T')).getTime();
  const over = (key, seenAt) => {
    if (/^ntf-/.test(key)) {
      const item = notification(key);
      if (!item || item.status === 'unread') return false;
      const last = Math.max(when(item.created) || 0, when(item.updated) || 0, when(seenAt) || 0);
      return last > 0 && last < limit;
    }
    const run = /^routine:.*\|(\d{4}-\d{2}-\d{2})$/.exec(key);
    return !!run && when(`${run[1]} 00:00:00`) < limit;
  };
  for (const key of Object.keys(store.seen)) if (over(key, store.seen[key])) delete store.seen[key];
  for (const key of Object.keys(store.labelled)) if (over(key, store.seen[key])) delete store.labelled[key];
}

// The file replaced whole, then committed alone.
function save(brain, store, message, now) {
  const file = storeFile(brain);
  prune(brain, store, now);
  ensureIgnored(brain);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, updated: stamp(), seen: store.seen, labels: store.labels, labelled: store.labelled }, null, 2)}\n`);
    fs.renameSync(tmp, file);
  } catch (error) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left behind */ } throw error; }
  return require('./write.cjs').commitFile(brain, STORE.join('/'), message);
}

const state = (store) => ({ seen: Object.keys(store.seen), labels: [...store.labels], labelled: Object.fromEntries(Object.entries(store.labelled).map(([key, list]) => [key, [...list]])) });

// One write, whole or not at all. `work(store)` changes the store in place and returns
// { message, ...what the caller gets back }; `message: null` means nothing changed, so nothing is
// written. It refuses by throwing, before anything is written.
function change(brain, work, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  return require('./write.cjs').withLock(brain, () => {
    const store = load(brain);
    const { message, ...result } = work(store, now);
    const commit = message ? save(brain, store, message, now) : { committed: false, why: 'nothing changed' };
    return { ...result, view_state: state(store), commit };
  });
}

function seen(brain, keys, options = {}) {
  const wanted = (Array.isArray(keys) ? keys : [keys]).map(keyOf);
  if (!wanted.length) throw new BrainError('NO_KEY', 'Name at least one item.', 'cogby view seen <key> [<key> …]');
  return change(brain, (store, now) => {
    const fresh = wanted.filter((key) => !store.seen[key]);
    for (const key of fresh) store.seen[key] = stamp(now);
    return { did: 'seen', keys: wanted, status: fresh.length ? 'seen' : 'unchanged', message: fresh.length ? `view seen: ${fresh.join(', ')}`.slice(0, 80) : null };
  }, options);
}

function unseen(brain, key, options = {}) {
  const wanted = keyOf(key);
  return change(brain, (store) => {
    if (!store.seen[wanted]) return { did: 'unseen', keys: [wanted], status: 'unchanged', message: null };
    delete store.seen[wanted];
    return { did: 'unseen', keys: [wanted], status: 'unseen', message: `view unseen: ${wanted}`.slice(0, 80) };
  }, options);
}

// The label as the list spells it, joined to the list when it is new.
function listed(store, label) {
  const name = labelName(label);
  const have = store.labels.find((entry) => same(entry, name));
  if (!have) store.labels.push(name);
  return have || name;
}

function addLabel(brain, label, options = {}) {
  return change(brain, (store) => {
    const before = store.labels.length;
    const name = listed(store, label);
    const added = store.labels.length > before;
    return { did: 'label add', label: name, status: added ? 'added' : 'unchanged', message: added ? `view label: ${name}` : null };
  }, options);
}

// A label taken off the list is taken off every item.
function removeLabel(brain, label, options = {}) {
  return change(brain, (store) => {
    const name = labelName(label);
    const had = store.labels.some((entry) => same(entry, name)) || Object.values(store.labelled).some((list) => list.some((entry) => same(entry, name)));
    if (!had) return { did: 'label remove', label: name, status: 'unchanged', message: null };
    store.labels = store.labels.filter((entry) => !same(entry, name));
    for (const key of Object.keys(store.labelled)) {
      store.labelled[key] = store.labelled[key].filter((entry) => !same(entry, name));
      if (!store.labelled[key].length) delete store.labelled[key];
    }
    return { did: 'label remove', label: name, status: 'removed', message: `view label removed: ${name}` };
  }, options);
}

// A label put on an item joins the list when it is new.
function putLabel(brain, key, label, options = {}) {
  const wanted = keyOf(key);
  return change(brain, (store) => {
    const before = store.labels.length;
    const name = listed(store, label);
    const have = store.labelled[wanted] || [];
    if (have.some((entry) => same(entry, name))) return { did: 'label put', keys: [wanted], label: name, status: 'unchanged', message: store.labels.length > before ? `view label: ${name}` : null };
    store.labelled[wanted] = [...have, name];
    return { did: 'label put', keys: [wanted], label: name, status: 'put', message: `view label put: ${name} on ${wanted}`.slice(0, 80) };
  }, options);
}

function takeLabel(brain, key, label, options = {}) {
  const wanted = keyOf(key);
  return change(brain, (store) => {
    const name = labelName(label);
    const have = store.labelled[wanted] || [];
    if (!have.some((entry) => same(entry, name))) return { did: 'label take', keys: [wanted], label: name, status: 'unchanged', message: null };
    store.labelled[wanted] = have.filter((entry) => !same(entry, name));
    if (!store.labelled[wanted].length) delete store.labelled[wanted];
    return { did: 'label take', keys: [wanted], label: name, status: 'taken', message: `view label take: ${name} off ${wanted}`.slice(0, 80) };
  }, options);
}

// An item whose key changed (a promise given a new date is a new row of its page): what was seen
// and labelled under the old key moves to the new one.
function rekey(brain, from, to, options = {}) {
  const [old, next] = [keyOf(from), keyOf(to)];
  return change(brain, (store) => {
    if (old === next || (!store.seen[old] && !store.labelled[old])) return { did: 'rekey', keys: [next], status: 'unchanged', message: null };
    if (store.seen[old]) { store.seen[next] = store.seen[old]; delete store.seen[old]; }
    if (store.labelled[old]) { store.labelled[next] = store.labelled[old]; delete store.labelled[old]; }
    return { did: 'rekey', keys: [next], status: 'moved', message: `view key: ${old} is now ${next}`.slice(0, 80) };
  }, options);
}

function labels(brain) {
  const store = read(brain);
  return { did: 'labels', view_state: state(store), ...(store.unreadable ? { unreadable: store.unreadable } : {}) };
}

// What My view needs: the keys seen, the labels, and which item carries which.
function forView(brain) {
  const store = read(brain);
  return { ...state(store), ...(store.unreadable ? { unreadable: store.unreadable } : {}) };
}

module.exports = { seen, unseen, addLabel, removeLabel, putLabel, takeLabel, rekey, labels, forView, read, storeFile, labelName, LABEL_MAX };
