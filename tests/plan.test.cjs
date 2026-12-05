'use strict';

// The owner's weeks: plain notes in areas/weekly, read as they were already written, and changed one
// line at a time.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT, json, cogby, newBrain, git } = require('./helpers.cjs');

const plan = require(path.join(ROOT, 'core', 'brain', 'plan.cjs'));
// A Saturday: the week is still the one of Monday 30 November.
const NOW = { env: { COGBY_NOW: '2026-12-05' } };
const THIS = 'areas/weekly/2026-11-30.md';
const NEXT = 'areas/weekly/2026-12-07.md';

const NOTE = `# Week of 2026-11-30 to 2026-12-04

Draft by Cogby on 2026-11-30, from the open projects; not yet set by Mira. Change it in chat or on the page.

## Priorities

- **Harbor call on Tuesday.** Go through the proposal before it goes to Tomas. → projects/harbor-engagement · done 3 Dec
- **Brain rollout to the team.** Start the Sales sessions. → projects/rollout, projects/sales-brain
- **Acme premium brand.** Close the website draft's open items. → projects/acme-website · not this week
- **Correct earned revenue data.** Clean the data. → projects/metrics
  - Close out October's issues.
  - Check November's data.
- Call the bank

Sources: the project cards, last week's note.
`;

function brain(t, note = NOTE) {
  const box = newBrain(t);
  const base = ['--brain', box.brain];
  const run = (args) => { const out = json(box, [...args, ...base], NOW); assert.equal(out.code, 0, out.err || out.out); return out.data; };
  fs.writeFileSync(path.join(box.brain, '.cogby', 'self', 'USER.md'), '# USER\n\n- **Who:** Mira. Runs delivery at Acme.\n');
  const file = (rel) => path.join(box.brain, ...rel.split('/'));
  const read = (rel) => fs.readFileSync(file(rel), 'utf8');
  if (note !== null) { fs.mkdirSync(path.dirname(file(THIS)), { recursive: true }); fs.writeFileSync(file(THIS), note); }
  return { box, base, run, read, file };
}

test('a note in the format brains already hold is read as it is', (t) => {
  const { run } = brain(t);
  const week = run(['plan']).plan;
  assert.deepEqual([week.week, week.ends, week.exists, week.draft, week.proposed, week.approved], ['2026-11-30', '2026-12-04', true, true, false, false]);
  assert.deepEqual(week.items.map((item) => [item.n, item.title, item.status]), [
    [1, 'Harbor call on Tuesday', 'done'], [2, 'Brain rollout to the team', ''], [3, 'Acme premium brand', 'dropped'],
    [4, 'Correct earned revenue data', ''], [5, 'Call the bank', ''],
  ]);
  assert.deepEqual(week.items[1], { n: 2, title: 'Brain rollout to the team', detail: 'Start the Sales sessions.', projects: ['rollout', 'sales-brain'], steps: [], why: '', status: '' });
  assert.deepEqual(week.items[3].steps, ['Close out October\'s issues.', 'Check November\'s data.']);
  assert.deepEqual([week.items[4].detail, week.items[4].projects], ['', []], 'a line with no project is an item too');
  assert.equal(week.recap, '');
});

test('a change rewrites the lines it must and keeps every other line', (t) => {
  const { box, run, read } = brain(t);
  const lines = NOTE.split('\n');
  const swap = (at, text) => { const copy = NOTE.split('\n'); copy[at] = text; return copy.join('\n'); };

  const done = run(['plan', 'done', '2']);
  assert.equal(done.plan.items[1].status, 'done');
  assert.equal(read(THIS), swap(7, `${NOTE.split('\n')[7]} · done 5 Dec`), 'the day is written as the notes write it');
  assert.deepEqual(git(box.brain, ['show', '--name-only', '--format=%s', 'HEAD']).split('\n').filter(Boolean), ['plan(2026-11-30): Done: Brain rollout to the team', THIS]);

  run(['plan', 'reopen', '2']);
  assert.equal(read(THIS), NOTE, 'reopened, the note is byte for byte what it was');
  run(['plan', 'drop', '5']);
  assert.equal(read(THIS), swap(12, '- Call the bank · not this week'));
  run(['plan', 'reopen', '5']);

  run(['plan', 'rename', '4', 'Fix the earned revenue data']);
  assert.equal(read(THIS), swap(9, '- **Fix the earned revenue data.** Clean the data. → projects/metrics'));
  run(['plan', 'rename', '5', 'Call the bank about the card']);
  lines[9] = '- **Fix the earned revenue data.** Clean the data. → projects/metrics';
  lines[12] = '- Call the bank about the card';
  assert.equal(read(THIS), lines.join('\n'));

  // A reason is kept under the item, apart from its steps.
  const added = run(['plan', 'add', 'Hire the intern', '--detail', 'Two interviews.', '--projects', 'hiring,projects/people-ops', '--why', 'asked on Monday']);
  assert.deepEqual(added.plan.items[5], { n: 6, title: 'Hire the intern', detail: 'Two interviews.', projects: ['hiring', 'people-ops'], steps: [], why: 'asked on Monday', status: '' });
  lines.splice(13, 0, '- **Hire the intern.** Two interviews. → projects/hiring, projects/people-ops', '  - why: asked on Monday');
  assert.equal(read(THIS), lines.join('\n'));

  // Moved up: the item goes with its steps, the lines around the list stay.
  const moved = run(['plan', 'move', '4', '1']);
  assert.deepEqual(moved.plan.items.map((item) => item.title).slice(0, 2), ['Fix the earned revenue data', 'Harbor call on Tuesday']);
  assert.deepEqual(moved.plan.items[0].steps.length, 2);
  assert.match(read(THIS), /^# Week of 2026-11-30 to 2026-12-04\n\nDraft by Cogby[^\n]*\n\n## Priorities\n\n- \*\*Fix the earned/);
  assert.match(read(THIS), /\n\nSources: the project cards, last week's note\.\n$/);

  const recap = run(['plan', 'recap', 'Two of five done.\nThe rollout slipped.']);
  assert.equal(recap.plan.recap, 'Two of five done.\nThe rollout slipped.');
  assert.match(read(THIS), /Sources: [^\n]*\n\n## How it went\n\nTwo of five done\.\nThe rollout slipped\.\n$/);
  assert.equal(run(['plan', 'recap', 'Three of five done.']).plan.recap, 'Three of five done.');
  assert.equal(git(box.brain, ['status', '--porcelain', '--untracked-files=all', '--', 'areas']), '', 'every change was committed');
});

test('defer moves an item to next week, whose note starts from Cogby\'s proposal', (t) => {
  const { box, base, run, read } = brain(t);
  run(['notify', 'add', '--title', 'Sign the Harbor contract.', '--priority', 'high']);
  run(['notify', 'add', '--title', 'Read the newsletter']);
  run(['remember', 'areas/people/tomas', 'Mira will send Tomas the audit notes by 2026-12-08.', '--kind', 'commitment', '--source', 'call', '--create']);
  run(['remember', 'areas/people/tomas', 'Tomas will share the hiring plan by 2026-12-09.', '--kind', 'commitment', '--source', 'call']);

  // What the page shows for next week before any note exists: a proposal, made with no model.
  const shown = plan.forView(box.brain, new Date('2026-12-05T12:00:00'));
  assert.deepEqual([shown.this.week, shown.next.week, shown.next.exists, shown.next.proposed, shown.last], ['2026-11-30', '2026-12-07', false, true, null]);
  const day = new Date().toLocaleDateString('en-US', { weekday: 'long' });
  assert.deepEqual(shown.next.items.map((item) => [item.title, item.why]), [
    ['Brain rollout to the team', 'carried over, still open'], ['Correct earned revenue data', 'carried over, still open'], ['Call the bank', 'carried over, still open'],
    ['Sign the Harbor contract', `from your inbox: P1 since ${day}`], ['Send Tomas the audit notes', 'you promised Tomas by Tuesday'],
  ]);
  assert.deepEqual(shown.weeks.map((week) => [week.week, week.exists]), [['2026-12-07', false], ['2026-12-14', false], ['2026-12-21', false], ['2026-12-28', false]]);
  assert.deepEqual([shown.goals.month.key, shown.goals.month.label, shown.goals.quarter.key, shown.goals.quarter.label, shown.goals.year.key],
    ['2026-12', 'December 2026', '2026-Q4', 'October to December 2026', '2027']);

  const deferred = run(['plan', 'defer', '2']);
  assert.equal(deferred.plan.items[1].status, 'moved');
  assert.match(read(THIS), /- \*\*Brain rollout to the team\.\*\* Start the Sales sessions\. → projects\/rollout, projects\/sales-brain · moved to next week\n/);
  assert.deepEqual([deferred.next.week, deferred.next.proposed, deferred.next.approved], ['2026-12-07', true, false]);
  assert.deepEqual(deferred.next.items.map((item) => [item.title, item.why]).at(-1), ['Brain rollout to the team', 'moved by you']);
  assert.equal(deferred.next.items.filter((item) => item.title === 'Brain rollout to the team').length, 1, 'moved, so not carried over as well');
  assert.match(read(NEXT), /^# Week of 2026-12-07 to 2026-12-11\n\nProposed by Cogby on 2026-12-05; not yet approved\.\n\n## Priorities\n\n- \*\*Correct earned revenue data\.\*\* Clean the data\. → projects\/metrics\n {2}- Close out October's issues\.\n {2}- Check November's data\.\n {2}- why: carried over, still open\n/);

  // Approved by the owner: only the line that said "proposed" changes.
  const before = read(NEXT);
  const approved = run(['plan', 'approve']);
  assert.deepEqual([approved.plan.week, approved.plan.approved, approved.plan.proposed], ['2026-12-07', true, false]);
  assert.equal(read(NEXT), before.replace('Proposed by Cogby on 2026-12-05; not yet approved.', 'Approved by Mira on 2026-12-05.'));
  // A proposal never writes over a week the owner approved, unless forced.
  assert.equal(json(box, ['plan', 'propose', ...base], NOW).data.error.code, 'APPROVED');
  assert.equal(read(NEXT), before.replace('Proposed by Cogby on 2026-12-05; not yet approved.', 'Approved by Mira on 2026-12-05.'));
  const items = path.join(box.dir, 'proposal.json');
  fs.writeFileSync(items, JSON.stringify({ items: [{ title: 'Close the quarter', detail: 'With finance.', projects: ['metrics'], why: 'it ends on the 31st' }], note: 'Light week.' }));
  const forced = run(['plan', 'propose', '--file', items, '--force']);
  assert.deepEqual([forced.plan.proposed, forced.plan.items.length, forced.plan.items[0].why], [true, 1, 'it ends on the 31st']);
  assert.match(read(NEXT), /Proposed by Cogby on 2026-12-05; not yet approved\. Light week\./);
  assert.match(cogby(box, ['plan', '--week', 'next', ...base], NOW).out, /^Week of 2026-12-07 to 2026-12-11 · proposed by Cogby, not yet approved\n {2}1\. \[ \] Close the quarter/);
});

test('a week set as a whole list rewrites only the item lines, and a done item keeps its day', (t) => {
  const { box, run, read } = brain(t);
  const list = path.join(box.dir, 'week.json');
  fs.writeFileSync(list, JSON.stringify({ items: [
    { title: 'Correct earned revenue data', status: 'done' },
    { title: 'Harbor call on Tuesday', status: 'done' },
    { title: 'Write the board update', detail: 'One page.', projects: ['board'] },
    { title: 'Brain rollout to the team' },
  ] }));
  const set = run(['plan', 'set', '--file', list]);
  assert.deepEqual(set.plan.items.map((item) => [item.title, item.status]), [['Correct earned revenue data', 'done'], ['Harbor call on Tuesday', 'done'], ['Write the board update', ''], ['Brain rollout to the team', '']]);
  assert.equal(read(THIS), `# Week of 2026-11-30 to 2026-12-04

Draft by Cogby on 2026-11-30, from the open projects; not yet set by Mira. Change it in chat or on the page.

## Priorities

- **Correct earned revenue data.** Clean the data. → projects/metrics · done 5 Dec
  - Close out October's issues.
  - Check November's data.
- **Harbor call on Tuesday.** Go through the proposal before it goes to Tomas. → projects/harbor-engagement · done 3 Dec
- **Write the board update.** One page. → projects/board
- **Brain rollout to the team.** Start the Sales sessions. → projects/rollout, projects/sales-brain

Sources: the project cards, last week's note.
`);
  // A week with no note is made: approved by the owner when the list says so.
  fs.writeFileSync(list, JSON.stringify({ approved: true, items: [{ title: 'Plan the offsite', why: 'you asked' }] }));
  const made = run(['plan', 'set', '--file', list, '--week', '2026-12-16']);
  assert.deepEqual([made.plan.week, made.plan.approved, made.plan.items[0].why], ['2026-12-14', true, 'you asked']);
  assert.equal(read('areas/weekly/2026-12-14.md'), '# Week of 2026-12-14 to 2026-12-18\n\nApproved by Mira on 2026-12-05.\n\n## Priorities\n\n- **Plan the offsite.**\n  - why: you asked\n');
});

test('goals are kept by month, quarter and year, in one file made with the first goal', (t) => {
  const { box, base, run, read, file } = brain(t, null);
  assert.equal(fs.existsSync(file('areas/weekly/goals.md')), false);
  assert.deepEqual(run(['plan']).plan.exists, false);
  run(['plan', 'goal', 'add', 'month', 'Close the Harbor renewal']);
  run(['plan', 'goal', 'add', 'year', 'Double the team']);
  const added = run(['plan', 'goal', 'add', 'month', 'Hire one intern']);
  assert.deepEqual(added.goals.month, { key: '2026-12', label: 'December 2026', items: ['Close the Harbor renewal', 'Hire one intern'] });
  assert.deepEqual(added.goals.year, { key: '2027', label: '2027', items: ['Double the team'] });
  assert.equal(read('areas/weekly/goals.md'), '# Goals\n\n## Month 2026-12\n\n- Close the Harbor renewal\n- Hire one intern\n\n## Year 2027\n\n- Double the team\n');
  run(['plan', 'goal', 'rename', 'month', '2', 'Hire two interns']);
  const removed = run(['plan', 'goal', 'remove', 'month', '1']);
  assert.deepEqual(removed.goals.month.items, ['Hire two interns']);
  assert.equal(json(box, ['plan', 'goal', 'remove', 'quarter', '1', ...base], NOW).data.error.code, 'NO_GOAL');
  assert.equal(json(box, ['plan', 'done', '1', ...base], NOW).data.error.code, 'NO_WEEK', 'an item of a week with no note cannot be named');
});
