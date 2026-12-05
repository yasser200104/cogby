'use strict';

// The links on My view's Apps page: one store that travels with the brain, each write one commit of
// that one file, and a file written before tags existed still reads.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT, cogby, json, newBrain, git } = require('./helpers.cjs');

const STORE = '.cogby/app-links/store.json';
const last = (box) => git(box.brain, ['show', '--name-only', '--format=%s', 'HEAD']).split('\n').filter(Boolean);
const dirty = (box) => git(box.brain, ['status', '--porcelain', '--untracked-files=all']);

function brain(t) {
  const box = newBrain(t);
  const base = ['--brain', box.brain];
  const run = (args) => { const out = json(box, [...args, ...base]); assert.equal(out.code, 0, out.err || out.out); return out.data; };
  return { box, base, run };
}

test('a store written before tags existed reads as it is, and the page gets only https links without their source', (t) => {
  const { box, run } = brain(t);
  const items = [
    { id: 'app-harbor-board', name: 'Harbor board', url: 'https://example.com/harbor', kind: 'claude page', account: 'work', group: 'Delivery', added: '2026-12-01 09:00:00', source: 'chat' },
    { id: 'app-acme-sheet', name: 'Acme sheet', url: 'https://example.com/acme', kind: 'sheet', account: 'work', group: 'Delivery', added: '2026-12-01 09:01:00', source: 'chat' },
    { id: 'app-old', name: 'Old intranet', url: 'http://intranet.example', kind: '', account: '', group: '', added: '2026-12-01 09:02:00', source: 'chat' },
    { id: 'app-notes', name: 'Notes', url: 'https://example.com/notes', kind: '', account: 'personal', group: '', added: '2026-12-01 09:03:00', source: 'chat' },
  ];
  fs.mkdirSync(path.join(box.brain, '.cogby', 'app-links'), { recursive: true });
  fs.writeFileSync(path.join(box.brain, STORE), JSON.stringify({ version: 1, updated: '2026-12-01 09:03:00', items }, null, 2));

  const listed = run(['apps']);
  assert.equal(listed.apps.length, 4);
  assert.deepEqual(listed.tags, []);
  assert.deepEqual(listed.apps[0].tags, []);

  const view = require(path.join(ROOT, 'core', 'brain', 'apps.cjs')).forView(box.brain);
  assert.deepEqual(view.items.map((item) => item.id), ['app-harbor-board', 'app-acme-sheet', 'app-notes'], 'the http link is left out');
  assert.deepEqual(Object.keys(view.items[0]).sort(), ['account', 'added', 'group', 'id', 'kind', 'name', 'tags', 'url']);
  assert.deepEqual(view.tags, []);

  // The first write keeps the four and adds the tags list.
  run(['apps', 'tag', 'app-notes', 'Reading']);
  const stored = JSON.parse(fs.readFileSync(path.join(box.brain, STORE), 'utf8'));
  assert.equal(stored.items.length, 4);
  assert.deepEqual(stored.tags, ['Reading']);
});

test('add, tag, group and remove: one commit of the one file each, the same link never twice', (t) => {
  const { box, base, run } = brain(t);
  const added = run(['apps', 'add', 'Harbor board', 'https://example.com/harbor', '--kind', 'claude page', '--group', 'Delivery', '--account', 'work', '--source', 'asked in chat']);
  assert.deepEqual([added.status, added.app.id, added.app.kind, added.app.group, added.app.account], ['added', 'app-harbor-board', 'claude page', 'Delivery', 'work']);
  assert.equal(added.commit.committed, true);
  assert.deepEqual(last(box), ['app: Harbor board', STORE]);
  assert.equal(dirty(box), '', 'the store is not ignored and nothing is left uncommitted');

  // The same link again: refused politely, the one there given back, nothing written.
  const again = run(['apps', 'add', 'Another name', 'https://example.com/harbor']);
  assert.deepEqual([again.status, again.app.id, again.commit.committed], ['exists', 'app-harbor-board', false]);
  assert.match(cogby(box, ['apps', 'add', 'Another name', 'https://example.com/harbor', ...base]).out, /Already there as app-harbor-board/);
  // The same name with another link gets an id of its own.
  assert.equal(run(['apps', 'add', 'Harbor board', 'https://example.com/harbor-2']).app.id, 'app-harbor-board-2');
  assert.equal(json(box, ['apps', 'add', 'Plain', 'http://example.com', ...base]).data.error.code, 'BAD_URL');

  // A tag put on an app joins the list; names are compared without case.
  assert.equal(run(['apps', 'tag', 'app-harbor-board', 'Finance']).status, 'tagged');
  assert.equal(run(['apps', 'tag', 'app-harbor-board', 'finance']).status, 'unchanged');
  assert.equal(run(['apps', 'tag', 'app-harbor-board-2', 'FINANCE']).tag, 'Finance', 'the first spelling is kept');
  run(['apps', 'tags', 'add', 'Weekly']);
  assert.deepEqual(run(['apps']).tags, ['Finance', 'Weekly']);
  assert.equal(json(box, ['apps', 'tags', 'add', 'A tag that is far too long to be one', ...base]).data.error.code, 'BAD_TAG');

  assert.equal(run(['apps', 'untag', 'app-harbor-board-2', 'finance']).status, 'untagged');
  // Taking a tag off the list takes it off every app.
  run(['apps', 'tags', 'remove', 'Finance']);
  const after = run(['apps']);
  assert.deepEqual(after.tags, ['Weekly']);
  assert.ok(after.apps.every((app) => !app.tags.length));

  assert.equal(run(['apps', 'group', 'app-harbor-board', 'Clients']).app.group, 'Clients');
  // Removed by its link, or its exact name.
  assert.equal(run(['apps', 'remove', 'https://example.com/harbor-2']).status, 'removed');
  assert.deepEqual(last(box), ['app removed: Harbor board', STORE]);
  assert.deepEqual(run(['apps']).apps.map((app) => app.id), ['app-harbor-board']);
  assert.equal(json(box, ['apps', 'remove', 'app-nothing', ...base]).data.error.code, 'NO_APP');
  assert.equal(dirty(box), '');
});
