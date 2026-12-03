'use strict';

// Names in text: a line that names a person or an organization is tied to their page, at write time
// (the first mention becomes [[Name]]), in the index for lines written before (links of type
// `named`), and the nightly pass lists names written again and again with no page. Every name here is
// invented.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT, cogby, json, newBrain } = require('./helpers.cjs');

function byHand(box, rel, text) {
  const file = path.join(box.brain, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const read = (box, rel) => fs.readFileSync(path.join(box.brain, ...rel.split('/')), 'utf8');

function pinecrest(t) {
  const box = newBrain(t);
  byHand(box, 'areas/people/dana-reyes.md', '---\ntype: person\n---\n# dana-reyes\n\nOperations lead at Pinecrest.\n');
  byHand(box, 'areas/people/job.md', '---\ntype: person\n---\n# job\n\nRuns the night shift.\n');
  byHand(box, 'areas/organizations/pinecrest-farms.md', '---\ntype: organization\nkind: client\n---\n# pinecrest-farms\n\nA client.\n');
  byHand(box, 'projects/kit-rollout/card.md', [
    '---', 'type: project', '---', '# kit-rollout', '', 'Put the Kit in the hands of the field crews.', '', '<!-- timeline -->',
    '- **2026-11-03** | kickoff notes — Call with Pinecrest Farms; Dana agreed the pilot', '',
  ].join('\n'));
  assert.equal(cogby(box, ['sync', '--brain', box.brain]).code, 0);
  return box;
}

test('a new line links the first mention of each person and organization, and names the ones with no page', (t) => {
  const box = pinecrest(t);
  const logged = json(box, ['log', 'projects/kit-rollout', 'Dana Reyes and Orla Brandt walked the Pinecrest Farms site; Dana signed off', '--source', 'site visit 2026-11-12', '--brain', box.brain]);
  assert.equal(logged.code, 0, logged.err);
  assert.deepEqual(logged.data.linked.sort(), ['areas/organizations/pinecrest-farms', 'areas/people/dana-reyes']);
  assert.deepEqual(logged.data.no_page, ['Orla Brandt']);
  const card = read(box, 'projects/kit-rollout/card.md');
  assert.match(card, /\[\[Dana Reyes\]\] and Orla Brandt walked the \[\[Pinecrest Farms\]\] site; Dana signed off/);
});

test('a first name that is also a word is the word at the start of a sentence', (t) => {
  const box = pinecrest(t);
  const logged = json(box, ['log', 'projects/kit-rollout', 'Job done: the recap went to Job', '--source', 'session 2026-11-12', '--brain', box.brain]);
  assert.equal(logged.code, 0, logged.err);
  assert.match(read(box, 'projects/kit-rollout/card.md'), /Job done: the recap went to \[\[Job\]\]/);
});

test('with tags and other names switched off, a line is written as given', (t) => {
  const box = pinecrest(t);
  const logged = json(box, ['log', 'projects/kit-rollout', 'Dana called', '--source', 'call 2026-11-12', '--brain', box.brain], { env: { COGBY_NO_TAGS: '1' } });
  assert.equal(logged.code, 0, logged.err);
  assert.equal(logged.data.linked, undefined);
  assert.match(read(box, 'projects/kit-rollout/card.md'), /— Dana called \[/);
});

test('a line written before linking is tied to the people it names in the index, and the file is untouched', (t) => {
  const box = pinecrest(t);
  const before = read(box, 'projects/kit-rollout/card.md');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(box.brain, '.cogby', 'index.db'));
  const named = db.prepare(`SELECT a.slug AS from_slug, b.slug AS to_slug FROM links l JOIN pages a ON a.id = l.from_page JOIN pages b ON b.id = l.to_page
    WHERE l.type = 'named' ORDER BY to_slug`).all().map((row) => `${row.from_slug} -> ${row.to_slug}`);
  assert.ok(named.includes('projects/kit-rollout/card -> areas/organizations/pinecrest-farms'), named.join('\n'));
  assert.ok(named.includes('projects/kit-rollout/card -> areas/people/dana-reyes'), named.join('\n'));
  db.close();
  assert.equal(read(box, 'projects/kit-rollout/card.md'), before);
  // A page's own count of links in is 0.4.0's: written links only.
  const got = json(box, ['get', 'areas/people/dana-reyes', '--brain', box.brain]);
  assert.equal(got.code, 0, got.err);
});

test('the nightly pass lists names written again and again with no page', (t) => {
  const box = pinecrest(t);
  for (const line of ['Asked Orla Brandt for the crew list', 'Reminded Orla Brandt about the list', 'Got the list from Orla Brandt']) {
    assert.equal(cogby(box, ['log', 'projects/kit-rollout', line, '--source', 'email from the crew lead', '--brain', box.brain]).code, 0);
  }
  const dreamt = json(box, ['dream', '--brain', box.brain]);
  assert.equal(dreamt.code, 0, dreamt.err);
  const orla = (dreamt.data.no_page || []).find((entry) => entry.name === 'Orla Brandt');
  assert.ok(orla, JSON.stringify(dreamt.data.no_page));
  assert.ok(orla.lines >= 3);
});
