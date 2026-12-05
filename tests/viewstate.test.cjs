'use strict';

// What the owner did to My view's inbox: what was seen, their labels, and which item carries which.
// Kept in one store that travels with the brain.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT, cogby, json, newBrain, git } = require('./helpers.cjs');

const STORE = '.cogby/view/store.json';
const last = (box) => git(box.brain, ['show', '--name-only', '--format=%s', 'HEAD']).split('\n').filter(Boolean);

function brain(t) {
  const box = newBrain(t);
  const base = ['--brain', box.brain];
  const run = (args, options) => { const out = json(box, [...args, ...base], options); assert.equal(out.code, 0, out.err || out.out); return out.data; };
  return { box, base, run };
}

test('seen and labels are kept, committed alone, and given to the page', (t) => {
  const { box, base, run } = brain(t);
  const promise = 'promise:areas/people/tomas#2';
  const routine = 'routine:Weekly review|2026-12-04';

  const seen = run(['view', 'seen', 'ntf-1-aaaa', promise]);
  assert.equal(seen.status, 'seen');
  assert.deepEqual(seen.view_state.seen, ['ntf-1-aaaa', promise]);
  assert.equal(last(box)[1], STORE);
  assert.equal(git(box.brain, ['status', '--porcelain', '--untracked-files=all']), '', 'the store is not ignored and nothing is left uncommitted');
  assert.equal(run(['view', 'seen', promise]).status, 'unchanged');
  assert.equal(run(['view', 'unseen', 'ntf-1-aaaa']).status, 'unseen');

  run(['view', 'label', 'add', 'Urgent']);
  // A label put on an item joins the list when it is new; names are compared without case.
  assert.equal(run(['view', 'label', 'put', routine, 'Later']).status, 'put');
  assert.equal(run(['view', 'label', 'put', promise, 'urgent']).label, 'Urgent');
  assert.equal(run(['view', 'label', 'put', promise, 'URGENT']).status, 'unchanged');
  assert.equal(json(box, ['view', 'label', 'add', 'A label that is far too long to be one', ...base]).data.error.code, 'BAD_LABEL');

  const view = require(path.join(ROOT, 'core', 'brain', 'viewstate.cjs')).forView(box.brain);
  assert.deepEqual(view, { seen: [promise], labels: ['Urgent', 'Later'], labelled: { [routine]: ['Later'], [promise]: ['Urgent'] } });
  assert.match(cogby(box, ['view', 'labels', ...base]).out, /Urgent {2}promise:areas\/people\/tomas#2/);

  assert.equal(run(['view', 'label', 'take', routine, 'later']).status, 'taken');
  // Taking a label off the list takes it off every item.
  run(['view', 'label', 'remove', 'urgent']);
  assert.deepEqual(run(['view', 'labels']).view_state, { seen: [promise], labels: ['Later'], labelled: {} });

  // The commands that were there before still answer as they did.
  assert.equal(run(['view', 'auto', 'status']).auto, true);
  assert.ok(Array.isArray(run(['view']).projects));
});

test('what is over and old is dropped on a write; a label never is', (t) => {
  const { box, run } = brain(t);
  const gone = run(['notify', 'add', '--title', 'Old question']).notification.id;
  const waits = run(['notify', 'add', '--title', 'Still waiting']).notification.id;
  run(['notify', 'dismiss', gone]);
  run(['view', 'seen', gone, waits, 'routine:Weekly review|2026-01-05'], { env: { COGBY_NOW: '2026-01-10' } });
  run(['view', 'label', 'put', gone, 'Keep']);

  // A hundred days on, the cleared notification and the old run are forgotten; the waiting one stays.
  const later = new Date(Date.now() + 100 * 86400000).toISOString().slice(0, 10);
  const after = run(['view', 'seen', 'ntf-9-zzzz'], { env: { COGBY_NOW: later } }).view_state;
  assert.deepEqual(after.seen.sort(), [waits, 'ntf-9-zzzz'].sort());
  assert.deepEqual(after.labels, ['Keep']);
  assert.deepEqual(after.labelled, {});
  assert.ok(fs.existsSync(path.join(box.brain, STORE)));
});
