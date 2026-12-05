'use strict';

// `cogby apps`: the links the owner chose to keep on My view's Apps page.
//
// One file, <brain>/.cogby/app-links/store.json, in the shape of the other stores
// ({ version, updated, items[] }) with one more list beside the items: `tags`, the owner's own tags
// for apps. Not under .cogby/apps/, which every brain ignores: this file travels with the brain, and
// every write to it ends in a commit of that one file, behind the lock page writes take (see
// core/brain/todo.cjs for the whole of it). Nothing here pushes.
//
// An app is a pointer: a name, an https link, and a few words to sort it by (what kind of thing it
// is, which account opens it, the group it is shown in, its tags). Nothing is read from the link.
// A link taken off the page is taken out of the file; the brain's git history keeps what it was.
//
// A file written before tags existed (items only) reads as it is: no tags, on the list or on an app.

const fs = require('fs');
const path = require('path');
const { BrainError, ensureIgnored } = require('./db.cjs');
const { oneLine } = require('./page.cjs');

const STORE = ['.cogby', 'app-links', 'store.json'];
const NAME_MAX = 80;
const WORD_MAX = 40;
const TAG_MAX = 24;

const storeFile = (brain) => path.join(brain, ...STORE);
const pad = (n) => String(n).padStart(2, '0');
// Local time, as the other stores write it: "YYYY-MM-DD HH:MM:SS".
const stamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const line = (value, max) => oneLine(String(value == null ? '' : value)).slice(0, max);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const isLink = (url) => /^https:\/\/\S+$/.test(String(url || ''));

// A tag is one line of at most 24 characters. "Finance" and "finance" are one tag: the first
// spelling written is the one kept.
function tagName(value) {
  const name = oneLine(String(value == null ? '' : value));
  if (!name) throw new BrainError('NO_TAG', 'A tag needs a name.', '');
  if (name.length > TAG_MAX) throw new BrainError('BAD_TAG', `"${name}" is too long for a tag: ${TAG_MAX} characters at most.`, 'Pick a shorter name.');
  return name;
}
const tagsOf = (list) => (Array.isArray(list) ? list.filter((tag) => typeof tag === 'string' && tag.trim()).map((tag) => oneLine(tag)) : []);

// A store that is not there yet is empty. One that is there and cannot be read is not empty: `read`
// says so (`unreadable`), a list shows nothing and passes that on, and a write goes through `load`,
// which refuses and leaves the file exactly as it is.
function read(brain) {
  const file = storeFile(brain);
  const unreadable = (why) => ({ items: [], tags: [], unreadable: { file, why } });
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (error) { return error.code === 'ENOENT' ? { items: [], tags: [], unreadable: null } : unreadable(error.message); }
  let parsed;
  try { parsed = JSON.parse(raw.replace(/^﻿/, '')); } catch (error) { return unreadable(`it is not JSON: ${error.message}`); }
  if (!parsed || !Array.isArray(parsed.items)) return unreadable('it has no "items" list');
  return { items: parsed.items.filter((item) => item && typeof item === 'object' && typeof item.id === 'string'), tags: tagsOf(parsed.tags), unreadable: null };
}

function load(brain) {
  const store = read(brain);
  if (store.unreadable) {
    throw new BrainError('STORE_UNREADABLE', `The apps store cannot be read, so nothing was written: ${store.unreadable.file} (${store.unreadable.why}).`,
      `The file is left as it is. Repair it, or move it aside to start an empty one; an earlier version may be in the brain's git history (git log -- ${STORE.join('/')}).`);
  }
  return store;
}

// The file replaced whole, then committed alone.
function save(brain, store, message) {
  const file = storeFile(brain);
  ensureIgnored(brain);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, updated: stamp(), items: store.items, tags: store.tags }, null, 2)}\n`);
    fs.renameSync(tmp, file);
  } catch (error) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left behind */ } throw error; }
  return require('./write.cjs').commitFile(brain, STORE.join('/'), message);
}

// One write, whole or not at all. `work(store)` changes the store in place and returns
// { message, ...what the caller gets back }; `message: null` means nothing changed, so nothing is
// written. It refuses by throwing, before anything is written.
function change(brain, work) {
  return require('./write.cjs').withLock(brain, () => {
    const store = load(brain);
    const { message, ...result } = work(store);
    if (!message) return { ...result, commit: { committed: false, why: 'nothing changed' } };
    return { ...result, commit: save(brain, store, message) };
  });
}

const shown = (item) => ({
  id: item.id, name: item.name || '', url: item.url || '', kind: item.kind || '', account: item.account || '', group: item.group || '',
  added: item.added || '', source: item.source || '', tags: tagsOf(item.tags),
});

// An app is named by its id, its link, or its exact name.
function find(store, ref) {
  const key = oneLine(String(ref || ''));
  const item = store.items.find((entry) => entry.id === key) || store.items.find((entry) => entry.url === key) || store.items.find((entry) => same(entry.name || '', key));
  if (!item) throw new BrainError('NO_APP', `No app "${key}".`, 'List them with `cogby apps`.');
  return item;
}

// The tag as the list spells it, joined to the list when it is new.
function listed(store, tag) {
  const name = tagName(tag);
  const have = store.tags.find((entry) => same(entry, name));
  if (!have) store.tags.push(name);
  return have || name;
}

function add(brain, fields = {}) {
  const name = line(fields.name, NAME_MAX);
  if (!name) throw new BrainError('NO_NAME', 'An app needs a name.', 'cogby apps add "<name>" <https link>');
  const url = String(fields.url == null ? '' : fields.url).trim();
  if (!isLink(url)) throw new BrainError('BAD_URL', `"${url}" is not an https link.`, 'cogby apps add "<name>" https://…');
  return change(brain, (store) => {
    // The same link twice is one app: the one already there is given back, and nothing is written.
    const have = store.items.find((entry) => entry.url === url);
    if (have) return { app: shown(have), status: 'exists', message: null };
    const base = `app-${slug(name) || 'link'}`;
    let id = base;
    for (let n = 2; store.items.some((entry) => entry.id === id); n++) id = `${base}-${n}`;
    const item = { id, name, url, kind: line(fields.kind, WORD_MAX), account: line(fields.account, WORD_MAX), group: line(fields.group, WORD_MAX), added: stamp(), source: line(fields.source, 120) || 'session' };
    store.items.push(item);
    return { app: shown(item), status: 'added', message: `app: ${name}`.slice(0, 80) };
  });
}

function remove(brain, ref) {
  return change(brain, (store) => {
    const item = find(store, ref);
    store.items.splice(store.items.indexOf(item), 1);
    return { app: shown(item), status: 'removed', message: `app removed: ${item.name}`.slice(0, 80) };
  });
}

function setGroup(brain, ref, group) {
  return change(brain, (store) => {
    const item = find(store, ref);
    const next = line(group === 'none' ? '' : group, WORD_MAX);
    if ((item.group || '') === next) return { app: shown(item), status: 'unchanged', message: null };
    item.group = next;
    return { app: shown(item), status: 'grouped', message: `app group: ${item.name}`.slice(0, 80) };
  });
}

// A tag put on an app joins the owner's list.
function tag(brain, ref, name) {
  return change(brain, (store) => {
    const item = find(store, ref);
    const before = store.tags.length;
    const spelled = listed(store, name);
    const tags = tagsOf(item.tags);
    if (tags.some((entry) => same(entry, spelled))) return { app: shown(item), tag: spelled, status: 'unchanged', message: store.tags.length > before ? `app tag: ${spelled}` : null };
    item.tags = [...tags, spelled];
    return { app: shown(item), tag: spelled, status: 'tagged', message: `app tag: ${item.name} ${spelled}`.slice(0, 80) };
  });
}

function untag(brain, ref, name) {
  return change(brain, (store) => {
    const item = find(store, ref);
    const wanted = tagName(name);
    const tags = tagsOf(item.tags);
    if (!tags.some((entry) => same(entry, wanted))) return { app: shown(item), tag: wanted, status: 'unchanged', message: null };
    item.tags = tags.filter((entry) => !same(entry, wanted));
    return { app: shown(item), tag: wanted, status: 'untagged', message: `app untag: ${item.name} ${wanted}`.slice(0, 80) };
  });
}

function addTag(brain, name) {
  return change(brain, (store) => {
    const before = store.tags.length;
    const spelled = listed(store, name);
    return { tag: spelled, tags: [...store.tags], status: store.tags.length > before ? 'added' : 'unchanged', message: store.tags.length > before ? `app tag: ${spelled}` : null };
  });
}

// A tag taken off the list is taken off every app.
function removeTag(brain, name) {
  return change(brain, (store) => {
    const wanted = tagName(name);
    const had = store.tags.some((entry) => same(entry, wanted)) || store.items.some((item) => tagsOf(item.tags).some((entry) => same(entry, wanted)));
    if (!had) return { tag: wanted, tags: [...store.tags], status: 'unchanged', message: null };
    store.tags = store.tags.filter((entry) => !same(entry, wanted));
    for (const item of store.items) if (Array.isArray(item.tags)) item.tags = tagsOf(item.tags).filter((entry) => !same(entry, wanted));
    return { tag: wanted, tags: [...store.tags], status: 'removed', message: `app tag removed: ${wanted}` };
  });
}

function list(brain) {
  const store = read(brain);
  return { apps: store.items.map(shown), tags: store.tags, ...(store.unreadable ? { unreadable: store.unreadable } : {}) };
}

// What My view's Apps page needs: the links (only real https ones, without where each ask came
// from) and the owner's tags.
function forView(brain) {
  const store = read(brain);
  return {
    items: store.items.map(shown).filter((item) => isLink(item.url)).map(({ source, ...item }) => item),
    tags: store.tags,
    ...(store.unreadable ? { unreadable: store.unreadable } : {}),
  };
}

module.exports = { add, remove, setGroup, tag, untag, addTag, removeTag, list, forView, read, storeFile, tagName, TAG_MAX };
