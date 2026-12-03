'use strict';

// Work in motion at session start (core/brain/motion.cjs): one line per piece of work that moved in
// the last 14 days, pages sharing a theme folded into one line, newest first, at most eight, then how
// many more, under 1,000 characters; the old "Latest evidence" with COGBY_NO_WORKING_MEMORY=1. Every
// name here is invented.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { cogby, json, newBrain, hook } = require('./helpers.cjs');

const NOW = '2026-11-30';

function byHand(box, rel, lines) {
  const file = path.join(box.brain, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

const card = (name, { tags = [], reviewed = '2026-11-20', about, lines }) => ['---', 'type: project', `last-reviewed: ${reviewed}`,
  ...(tags.length ? [`tags: [${tags.join(', ')}]`] : []), '---', `# ${name}`, '', about || `Make the ${name} happen.`, '', '<!-- timeline -->', ...lines];

function brainWith(t, pages) {
  const box = newBrain(t);
  for (const [rel, lines] of Object.entries(pages)) byHand(box, rel, lines);
  assert.equal(cogby(box, ['sync', '--brain', box.brain]).code, 0);
  return box;
}

const start = (box, env = {}) => {
  const run = hook(box, 'brain-context', { session_id: 's1', hook_event_name: 'SessionStart', source: 'startup' }, { env: { COGBY_NOW: NOW, ...env } });
  assert.equal(run.code, 0, run.err);
  return run.out;
};
const block = (text) => {
  const at = text.indexOf('## Work in motion');
  if (at === -1) return '';
  const next = text.indexOf('\n## ', at + 3);
  return text.slice(at, next === -1 ? undefined : next).replace(/\n\n[\s\S]*$/, '');
};

test('one line per piece of work, pages sharing a theme folded into one, newest first, with the lag mark', (t) => {
  const box = brainWith(t, {
    'projects/glasshouse/card.md': card('glasshouse', { tags: ['spring-fair'], reviewed: '2026-10-01', about: 'Build the glasshouse for the spring fair. More words follow here.', lines: ['- **2026-11-29** | site — Frame raised.'] }),
    'projects/seed-swap/card.md': card('seed-swap', { tags: ['spring-fair'], lines: ['- **2026-11-27** | call — Stalls booked.'] }),
    'projects/bee-hotel/card.md': card('bee-hotel', { lines: ['- **2026-11-28** | build — Second wall done.'] }),
    'projects/old-shed/card.md': card('old-shed', { lines: ['- **2026-10-02** | note — Shed cleared.'] }),
    'areas/people/rosa-vane.md': ['---', 'type: person', '---', '# Rosa Vane', '', 'Runs the fair.', '', '<!-- timeline -->', '- **2026-11-29** | call — Rosa confirmed the date.'],
  });
  const lines = block(start(box)).split('\n');
  assert.equal(lines[0], '## Work in motion');
  assert.match(lines[1], /^What moved in the last 14 days, newest first\. Pointers only: read the page before answering about it\. The brain is a map you walk by your own judgment: /);
  assert.equal(lines[2], '- spring-fair · moved 2026-11-29 · projects/glasshouse (summary 59 days behind), projects/seed-swap');
  assert.equal(lines[3], '- projects/bee-hotel: Make the bee-hotel happen. · moved 2026-11-28');
  assert.equal(lines.length, 4, 'work quiet for more than 14 days, and a person, are not pieces of work');
});

test('at most eight lines, then how many more; never over its cap', (t) => {
  const pages = {};
  for (let i = 1; i <= 11; i++) {
    pages[`projects/a-fairly-long-project-name-number-${i}/card.md`] = card(`p${i}`, {
      about: `A sentence of purpose for project ${i} that runs on long enough to need cutting short somewhere.`,
      lines: [`- **2026-11-${19 + i}** | note — moved`],
    });
  }
  const box = brainWith(t, pages);
  const text = block(start(box));
  assert.ok(text.length <= 2000, `${text.length} characters`);
  const lines = text.split('\n');
  assert.match(lines.at(-1), /^- \+\d+ more that moved since 2026-11-16: `cogby search "<words>" --since 2026-11-16`; every project and area: `cogby map`$/);
  assert.ok(lines.length <= 2 + 8 + 1);
  assert.match(lines[2], /number-11: /, 'newest first');
});

test('with tags off nothing folds; with COGBY_NO_WORKING_MEMORY=1 the old block comes back exactly', (t) => {
  const box = brainWith(t, {
    'projects/glasshouse/card.md': card('glasshouse', { tags: ['spring-fair'], lines: ['- **2026-11-29** | site — Frame raised.'] }),
    'projects/seed-swap/card.md': card('seed-swap', { tags: ['spring-fair'], lines: ['- **2026-11-27** | call — Stalls booked.'] }),
  });
  const untagged = block(start(box, { COGBY_NO_TAGS: '1' }));
  assert.match(untagged, /\n- projects\/glasshouse: Make the glasshouse happen\. · moved 2026-11-29\n- projects\/seed-swap: /);
  const old = start(box, { COGBY_NO_WORKING_MEMORY: '1' });
  assert.equal(block(old), '');
  assert.match(old, /\n## Latest evidence\n- 2026-11-29 \| projects\/glasshouse\/card \| site — Frame raised\.\n- 2026-11-27 \| projects\/seed-swap\/card \| call — Stalls booked\./);
});

test('a brain where nothing moved for two weeks still says where it stopped', (t) => {
  const box = brainWith(t, { 'projects/old-shed/card.md': card('old-shed', { lines: ['- **2026-10-02** | note — Shed cleared.'] }) });
  const text = start(box);
  assert.equal(block(text), '');
  assert.match(text, /## Latest evidence\n- 2026-10-02 \| projects\/old-shed\/card \| note — Shed cleared\./);
});

test('cogby context --json carries the pieces of work', (t) => {
  const box = brainWith(t, { 'projects/bee-hotel/card.md': card('bee-hotel', { lines: ['- **2026-11-28** | build — Second wall done.'] }) });
  const data = json(box, ['context', '--brain', box.brain], { env: { COGBY_NOW: NOW } }).data;
  assert.deepEqual(data.motion, [{ name: 'projects/bee-hotel/card', theme: false, aim: 'Make the bee-hotel happen.', moved: '2026-11-28', pages: [{ slug: 'projects/bee-hotel/card', behind: null }] }]);
});
