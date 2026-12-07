'use strict';

// My view's own parts, from a brain to the page and back: the promises, the week's plan and what the
// week holds, the day at a glance, the apps and what was read. Nothing on the page is sample text: it
// is all read from the brain, and what the owner pressed is there again on the next build.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { cogby, json, newBrain } = require('./helpers.cjs');

// A Saturday: the week of Monday 30 November is "this week", the one of 7 December is next.
const NOW = { env: { COGBY_NOW: '2026-12-05' } };

function brain(t) {
  const box = newBrain(t);
  const base = ['--brain', box.brain];
  const run = (args) => { const out = json(box, [...args, ...base], NOW); assert.equal(out.code, 0, out.err || out.out); return out.data; };
  const file = (name, value) => { const at = path.join(box.dir, name); fs.writeFileSync(at, JSON.stringify(value)); return at; };
  const page = (more = []) => {
    const built = run(['view', '--html', ...more]);
    return JSON.parse(/<script type="application\/json" id="cogby-data">([\s\S]*?)<\/script>/.exec(fs.readFileSync(built.publish, 'utf8'))[1]);
  };
  return { box, base, run, file, page };
}

test('the page carries the promises, the week and what it holds, the glance and the apps, all from the brain', (t) => {
  const { box, run, file, page } = brain(t);
  run(['remember', 'areas/people/tomas', 'Tomas will send the Harbor estimate by 2026-12-03.', '--kind', 'commitment', '--source', 'call of 1 Dec', '--create']);
  run(['remember', 'areas/people/mira', 'Mira will review the contract by 2026-12-09.', '--kind', 'commitment', '--source', 'email of 2 Dec', '--create']);
  run(['todo', 'add', 'Send the agenda', '--due', '2026-12-08']);
  run(['todo', 'add', 'Renew the berth', '--due', '2026-12-01']);
  run(['plan', 'add', 'Close the Harbor renewal', '--detail', 'Terms agreed, signature pending.']);
  run(['plan', 'add', 'Hire the second engineer']);
  run(['plan', 'done', '2']);
  run(['notify', 'add', '--title', 'The Harbor invoice is overdue', '--priority', 'high', '--recommend', 'Send the reminder']);
  run(['apps', 'add', 'Harbor board', 'https://example.com/harbor', '--group', 'Dashboards']);

  const data = page(['--week', file('week.json', [{ title: 'Board review', start: '2026-12-08T10:00:00' }, { title: 'No date at all' }]),
    '--artifacts', file('pages.json', [{ name: 'Harbor board', url: 'https://example.com/harbor', kind: 'claude page' }, { name: 'Not a link', url: 'javascript:alert(1)' }])]);

  // Promises: who owes whom and by when, the late one marked.
  assert.deepEqual(data.promises.map((one) => [one.id, one.dir, one.who, one.what, one.due, one.late]), [
    ['areas/people/tomas#1', 'in', 'Tomas', 'Send the Harbor estimate', '2026-12-03', true],
    ['areas/people/mira#1', 'in', 'Mira', 'Review the contract', '2026-12-09', false],
  ]);
  // The week: this one from its note, the next as Cogby proposes it from what is still open and what is P1.
  assert.deepEqual(data.plan.this.items.map((one) => [one.title, one.status]), [['Close the Harbor renewal', ''], ['Hire the second engineer', 'done']]);
  assert.equal(data.plan.next.proposed, true);
  assert.deepEqual(data.plan.next.items.map((one) => [one.title, one.why]).slice(0, 2), [['Close the Harbor renewal', 'carried over, still open'], ['The Harbor invoice is overdue', data.plan.next.items[1].why]]);
  assert.match(data.plan.next.items[1].why, /^from your inbox: P1/);
  // What each week holds, Monday to Friday: the calendar's meetings, what is due, what was promised to the owner.
  assert.deepEqual(data.plan.holds.next.map((day) => day.label), ['Mon 7', 'Tue 8', 'Wed 9', 'Thu 10', 'Fri 11']);
  assert.deepEqual(data.plan.holds.next[1].items, [{ k: 'm', text: 'Board review · 10:00' }, { k: 'd', text: 'Send the agenda' }]);
  assert.deepEqual(data.plan.holds.next[2].items, [{ k: 'p', text: 'Mira: Review the contract' }]);
  assert.deepEqual(data.plan.holds.this[3].items, [{ k: 'p', text: 'Tomas: Send the Harbor estimate' }]);
  // The day at a glance: one sentence, and a line with one place to go for each thing worth a look.
  assert.match(data.glance.text, /^It is Saturday\. Three things are worth a look\.$/);
  assert.deepEqual(data.glance.lines.map((one) => [one.text, one.label, one.href]), [
    ['P1: The Harbor invoice is overdue.', 'Open it', '#/inbox'],
    ['Tomas is 2 days late on: Send the Harbor estimate.', 'Nudge Tomas', '#/inbox'],
    ['1 task is past due. The oldest: Renew the berth.', 'See tasks', '#/todos'],
  ]);
  assert.deepEqual([data.since.new_p1, data.since.missed], [1, 0]);
  // Apps: the links the owner chose, and their pages in Claude to pick from, https links only.
  assert.deepEqual(data.apps.items.map((one) => [one.name, one.url, one.group]), [['Harbor board', 'https://example.com/harbor', 'Dashboards']]);
  assert.deepEqual(data.apps.catalog, [{ name: 'Harbor board', url: 'https://example.com/harbor', kind: 'claude page', date: '' }]);
  assert.equal(page().apps.catalog, null, 'pages that were not listed are said so, not shown as none');
  assert.deepEqual(data.state, { seen: [], labels: [], labelled: {} });

  // The words a session hands over for the day replace the ones made here, when they are for today.
  const own = page(['--glance', file('glance.json', { day: '2026-12-05', at: '08:30', text: 'A calm day.', lines: [{ text: 'One thing.', label: 'Open it', href: '#/inbox' }, { text: 'A link out.', label: 'Go', href: 'https://example.com' }] })]);
  assert.deepEqual(own.glance, { at: '08:30', text: 'A calm day.', lines: [{ text: 'One thing.', label: 'Open it', href: '#/inbox' }, { text: 'A link out.', label: 'Go', href: '' }] });
  assert.match(page(['--glance', file('old.json', { day: '2026-12-04', text: 'Yesterday.' })]).glance.text, /^It is Saturday/, 'yesterday\'s words are not shown today');
  // A project's own dashboard has none of this.
  run(['log', 'projects/harbor', 'Kickoff held', '--source', 'call', '--create']);
  const built = run(['view', '--html', '--project', 'harbor']);
  const dash = JSON.parse(/<script type="application\/json" id="cogby-data">([\s\S]*?)<\/script>/.exec(fs.readFileSync(built.publish, 'utf8'))[1]);
  assert.equal(dash.promises, undefined);
  assert.equal(cogby(box, ['view', '--html', '--week', file('bad.json', { not: 'a list' }), '--brain', box.brain], NOW).code, 0, 'a week that is not a list is left out, the page is still built');
});

test('what the owner pressed on the page is there on the next build: read, tagged, a promise closed, the week set and approved', (t) => {
  const { run, file, page } = brain(t);
  run(['remember', 'areas/people/tomas', 'Tomas will send the Harbor estimate by 2026-12-03.', '--kind', 'commitment', '--source', 'call of 1 Dec', '--create']);
  run(['remember', 'areas/people/mira', 'Mira will review the contract by 2026-12-09.', '--kind', 'commitment', '--source', 'email of 2 Dec', '--create']);
  run(['plan', 'add', 'Close the Harbor renewal']);
  const before = page();
  // The documents as the page writes them to its store.
  const out = run(['view', 'apply', '--file', file('changes.json', [
    { kind: 'label-new', tag: 'Clients' },
    { kind: 'seen', key: 'promise:areas/people/mira#1' },
    { kind: 'label-put', key: 'promise:areas/people/mira#1', tag: 'Clients' },
    { kind: 'promise-done', id: 'areas/people/tomas#1' },
    { kind: 'plan-set', week: before.plan.this.week, items: [{ title: 'Close the Harbor renewal, signed', status: 'done' }, { title: 'A priority added on the page', status: '' }] },
    { kind: 'plan-approve', week: before.plan.next.week, items: [{ title: 'Onboard Mira', why: 'added by you', status: '' }] },
    { kind: 'app-add', client_id: 'page-1', name: 'Team wiki', url: 'https://example.com/wiki', app_kind: 'link', group: 'Other' },
  ])]);
  assert.deepEqual(out.applied.map((one) => one.ok), [true, true, true, true, true, true, true], JSON.stringify(out.applied));

  const after = page();
  assert.deepEqual(after.promises.map((one) => one.id), ['areas/people/mira#1'], 'a promise closed stays closed');
  assert.deepEqual(after.state, { seen: ['promise:areas/people/mira#1'], labels: ['Clients'], labelled: { 'promise:areas/people/mira#1': ['Clients'] } });
  assert.deepEqual(after.plan.this.items.map((one) => [one.title, one.status]), [['Close the Harbor renewal, signed', 'done'], ['A priority added on the page', '']]);
  assert.deepEqual([after.plan.next.approved, after.plan.next.proposed, after.plan.next.items.map((one) => one.title)], [true, false, ['Onboard Mira']]);
  assert.deepEqual(after.apps.items.map((one) => one.name), ['Team wiki']);
});

test('the page is also built in two files: the page with no information in it, and its information beside it', (t) => {
  const { run } = brain(t);
  run(['todo', 'add', 'Call the Harbor client', '--source', 'test']);
  const first = run(['view', '--html']);
  const shell = fs.readFileSync(first.shell, 'utf8');
  const slot = JSON.parse(/<script type="application\/json" id="cogby-data">([\s\S]*?)<\/script>/.exec(shell)[1]);
  assert.deepEqual(slot, { data_file: 'data.json' }, 'the page names its file and holds nothing else');
  assert.ok(!shell.includes('Call the Harbor client'), 'no information in the page itself');
  const data = JSON.parse(fs.readFileSync(first.data, 'utf8'));
  assert.ok(data.todos.some((one) => one.text === 'Call the Harbor client'), 'the information is in the file beside it');
  assert.equal(path.basename(first.data), 'data.json');
  assert.equal(first.shell_sha256, require('crypto').createHash('sha256').update(shell).digest('hex'));
  // New information changes the file, never the page.
  run(['todo', 'add', 'Send the estimate', '--source', 'test']);
  const second = run(['view', '--html']);
  assert.equal(second.shell_sha256, first.shell_sha256, 'the page is the same after a refresh');
  assert.ok(JSON.parse(fs.readFileSync(second.data, 'utf8')).todos.some((one) => one.text === 'Send the estimate'));
  // The published file keeps no folder path of this machine, as the one-file page does.
  assert.ok(data.sources.every((source) => source.path === ''));
  // Once the page is recorded as published, the build says under which sha256 the artifact serves it.
  assert.equal(first.page_on_artifact, '');
  const served = 'a'.repeat(64);
  run(['view', 'artifact', 'https://claude.ai/artifact/abc', '--page', `${first.shell_sha256}:${served}`]);
  assert.equal(run(['view', '--html']).page_on_artifact, served);
  run(['view', 'artifact', 'https://claude.ai/artifact/abc', '--page', `${'b'.repeat(64)}:${served}`]);
  assert.equal(run(['view', '--html']).page_on_artifact, '', 'another page was published: send both again');
  // A project's dashboard stays one file.
  assert.equal(first.project, undefined);
});
