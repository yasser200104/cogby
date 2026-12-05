'use strict';

// A promise is an open commitment on a page of the brain. Read with who promised and by when; closed
// through the page it is on, where its row stays.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT, cogby, json, newBrain } = require('./helpers.cjs');

const page = require(path.join(ROOT, 'core', 'brain', 'page.cjs'));
const NOW = { env: { COGBY_NOW: '2026-12-09' } };

function brain(t) {
  const box = newBrain(t);
  const base = ['--brain', box.brain];
  const run = (args) => { const out = json(box, [...args, ...base], NOW); assert.equal(out.code, 0, out.err || out.out); return out.data; };
  fs.writeFileSync(path.join(box.brain, '.cogby', 'self', 'USER.md'), '# USER\n\n- **Who:** Mira Okafor. Runs delivery at Acme.\n');
  const promise = (slug, claim) => run(['remember', slug, claim, '--kind', 'commitment', '--source', 'call 2026-12-01', '--create']);
  const facts = (slug) => page.parsePage(`${slug}.md`, fs.readFileSync(path.join(box.brain, ...`${slug}.md`.split('/')), 'utf8'));
  return { box, base, run, promise, facts };
}

test('every open commitment is read as a promise: who, which way, what, and by when', (t) => {
  const { promise, run } = brain(t);
  promise('areas/people/tomas', 'Review the onboarding checklist');
  promise('areas/people/tomas', 'Tomas will flag at-risk projects for the operations meeting by 2026-12-07.');
  promise('areas/people/tomas', 'Mira will send Tomas the audit notes by 2026-12-15.');
  promise('projects/harbor', 'Send the revised proposal before 2026-12-11');
  promise('projects/harbor', 'Acme to confirm the budget');
  promise('projects/harbor', 'Reply to Tomas about the invoice');
  promise('projects/harbor', 'PMs and tech leads will fill a page for each project, by 2026-12-18.');

  const { promises } = run(['promises']);
  const by = Object.fromEntries(promises.map((p) => [p.id, p]));
  assert.deepEqual(promises.map((p) => p.due), ['2026-12-07', '2026-12-11', '2026-12-15', '2026-12-18', '', '', ''], 'the soonest first, the undated last');

  const late = by['areas/people/tomas#2'];
  assert.deepEqual([late.who, late.dir, late.what, late.due, late.late, late.days_late, late.page, late.row, late.source],
    ['Tomas', 'in', 'Flag at-risk projects for the operations meeting', '2026-12-07', true, 2, 'areas/people/tomas', 2, 'call 2026-12-01']);
  const mine = by['areas/people/tomas#3'];
  assert.deepEqual([mine.who, mine.dir, mine.what, mine.late, mine.days_late, mine.to], ['Mira', 'out', 'Send Tomas the audit notes', false, 0, 'Tomas']);
  // No name can be read: on a project's page it is the owner's own; on a person's page, that person's.
  assert.deepEqual([by['projects/harbor#1'].who, by['projects/harbor#1'].dir, by['projects/harbor#1'].what], ['', 'out', 'Send the revised proposal']);
  assert.deepEqual([by['areas/people/tomas#1'].who, by['areas/people/tomas#1'].dir], ['Tomas', 'in']);
  // Whoever is named and is not the owner promised it to the owner, a person the brain knows or not.
  assert.deepEqual([by['projects/harbor#2'].who, by['projects/harbor#2'].dir, by['projects/harbor#2'].what], ['Acme', 'in', 'Confirm the budget']);
  assert.deepEqual([by['projects/harbor#4'].who, by['projects/harbor#4'].dir, by['projects/harbor#4'].what], ['PMs and tech leads', 'in', 'Fill a page for each project'], 'no comma is left where the date was');
  // An instruction that opens like "<Name> to …" names nobody.
  assert.deepEqual([by['projects/harbor#3'].who, by['projects/harbor#3'].dir, by['projects/harbor#3'].what], ['', 'out', 'Reply to Tomas about the invoice']);
});

test('a promise closed stays closed, and its row stays on the page', (t) => {
  const { box, base, promise, run, facts } = brain(t);
  promise('areas/people/tomas', 'Tomas will flag at-risk projects by 2026-12-07.');
  promise('areas/people/tomas', 'Tomas will share the hiring plan by 2026-12-12.');
  promise('areas/people/tomas', 'Tomas will book the room');

  // Like `log`, it needs a source.
  assert.equal(json(box, ['promises', 'done', 'areas/people/tomas#1', ...base]).data.error.code, 'SOURCE_REQUIRED');

  const kept = run(['promises', 'done', 'areas/people/tomas#1', '--source', 'My view']);
  assert.deepEqual([kept.status, kept.promise.what, kept.commit.committed], ['kept', 'Flag at-risk projects', true]);
  const dropped = run(['promises', 'drop', 'promise:areas/people/tomas#3', '--source', 'My view']);
  assert.equal(dropped.status, 'dropped');

  assert.deepEqual(run(['promises']).promises.map((p) => p.id), ['areas/people/tomas#2'], 'the closed ones are no longer listed');
  const now = facts('areas/people/tomas');
  assert.deepEqual(now.facts.map((fact) => [fact.row, page.factStatus(fact)]), [[1, 'expired 2026-12-09'], [2, 'active'], [3, 'expired 2026-12-09']]);
  assert.match(now.facts[0].claim, /flag at-risk projects by 2026-12-07/, 'the words of the closed promise are still on the page');
  assert.deepEqual(now.timeline.map((line) => [line.date, line.source, line.summary]),
    [['2026-12-09', 'My view', 'Promise kept: Flag at-risk projects (Tomas)'], ['2026-12-09', 'My view', 'Promise dropped: Book the room (Tomas)']]);
  // Closing it twice is refused, and writes nothing.
  assert.equal(json(box, ['promises', 'done', 'areas/people/tomas#1', '--source', 'My view', ...base]).data.error.code, 'NOT_OPEN');
  assert.equal(json(box, ['promises', 'done', 'areas/people/tomas#9', '--source', 'My view', ...base]).data.error.code, 'NO_PROMISE');

  // A new date is the same promise saved again: the old row stays, superseded.
  run(['view', 'seen', 'promise:areas/people/tomas#2']);
  const moved = run(['promises', 'due', 'areas/people/tomas#2', '2026-12-19', '--source', 'My view']);
  assert.deepEqual([moved.status, moved.promise.id, moved.was], ['superseded', 'areas/people/tomas#4', 'areas/people/tomas#2']);
  const after = facts('areas/people/tomas').facts;
  assert.equal(page.factStatus(after[1]), 'superseded by #4');
  assert.equal(after[3].claim, 'Tomas will share the hiring plan by 2026-12-19.');
  const open = run(['promises']).promises;
  assert.deepEqual(open.map((p) => [p.id, p.due, p.what]), [['areas/people/tomas#4', '2026-12-19', 'Share the hiring plan']]);
  // What was marked on the old row follows the promise.
  assert.deepEqual(run(['view', 'labels']).view_state.seen, ['promise:areas/people/tomas#4']);
  assert.match(cogby(box, ['promises', ...base], NOW).out, /Promised to you\n {2}areas\/people\/tomas#4 {2}2026-12-19 {2}Tomas: Share the hiring plan/);
});
