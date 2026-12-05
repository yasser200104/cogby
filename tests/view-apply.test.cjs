'use strict';

// What the owner pressed on My view arrives as a list of change documents. Each is applied in order
// and reported in one line; one failing never stops the others.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT, cogby, json, newBrain } = require('./helpers.cjs');

const page = require(path.join(ROOT, 'core', 'brain', 'page.cjs'));
const NOW = { env: { COGBY_NOW: '2026-12-05' } };

function brain(t) {
  const box = newBrain(t);
  const base = ['--brain', box.brain];
  const run = (args) => { const out = json(box, [...args, ...base], NOW); assert.equal(out.code, 0, out.err || out.out); return out.data; };
  const read = (rel) => fs.readFileSync(path.join(box.brain, ...rel.split('/')), 'utf8');
  const apply = (changes, more = []) => {
    const file = path.join(box.dir, 'changes.json');
    fs.writeFileSync(file, JSON.stringify(changes));
    return json(box, ['view', 'apply', '--file', file, ...more, ...base], NOW);
  };
  return { box, base, run, read, apply };
}

test('each document is applied in order and reported; one failing does not stop the others', (t) => {
  const { box, base, run, read, apply } = brain(t);
  run(['remember', 'areas/people/tomas', 'Tomas will share the hiring plan by 2026-12-12.', '--kind', 'commitment', '--source', 'call', '--create']);
  run(['remember', 'areas/people/tomas', 'Tomas will book the room by 2026-12-08.', '--kind', 'commitment', '--source', 'call']);
  const note = run(['note', 'add', 'Harbor wants a second workshop']).note.id;
  const todo = run(['todo', 'add', 'Send the agenda']).todo.id;

  const out = apply({ changes: [
    { kind: 'seen', key: 'promise:areas/people/tomas#1' },
    { kind: 'label-put', key: 'promise:areas/people/tomas#1', tag: 'Hiring' },
    { kind: 'promise-done', id: 'areas/people/tomas#2' },
    { kind: 'promise-done', id: 'areas/people/tomas#2' },
    { kind: 'promise-date', id: 'areas/people/tomas#1', due: '2026-12-19' },
    { kind: 'plan-add', week: '2026-11-30', text: 'Prepare the board update', detail: 'One page.' },
    { kind: 'plan-add', week: '2026-11-30', text: 'Call the bank' },
    // The list moved since the page was built: the item's own words find it, whatever its number.
    { kind: 'plan-done', week: '2026-11-30', n: 1, title: 'Call the bank' },
    { kind: 'plan-rename', week: '2026-11-30', n: 1, text: 'Write the board update' },
    { kind: 'plan-done', week: '2026-11-30', n: 7 },
    { kind: 'plan-approve', week: '2026-12-07', items: [{ title: 'Close the quarter', why: 'it ends on the 31st' }] },
    { kind: 'goal-add', level: 'month', text: 'Close the Harbor renewal' },
    { kind: 'note-edit', id: note, text: 'Harbor wants two more workshops', project: 'harbor' },
    { kind: 'todo-add', client_id: 'c-1', text: 'Book the venue', due: '2026-12-10' },
    { kind: 'todo-done', client_id: 'c-1' },
    { kind: 'todo-done', client_id: 'c-unknown' },
    { kind: 'todo-edit', id: todo, due: '2026-12-09' },
    { kind: 'app-add', name: 'Harbor board', url: 'https://example.com/harbor', app_kind: 'claude page', group: 'Delivery', client_id: 'a-1' },
    { kind: 'app-tag', id: 'a-1', tag: 'Weekly' },
    { kind: 'app-add', name: 'Acme sheet', url: 'https://example.com/acme' },
    { kind: 'app-remove', id: 'app-not-there', url: 'https://example.com/acme' },
    { kind: 'launch-rocket', id: 'x' },
    { text: 'no kind at all' },
  ] });
  assert.equal(out.code, 0, out.err || out.out);
  const applied = out.data.applied;
  assert.equal(applied.length, 23);
  assert.deepEqual(applied.map((entry) => entry.ok), [true, true, true, false, true, true, true, true, true, false, true, true, true, true, true, false, true, true, true, true, true, false, false]);
  assert.deepEqual([out.data.ok, out.data.failed, out.data.source], [18, 5, 'My view']);
  assert.deepEqual(applied[2], { kind: 'promise-done', ok: true, did: 'Promise kept: Book the room' });
  assert.deepEqual([applied[3].kind, applied[3].did], ['promise-done', 'Not applied']);
  assert.match(applied[3].error, /closed already/);
  assert.match(applied[9].error, /No priority #7/);
  assert.match(applied[15].error, /nothing added in this list has that id/);
  assert.match(applied[21].error, /"launch-rocket" is not a kind of change/);
  assert.match(applied[22].error, /no kind/);

  // What they wrote, each in its own home, with the page as the source.
  const tomas = page.parsePage('areas/people/tomas.md', read('areas/people/tomas.md'));
  assert.deepEqual(tomas.facts.map((fact) => page.factStatus(fact)), ['superseded by #3', 'expired 2026-12-05', 'active']);
  assert.deepEqual([tomas.facts[2].claim, tomas.facts[2].source], ['Tomas will share the hiring plan by 2026-12-19.', 'My view']);
  assert.deepEqual(tomas.timeline.map((line) => [line.source, line.summary]), [['My view', 'Promise kept: Book the room (Tomas)']]);
  assert.deepEqual(run(['view', 'labels']).view_state, { seen: ['promise:areas/people/tomas#3'], labels: ['Hiring'], labelled: { 'promise:areas/people/tomas#3': ['Hiring'] } }, 'the marks followed the promise to its new row');
  assert.equal(read('areas/weekly/2026-11-30.md'), '# Week of 2026-11-30 to 2026-12-04\n\n## Priorities\n\n- **Write the board update.** One page.\n- **Call the bank.** · done 5 Dec\n');
  assert.match(read('areas/weekly/2026-12-07.md'), /^# Week of 2026-12-07 to 2026-12-11\n\nApproved by you on 2026-12-05\.\n\n## Priorities\n\n- \*\*Close the quarter\.\*\*\n {2}- why: it ends on the 31st\n$/);
  assert.deepEqual(run(['plan']).goals.month.items, ['Close the Harbor renewal']);
  assert.deepEqual(run(['note']).notes.map((entry) => [entry.text, entry.project]), [['Harbor wants two more workshops', 'harbor']]);
  const todos = run(['todo', '--all']).todos;
  assert.deepEqual(todos.map((entry) => [entry.text, entry.status, entry.due, entry.source]).sort(), [['Book the venue', 'done', '2026-12-10', 'My view'], ['Send the agenda', 'open', '2026-12-09', 'session']]);
  const apps = run(['apps']);
  assert.deepEqual(apps.apps.map((app) => [app.id, app.kind, app.group, app.tags, app.source]), [['app-harbor-board', 'claude page', 'Delivery', ['Weekly'], 'My view']]);

  // In words, one line each, and still exit code 0 with some refused.
  const said = cogby(box, ['view', 'apply', '--file', path.join(box.dir, 'changes.json'), '--source', 'the page, again', ...base], NOW);
  assert.equal(said.code, 0);
  assert.match(said.out, /^ok {3}seen: Marked seen: promise:areas\/people\/tomas#1\n/);
  assert.match(said.out, /\nNOT {2}launch-rocket: "launch-rocket" is not a kind of change/);
  assert.match(said.out, /not applied \(source: the page, again\)\.\n$/);
});

test('a whole week sent as one list, and a file that cannot be read', (t) => {
  const { box, base, read, apply } = brain(t);
  const out = apply([
    { kind: 'plan-set', week: '2026-12-07', items: [{ title: 'Plan the offsite', projects: ['people-ops'] }, { title: 'Review the pipeline', status: 'done' }] },
    { kind: 'plan-set', week: '2026-12-07', approved: true, items: [{ title: 'Review the pipeline', status: 'done' }, { title: 'Plan the offsite' }] },
    { kind: 'plan-set', week: '2026-12-07' },
  ]);
  assert.deepEqual(out.data.applied.map((entry) => entry.ok), [true, true, false]);
  assert.equal(read('areas/weekly/2026-12-07.md'), '# Week of 2026-12-07 to 2026-12-11\n\nApproved by you on 2026-12-05.\n\n## Priorities\n\n- **Review the pipeline.** · done 5 Dec\n- **Plan the offsite.** → projects/people-ops\n');

  const bad = path.join(box.dir, 'bad.json');
  fs.writeFileSync(bad, '{ not json');
  assert.equal(json(box, ['view', 'apply', '--file', bad, ...base]).code, 1);
  assert.equal(json(box, ['view', 'apply', '--file', path.join(box.dir, 'missing.json'), ...base]).data.error.code, 'BAD_FILE');
  fs.writeFileSync(bad, '{"something": 1}');
  assert.equal(json(box, ['view', 'apply', '--file', bad, ...base]).data.error.code, 'BAD_CHANGES');
});

test('what the page reads back: a notification marked P1, what moved since yesterday, a note edited in place', (t) => {
  const { box, base, run } = brain(t);
  const first = run(['notify', 'add', '--title', 'Sign the Harbor contract', '--source', 'wrap-up']).notification;
  const second = run(['notify', 'add', '--title', 'Read the survey results']).notification;
  assert.equal(run(['notify', 'priority', first.id, 'high']).notification.priority, 'high');
  assert.equal(json(box, ['notify', 'priority', first.id, 'urgent', ...base]).data.error.code, 'BAD_PRIORITY');
  assert.equal(json(box, ['notify', 'priority', 'ntf-0-none', 'high', ...base]).data.error.code, 'NO_NOTIFICATION');
  run(['notify', 'dismiss', second.id]);

  const view = require(path.join(ROOT, 'core', 'brain', 'notify.cjs')).forView(box.brain);
  const yesterday = new Date(Date.now() - 86400000);
  const day = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
  assert.deepEqual(view.since, { from: day, cleared: 1, new_p1: 1 });
  assert.deepEqual([view.waiting[0].source, view.waiting[0].created.length, view.count], ['wrap-up', 19, 1]);

  const note = run(['note', 'add', 'Acme asked about pricing', '--body', 'On the call.']).note;
  const edited = run(['note', 'edit', note.id, '--text', 'Acme asked about the new pricing', '--project', 'projects/acme/card']).note;
  assert.deepEqual([edited.text, edited.body, edited.project], ['Acme asked about the new pricing', 'On the call.', 'acme']);
  assert.deepEqual([run(['note', 'edit', note.id, '--body', 'none', '--project', 'none']).note.body, run(['note']).notes[0].project], ['', '']);
  assert.equal(json(box, ['note', 'edit', note.id, ...base]).data.error.code, 'USAGE');
});
