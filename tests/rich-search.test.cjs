'use strict';

// Richer search (core/brain/search.cjs): a hit shows the page's newest lines, when it last moved,
// whether its summary lags, its tags and linked pages; names and themes rank above plain words;
// --since, --tag and --sort; the same through the MCP tool; the lag rule in `cogby dream`. Every
// name here is invented.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CLI, cogby, json, newBrain } = require('./helpers.cjs');

function byHand(box, rel, lines) {
  const file = path.join(box.brain, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

// Tern Harbor, its projects and its people do not exist.
function tern(t) {
  const box = newBrain(t);
  byHand(box, 'projects/dock-repairs/card.md', ['---', 'type: project', 'last-reviewed: 2026-10-01', 'tags: [harbor-works]', 'aliases: [Pier fix]', '---',
    '# dock-repairs', '', 'Repair the north dock before winter. Waiting on the timber quote.', '', '<!-- timeline -->',
    '- **2026-10-01** | call with the yard — Timber quote requested.',
    '- **2026-11-10** | email from the yard — Timber quote received: within budget.',
    '- **2026-11-26** | site visit — Crane booked for the second week of December.']);
  byHand(box, 'projects/boathouse-paint/card.md', ['---', 'type: project', 'last-reviewed: 2026-11-20', 'tags: [harbor-works]', '---',
    '# boathouse-paint', '', 'Paint the boathouse. Links to [[projects/dock-repairs/card]].', '', '<!-- timeline -->',
    '- **2026-11-21** | quote — Paint quote accepted; the work starts after the pier fix.']);
  byHand(box, 'projects/ferry-timetable/card.md', ['---', 'type: project', 'last-reviewed: 2026-11-05', '---',
    '# ferry-timetable', '', 'The winter ferry timetable. A pier fix is mentioned here and there: pier fix, pier fix.', '', '<!-- timeline -->',
    '- **2026-11-05** | draft — First draft of the timetable, with a pier fix note.']);
  assert.equal(cogby(box, ['sync', '--brain', box.brain]).code, 0);
  return box;
}

const search = (box, args, env = {}) => json(box, ['search', ...args, '--brain', box.brain], { env: { COGBY_NOW: '2026-11-30', ...env } });
const hitOf = (data, slug) => data.results.find((hit) => hit.slug === slug);

test('a hit shows its newest matching lines, the day it moved, how far its summary lags, its tags and linked pages', (t) => {
  const box = tern(t);
  const data = search(box, ['timber quote']).data;
  const dock = hitOf(data, 'projects/dock-repairs/card');
  assert.deepEqual(dock.lines.map((line) => line.date), ['2026-11-10', '2026-10-01'], 'the newest lines holding the words, newest first');
  assert.equal(dock.changed, '2026-11-26');
  assert.equal(dock.behind, 56, 'its newest line is 56 days after its last review');
  assert.deepEqual(dock.tags, ['harbor-works']);
  assert.deepEqual(dock.linked, ['projects/boathouse-paint/card']);
  if (dock.part === 'timeline') assert.match(dock.snippet, /^2026-11-10 \| Timber quote received/);
});

test('a hit found by its summary still shows where the page stands: its newest line', (t) => {
  const box = tern(t);
  const dock = hitOf(search(box, ['north dock winter']).data, 'projects/dock-repairs/card');
  assert.equal(dock.part, 'truth');
  assert.deepEqual(dock.lines.map((line) => line.date), ['2026-11-26']);
  const printed = cogby(box, ['search', 'north dock winter', '--brain', box.brain], { env: { COGBY_NOW: '2026-11-30' } }).out;
  assert.match(printed, /changed 2026-11-26 · summary 56 days behind · tags harbor-works/);
  assert.match(printed, /\n {3}2026-11-26 \| Crane booked/);
});

test('an other name and a theme rank above pages that merely hold the words', (t) => {
  const box = tern(t);
  const pier = search(box, ['pier fix']).data;
  assert.equal(pier.results[0].slug, 'projects/dock-repairs/card', 'the page called so comes first, though another page says the words more often');
  assert.equal(pier.results[0].match, 'exact-title');
  const themed = search(box, ['harbor works']).data;
  assert.deepEqual(themed.themes, ['harbor-works']);
  assert.deepEqual(themed.results.slice(0, 2).map((hit) => hit.slug).sort(), ['projects/boathouse-paint/card', 'projects/dock-repairs/card']);
  assert.ok(themed.results.slice(0, 2).every((hit) => hit.match === 'tag' && hit.tag === 'harbor-works'));
});

test('--since keeps what moved since that day, with only those lines; a bad day is refused', (t) => {
  const box = tern(t);
  const data = search(box, ['quote', '--since', '2026-11-15']).data;
  assert.deepEqual(data.results.map((hit) => hit.slug).sort(), ['projects/boathouse-paint/card', 'projects/dock-repairs/card']);
  assert.ok(hitOf(data, 'projects/dock-repairs/card').lines.every((line) => line.date >= '2026-11-15'));
  const bad = search(box, ['quote', '--since', 'last week']);
  assert.equal(bad.code, 1);
  assert.equal(bad.data.error.code, 'BAD_DATE');
});

test('--tag keeps the pages carrying it; an unknown tag is refused with the closest; --sort date puts the newest first', (t) => {
  const box = tern(t);
  const tagged = search(box, ['quote', '--tag', 'harbor-works']).data;
  assert.equal(tagged.tag, 'harbor-works');
  assert.deepEqual(tagged.results.map((hit) => hit.slug).sort(), ['projects/boathouse-paint/card', 'projects/dock-repairs/card']);
  const unknown = search(box, ['quote', '--tag', 'harbour-works']);
  assert.equal(unknown.data.error.code, 'UNKNOWN_TAG');
  assert.match(unknown.data.error.hint, /harbor-works/);
  const dated = search(box, ['pier fix', '--sort', 'date']).data;
  assert.deepEqual(dated.results.map((hit) => hit.changed), ['2026-11-26', '2026-11-21', '2026-11-05']);
});

test('the MCP search tool takes the same options and gives the same fields', (t) => {
  const box = tern(t);
  const input = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query: 'quote', tag: 'harbor-works', since: '2026-11-15', sort: 'date' } } })}\n`;
  const run = spawnSync(process.execPath, [CLI, 'serve', '--mcp'], { env: { ...box.env, CLAUDE_PROJECT_DIR: box.brain, COGBY_NOW: '2026-11-30' }, cwd: box.brain, encoding: 'utf8', input });
  const data = JSON.parse(JSON.parse(run.stdout.trim().split('\n')[0]).result.content[0].text);
  assert.deepEqual(data.results.map((hit) => hit.slug), ['projects/dock-repairs/card', 'projects/boathouse-paint/card']);
  assert.equal(data.results[0].behind, 56);
  assert.ok(Array.isArray(data.results[0].lines));
});

test('with COGBY_NO_RICH_SEARCH=1 a hit is as it was: no lines, no dates, no tags, words ranked as before', (t) => {
  const box = tern(t);
  const plain = search(box, ['timber quote'], { COGBY_NO_RICH_SEARCH: '1' }).data;
  for (const hit of plain.results) for (const field of ['lines', 'changed', 'behind', 'tags', 'linked', 'tag']) assert.equal(hit[field], undefined, `${hit.slug} has ${field}`);
  assert.equal(plain.themes, undefined);
});

test('cogby dream lists the pages whose summary lags behind their lines, unless richer search is off', (t) => {
  const box = tern(t);
  const pass = json(box, ['dream', '--brain', box.brain]).data;
  assert.deepEqual(pass.behind, [{ slug: 'projects/dock-repairs/card', reviewed: '2026-10-01', newest: '2026-11-26', days: 56 }]);
  assert.equal(json(box, ['dream', '--brain', box.brain], { env: { COGBY_NO_RICH_SEARCH: '1' } }).data.behind, undefined);
});
