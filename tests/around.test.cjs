'use strict';

// Walking the brain from the map: `cogby around <page>` (core/brain/around.cjs), and the ways the map
// points at a page the ask does not name: a person's recent lines elsewhere, a name with no page of
// its own, the pages a chat is already on, a line cut around the ask's words. Every name is invented.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT, cogby, json, newBrain, hook } = require('./helpers.cjs');

const { withIndex } = require(path.join(ROOT, 'core', 'brain', 'brain.cjs'));
const { mapFor, windowOf, FOOTER } = require(path.join(ROOT, 'core', 'brain', 'map-for.cjs'));

const NOW = '2026-11-30';
const ENV = { COGBY_NOW: NOW };

function byHand(box, rel, lines) {
  const file = path.join(box.brain, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

// Heron Quay Boatyard, its people and its jobs do not exist.
function heron(t) {
  const box = newBrain(t);
  byHand(box, '.cogby/tags.md', ['# Tags', '', '- **slipway** — hauling boats out and relaunching them']);
  byHand(box, 'projects/winter-haulout/card.md', ['---', 'type: project', 'last-reviewed: 2026-11-20', 'tags: [slipway]', '---', '# winter-haulout', '',
    'Haul every boat out before the first frost.', '', '## Now', '', '- Cradle four waits on new chocks.', '- Crane booked for Tuesday.', '', '## Next', '', '- Antifoul the two ketches.', '',
    '<!-- timeline -->',
    '- **2026-11-22** | yard walk — Twelve boats on the hard, three still afloat.',
    '- **2026-11-27** | call with the crane firm — The crane comes Tuesday; Tobias will sign the lifting plan and the insurer wants the plan a day before, so the plan must be sent on Monday at the latest, with the chock sizes for cradle four written into it.',
    '- **2026-11-29** | yard walk — Cradle four still has no chocks.']);
  byHand(box, 'projects/winter-haulout/output/2026-11-27-lifting-plan.md', ['# Lifting plan', '', 'Draft.']);
  byHand(box, 'projects/relaunch-spring/card.md', ['---', 'type: project', 'last-reviewed: 2026-11-25', 'tags: [slipway]', '---', '# relaunch-spring', '',
    'Put every boat back in the water by April.', '', '<!-- timeline -->',
    '- **2026-11-25** | planning — Tide table for April printed.',
    '- **2026-11-26** | yard walk — Slip rails greased.',
    '- **2026-11-28** | yard walk — Winch serviced.']);
  byHand(box, 'projects/chandlery-shop/card.md', ['---', 'type: project', 'last-reviewed: 2026-11-25', '---', '# chandlery-shop', '',
    'Open a small shop at the gate.', '', '<!-- timeline -->',
    '- **2026-11-26** | supplier email — Tobias asked the rope supplier for a price list.',
    '- **2026-11-28** | visit — Quentin Marlowe from the harbour board looked at the shop plans and asked for the fire exit drawing.']);
  byHand(box, 'areas/people/tobias-reed.md', ['---', 'type: person', '---', '# Tobias Reed', '', 'Yard foreman.', '', '<!-- timeline -->',
    '- **2026-11-10** | review — Tobias took over the slip rota.']);
  assert.equal(cogby(box, ['sync', '--brain', box.brain]).code, 0);
  return box;
}

const map = (box, ask, opts = {}) => withIndex(box.brain, (db) => mapFor(db, ask, { brain: box.brain, env: { ...process.env, ...ENV }, ...opts }), { create: false, kick: false });
const slugs = (result) => result.pages.map((entry) => entry.slug);

test('around a page: what is in flight, its neighbours and why, its newest lines, its files', (t) => {
  const box = heron(t);
  const base = ['--brain', box.brain];
  const got = json(box, ['around', 'projects/winter-haulout', ...base], { env: ENV }).data;
  assert.equal(got.page, 'projects/winter-haulout/card');
  assert.deepEqual(got.now, ['Cradle four waits on new chocks.', 'Crane booked for Tuesday.']);
  assert.deepEqual(got.next, ['Antifoul the two ketches.']);
  assert.equal(got.changed, '2026-11-29');
  // Tobias is named on the card: his page is a neighbour too (core/brain/names.cjs).
  assert.deepEqual(got.near.map((entry) => [entry.slug, entry.why]), [['projects/relaunch-spring', 'theme slipway'], ['areas/people/tobias-reed', 'linked']]);
  assert.equal(got.near[0].about, 'Put every boat back in the water by April.');
  assert.equal(got.near[0].changed, '2026-11-28');
  assert.equal(got.lines[0].date, '2026-11-29', 'newest first');
  assert.equal(got.lines_total, 3);
  assert.deepEqual(got.files, ['output/2026-11-27-lifting-plan.md']);

  const text = cogby(box, ['around', 'winter haulout', ...base], { env: ENV }).out;
  assert.match(text, /^projects\/winter-haulout · changed 2026-11-29/, 'a page is named by its name too');
  assert.match(text, /^Now: Cradle four waits on new chocks\. · Crane booked for Tuesday\.$/m);
  assert.match(text, /^- projects\/relaunch-spring · theme slipway · changed 2026-11-28 — Put every boat back/m);
  assert.match(text, /`cogby get projects\/winter-haulout`/);
});

test('around a page, on a topic: the lines that hold the words, cut around them', (t) => {
  const box = heron(t);
  const got = json(box, ['around', 'projects/winter-haulout', '--about', 'insurer', '--brain', box.brain], { env: ENV }).data;
  assert.equal(got.lines.length, 1);
  assert.equal(got.lines[0].date, '2026-11-27');
  assert.match(got.lines[0].text, /insurer wants the plan a day before/);
  assert.equal(got.lines_about, 'insurer');
});

test('around a person: the pages whose recent lines speak of them come first', (t) => {
  const box = heron(t);
  const got = json(box, ['around', 'Tobias Reed', '--brain', box.brain], { env: ENV }).data;
  assert.deepEqual(got.near.map((entry) => entry.slug), ['projects/chandlery-shop', 'projects/winter-haulout']);
  assert.match(got.near[0].why, /^speaks of Tobias \(1 recent line\)$/);
});

test('around: an unknown page is said, and with the map off there is no such command', (t) => {
  const box = heron(t);
  const missing = cogby(box, ['around', 'projects/no-such-thing', '--brain', box.brain], { env: ENV });
  assert.notEqual(missing.code, 0);
  assert.match(missing.err + missing.out, /Nothing in the brain under "projects\/no-such-thing"/);
  const off = cogby(box, ['around', 'projects/winter-haulout', '--brain', box.brain], { env: { ...ENV, COGBY_NO_MAP: '1' } });
  assert.equal(off.code, 2, 'as 0.4.0, which had none');
  assert.match(off.err + off.out, /Unknown command: around/);
});

test('around a folder, a theme, and a name that is no page: every point of the brain can be walked from', (t) => {
  const box = heron(t);
  const base = ['--brain', box.brain];
  const projects = json(box, ['around', 'projects', ...base], { env: ENV }).data;
  assert.equal(projects.kind, 'folder');
  assert.deepEqual(projects.holds.map((entry) => entry.slug), ['projects/winter-haulout', 'projects/chandlery-shop', 'projects/relaunch-spring'], 'newest first');
  assert.equal(projects.holds[0].about, 'Haul every boat out before the first frost.');
  const people = json(box, ['around', 'areas/people', ...base], { env: ENV }).data;
  assert.deepEqual(people.holds.map((entry) => entry.slug), ['areas/people/tobias-reed']);

  const slip = json(box, ['around', 'slipway', ...base], { env: ENV }).data;
  assert.equal(slip.kind, 'theme');
  assert.deepEqual(slip.holds.map((entry) => entry.slug), ['projects/winter-haulout', 'projects/relaunch-spring']);
  assert.equal(slip.meaning, 'hauling boats out and relaunching them');

  const crane = json(box, ['around', 'insurer', ...base], { env: ENV }).data;
  assert.equal(crane.kind, 'name');
  assert.deepEqual(crane.holds.map((entry) => [entry.slug, entry.lines]), [['projects/winter-haulout', 1]]);
  assert.match(crane.holds[0].line, /insurer wants the plan a day before/);
  assert.match(cogby(box, ['around', 'insurer', ...base], { env: ENV }).out, /^No page is named "insurer"\. Where the brain speaks of it/);
});

test('the map: a named person brings the pages whose recent lines speak of them, with that line', (t) => {
  const box = heron(t);
  const result = map(box, 'what is on Tobias\'s plate');
  assert.equal(slugs(result)[0], 'areas/people/tobias-reed', 'his own page first');
  assert.deepEqual(slugs(result).slice(1).sort(), ['projects/chandlery-shop/card', 'projects/winter-haulout/card']);
  const shop = result.pages.find((entry) => entry.slug === 'projects/chandlery-shop/card');
  assert.equal(shop.why, 'speaks of Tobias');
  assert.ok(shop.lines.some((line) => /Tobias asked the rope supplier/.test(line.text)), 'the line that names him is the one shown');
});

test('the map: a named project brings the pages that speak of it by its whole name', (t) => {
  const box = heron(t);
  byHand(box, 'projects/yard-insurance/card.md', ['---', 'type: project', 'last-reviewed: 2026-11-25', '---', '# yard-insurance', '',
    'Renew the yard cover.', '', '<!-- timeline -->',
    '- **2026-11-28** | broker call — The broker wants the winter haulout dates before quoting.']);
  assert.equal(cogby(box, ['sync', '--brain', box.brain]).code, 0);
  const result = map(box, 'winter haulout');
  assert.ok(slugs(result).includes('projects/yard-insurance/card'), JSON.stringify(slugs(result)));
  const cover = result.pages.find((entry) => entry.slug === 'projects/yard-insurance/card');
  assert.equal(cover.why, 'speaks of winter-haulout');
  assert.ok(cover.lines.some((line) => /broker wants the winter haulout dates/.test(line.text)));
});

test('the map: a name the brain wrote down, with no page of its own, points at the page that speaks of it', (t) => {
  const box = heron(t);
  // One word that is not a page's name: nothing but the name can point.
  const result = map(box, 'where is Quentin?');
  assert.deepEqual(slugs(result), ['projects/chandlery-shop/card']);
  assert.equal(result.pages[0].why, 'speaks of Quentin');
  assert.ok(result.pages[0].lines.some((line) => /fire exit drawing/.test(line.text)));
  assert.equal(map(box, 'where is Ottoline?').silent, true, 'a name the brain never wrote stays unknown');
});

test('the map: a line that bears on the ask is cut around the ask\'s words, wherever they sit in it', (t) => {
  const box = heron(t);
  const result = map(box, 'winter haulout: what does the insurer want');
  const lines = result.pages[0].lines;
  assert.ok(lines.some((line) => line.matched && /insurer wants the plan a day before/.test(line.text)), JSON.stringify(lines));
  assert.equal(windowOf('short line', new Set(['line']), 150), 'short line', 'a line that fits is shown whole');
  assert.ok(result.text.endsWith(FOOTER), 'the map ends by saying how to go further');
});

test('the hook: an ask that names nothing is read against the pages the chat is on', (t) => {
  const box = heron(t);
  const ask = (prompt, session = 'h1') => {
    const run = hook(box, 'prompt-pointers', { session_id: session, hook_event_name: 'UserPromptSubmit', prompt }, { env: ENV });
    assert.equal(run.code, 0, run.err);
    return run.out ? JSON.parse(run.out).hookSpecificOutput.additionalContext : '';
  };
  assert.equal(ask('and the tide?', 'fresh'), '', 'with no chat behind it, one plain word names nothing');
  assert.match(ask('how is the winter haulout going'), /projects\/winter-haulout\/card/);
  const next = ask('and the tide?');
  assert.match(next, /projects\/relaunch-spring\/card/, 'the page next to the one the chat is on');
  assert.match(next, /Tide table for April printed/);
  assert.equal(ask('and the tide?'), '', 'the same line is not shown twice');
});
