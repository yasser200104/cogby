'use strict';

// Recall: is the agent put in front of the right pages, with the line that matters, before it does
// anything? Scored by the eval's own "found" scorer (evals/found.cjs) on an invented brain
// (recall-cases.json), so this suite and the evals on a real brain measure the same thing.
//
// The first three cases fail on 0.4.0, which is why they are written: the session start lists the
// newest lines of the whole brain, which a busier project fills, and nothing is said per message. The
// memory-map work makes them pass: the theme across the three pages and the map per message (the first
// two), and a search hit that shows the page's newest line (the third). The fourth, a question the
// brain cannot answer, must stay silent all along.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { newBrain, cogby } = require('./helpers.cjs');
const lib = require('../evals/lib.cjs');
const { scoreCase, declared } = require('../evals/found.cjs');

const FIXTURE = require('./recall-cases.json');
const CASES = Object.fromEntries(lib.normalCases(FIXTURE).map((c) => [c.kind, c]));

// One invented brain for the whole file: written once, indexed, then only read.
let shared = null;
function fixture() {
  if (shared) return shared;
  const box = newBrain(); // removed by the test.after below, not by the first test that made it
  for (const [rel, lines] of Object.entries(FIXTURE.pages)) {
    const file = path.join(box.brain, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
  }
  const synced = cogby(box, ['sync', '--brain', box.brain]);
  if (synced.code !== 0) throw new Error(`sync failed: ${synced.err || synced.out}`);
  const env = lib.evalEnv({ base: box.env, configDir: box.env.COGBY_CONFIG_DIR, config: 'all-on', now: FIXTURE.now });
  shared = { box, env, known: lib.knownPages(box.brain) };
  return shared;
}

test.after(() => { if (shared) fs.rmSync(shared.box.dir, { recursive: true, force: true, maxRetries: 5 }); });

function found(t, testCase) {
  const { box, env, known } = fixture();
  return scoreCase(testCase, { brain: box.brain, env, known, starts: declared('SessionStart'), messages: declared('UserPromptSubmit'), prefix: 'recall-test' });
}

const said = (part) => `named ${part.pages.join(', ') || 'none of them'}; lines shown for ${part.lines.join(', ') || 'none'}; other pages: ${part.noise_pages.join(', ') || 'none'}`;

test('the scorer reads page names in every spelling, and only the date a line opens with', () => {
  const known = new Map([['projects/acme', 'projects/acme/card'], ['areas/people/sam', 'areas/people/sam']]);
  const brain = path.join(require('os').tmpdir(), 'Some Brain');
  const text = [
    '- 2026-11-29 | projects/acme/card | session 1234 2026-11-01 — kickoff',
    `Read ${path.join(brain, 'areas', 'people', 'sam.md')} first.`,
    '- 2026-11-30 | areas/people/sam | met on 2026-11-28 — notes',
    'projects/acme · Timeline · … **2026-11-15** | call — scope agreed',
  ].join('\n');
  const testCase = {
    must_pages: ['projects/acme/card', 'areas/people/sam'], must_line_dates: { 'projects/acme': ['2026-11-15'], 'areas/people/sam': ['2026-11-28'] },
    must_lines: { 'projects/acme': [{ date: '2026-11-15', words: lib.wordsIn('call — scope agreed') }], 'areas/people/sam': [{ date: '2026-11-28', words: lib.wordsIn('notes') }] },
  };
  const scored = lib.score(text, testCase, known, brain);
  assert.equal(scored.pages_found, 2);
  assert.deepEqual(scored.lines, ['projects/acme/card'], 'a date mentioned inside a line is not the date of a line');
  assert.equal(scored.noise, 0);
});

test('a required line counts only when its date and its own words are shown, not its date alone', () => {
  const known = new Map([['projects/acme', 'projects/acme/card']]);
  const testCase = {
    must_pages: ['projects/acme/card'], must_line_dates: { 'projects/acme': ['2026-11-29'] },
    evidence: [{ page: 'projects/acme/card', date: '2026-11-29', quote: 'the pilot crew starts on Monday at the north yard' }],
  };
  const other = '- projects/acme/card\n  2026-11-29 | Invoice sent for the October work, paid in full…';
  assert.equal(lib.score(other, testCase, known).lines_found, 0, 'another line of the same day is not the required one');
  const right = '- projects/acme/card\n  2026-11-29 | Agreed: the pilot crew starts on Monday at the north…';
  assert.equal(lib.score(right, testCase, known).lines_found, 1, 'six of its words in a row, under its page, with its date');
  const wrongDay = '- projects/acme/card\n  2026-11-28 | Agreed: the pilot crew starts on Monday at the north…';
  assert.equal(lib.score(wrongDay, testCase, known).lines_found, 0, 'its words under another date');
  const noEvidence = { must_pages: ['projects/acme/card'], must_line_dates: { 'projects/acme': ['2026-11-29'] } };
  assert.equal(lib.score(right, noEvidence, known).lines_found, 0, 'with no line resolved and no quote, a date alone never counts');
});

test('a question the brain cannot answer gets no per-message text', (t) => {
  const scored = found(t, CASES['not-in-brain']);
  assert.equal(scored.message.silent_ok, true, `per-message text: ${scored.message.text}`);
});

test('work asked for by a name no page carries: its three pages and their newest lines are in front of the agent', (t) => {
  const scored = found(t, CASES.alias);
  assert.equal(scored.given.pages_found, 3, said(scored.given));
  assert.equal(scored.given.lines_found, 3, said(scored.given));
});

test('an answer spread over two pages: both are in front of the agent, with their lines', (t) => {
  const scored = found(t, CASES['several-pages']);
  assert.equal(scored.given.pages_found, 2, said(scored.given));
  assert.equal(scored.given.lines_found, 2, said(scored.given));
});

test('a page whose summary is behind: its newest line is shown, by the session and by search', (t) => {
  const scored = found(t, CASES['updated-status']);
  assert.equal(scored.given.lines_found, 1, said(scored.given));
  assert.equal(scored.search.lines_found, 1, `search: ${said(scored.search)}`);
});
