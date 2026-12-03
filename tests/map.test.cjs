'use strict';

// The map for an ask (core/brain/map-for.cjs), the links it walks (core/brain/related.cjs), `cogby map
// "<ask>"` and the per-message hook that puts it in front of the agent. Every name here is invented.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT, cogby, json, newBrain, hook } = require('./helpers.cjs');

const { withIndex } = require(path.join(ROOT, 'core', 'brain', 'brain.cjs'));
const { mapFor, render, HEADER, CAP } = require(path.join(ROOT, 'core', 'brain', 'map-for.cjs'));
const related = require(path.join(ROOT, 'core', 'brain', 'related.cjs'));

const NOW = '2026-11-30';
const ENV = { COGBY_NOW: NOW };

function byHand(box, rel, lines) {
  const file = path.join(box.brain, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

const card = (name, { type = 'project', tags = [], aliases = [], reviewed = '2026-11-01', about, lines = [] }) => [
  '---', `type: ${type}`, `last-reviewed: ${reviewed}`, ...(tags.length ? [`tags: [${tags.join(', ')}]`] : []), ...(aliases.length ? [`aliases: [${aliases.join(', ')}]`] : []), '---',
  `# ${name}`, '', about || `The ${name} work.`, '', '<!-- timeline -->', ...lines,
];

// Juniper Works, its people and its projects do not exist.
function juniper(t) {
  const box = newBrain(t);
  byHand(box, 'projects/orchard-rollout/card.md', card('orchard-rollout', { tags: ['field-gear'], reviewed: '2026-11-02', lines: [
    '- **2026-11-02** | kickoff notes — Rollout planned by hand, one crew at a time.',
    '- **2026-11-28** | session 1a2b3c4d — Orchard Kit 2.0 built as one package for every crew.',
  ] }));
  byHand(box, 'projects/kit-builder/card.md', card('kit-builder', { tags: ['field-gear'], lines: [
    '- **2026-11-28** | session 1a2b3c4d — The builder now makes the Orchard Kit 2.0 package.',
  ] }));
  byHand(box, 'projects/bakery-site/card.md', card('bakery-site', { tags: ['web'], aliases: ['Crumb site'], lines: [
    '- **2026-11-29** | review — Hero copy cut to one line.',
  ] }));
  byHand(box, 'areas/organizations/maple-hollow-trust.md', ['---', 'type: organization', '---', '# Maple Hollow Trust', '',
    'A client since 2024. Contact: [[areas/people/ida-brandt]].', '', '<!-- timeline -->',
    '- **2026-11-20** | renewal call — We promised a revised quote by 5 December.']);
  byHand(box, 'areas/people/ida-brandt.md', ['---', 'type: person', 'tags: [maple-hollow-trust]', '---', '# Ida Brandt', '',
    'Operations lead at [[areas/organizations/maple-hollow-trust]], who signs the renewals.', '', '<!-- timeline -->',
    '- **2026-11-21** | email from Ida — Ida asked for two days of training in the quote.']);
  assert.equal(cogby(box, ['sync', '--brain', box.brain]).code, 0);
  return box;
}

const map = (box, ask, env = {}) => withIndex(box.brain, (db) => mapFor(db, ask, { brain: box.brain, env: { ...process.env, ...ENV, ...env } }), { create: false, kick: false });
const slugs = (result) => result.pages.map((entry) => entry.slug);

test('links are computed when the index syncs: a page name used as a tag, a shared theme', (t) => {
  const box = juniper(t);
  const rows = withIndex(box.brain, (db) => db.prepare(`SELECT p.slug AS a, q.slug AS b, r.type, r.weight, r.via FROM related r
    JOIN pages p ON p.id = r.from_page JOIN pages q ON q.id = r.to_page ORDER BY a, b, r.type`).all().map((row) => ({ ...row })), { create: false, kick: false });
  const has = (a, b, type) => rows.find((row) => row.a === a && row.b === b && row.type === type);
  assert.ok(has('areas/people/ida-brandt', 'areas/organizations/maple-hollow-trust', 'tag'), 'a page name used as a tag links the two pages');
  assert.ok(has('areas/organizations/maple-hollow-trust', 'areas/people/ida-brandt', 'tag'), 'both ways');
  const shared = has('projects/orchard-rollout/card', 'projects/kit-builder/card', 'shared-tag');
  assert.equal(shared.via, 'field-gear');
  assert.equal(shared.weight, 1, 'a theme on two pages is the strongest a shared theme gets');
  assert.ok(rows.every((row) => ['tag', 'shared-tag'].includes(row.type)), 'a chat that wrote on two pages links nothing: that link was taken out');
  assert.ok(!rows.some((row) => row.b === 'projects/bakery-site/card'), 'a page that shares nothing is linked to nothing');
});

test('a write marks the links out of date, and the next sync rebuilds them', (t) => {
  const box = juniper(t);
  const stale = () => withIndex(box.brain, (db) => related.isStale(db, box.brain), { create: false, kick: false });
  assert.equal(stale(), false);
  assert.equal(cogby(box, ['log', 'projects/bakery-site', 'Menu page drafted', '--source', 'session 1a2b3c4d', '--tags', 'kit-builder', '--brain', box.brain]).code, 0);
  assert.equal(stale(), true);
  assert.equal(cogby(box, ['sync', '--quick', '--brain', box.brain]).code, 0);
  assert.equal(stale(), false);
  const linked = withIndex(box.brain, (db) => db.prepare(`SELECT COUNT(*) AS n FROM related r JOIN pages p ON p.id = r.from_page
    WHERE p.slug = 'projects/bakery-site/card' AND r.type = 'tag'`).get().n, { create: false, kick: false });
  assert.equal(linked, 1, 'the page name the new line is tagged with now links the two pages');
});

test('an ask naming a theme by a name no page carries finds the pages of that theme, with their newest lines', (t) => {
  const box = juniper(t);
  const result = map(box, 'what should I work on: Orchard kit rollout');
  assert.deepEqual(slugs(result).sort(), ['projects/kit-builder/card', 'projects/orchard-rollout/card']);
  assert.match(result.text, /^Brain pages for this ask \(pointers to read, not the answer/);
  assert.match(result.text, /- projects\/orchard-rollout\/card · changed 2026-11-28 · summary 26 days behind\n {2}2026-11-28 \| Orchard Kit 2\.0 built/);
});

test('a name, an other name or the first word of an organization opens the map, and its written links follow', (t) => {
  const box = juniper(t);
  assert.deepEqual(slugs(map(box, 'how is the Crumb site going')), ['projects/bakery-site/card']);
  const trust = map(box, 'what did we promise Maple Hollow at the renewal');
  assert.equal(trust.pages[0].slug, 'areas/organizations/maple-hollow-trust');
  assert.ok(slugs(trust).includes('areas/people/ida-brandt'), 'the contact, linked from the page and tagged with its name, is shown');
  assert.equal(trust.pages[0].lines[0].date, '2026-11-20');
});

test('a single name typed in lower case names its page when the brain writes it as a name, not when it is a common word there', (t) => {
  const box = juniper(t);
  // Rosalind is a person the brain always writes with a capital; "garden" is a project whose name the
  // brain mostly uses as a plain word.
  byHand(box, 'areas/people/rosalind.md', ['---', 'type: person', '---', '# Rosalind', '', 'Runs the north yard crew with Rosalind\'s own checklist.', '', '<!-- timeline -->',
    '- **2026-11-24** | call — Met with Rosalind about the crew schedule.',
    '- **2026-11-26** | call — Agreed with Rosalind that the yard opens at seven.']);
  byHand(box, 'projects/garden/card.md', card('garden', { lines: [
    '- **2026-11-25** | site walk — The garden beds by the gate need new soil, and the garden shed a lock.',
    '- **2026-11-27** | site walk — Watered the garden twice; the garden path is clear.',
  ] }));
  assert.equal(cogby(box, ['sync', '--brain', box.brain]).code, 0);
  assert.deepEqual(slugs(map(box, 'whats pending with rosalind?')), ['areas/people/rosalind']);
  assert.equal(map(box, 'any news on the garden').silent, true, 'a name that is a common word in this brain needs its capital');
  assert.ok(slugs(map(box, 'any news on the Garden')).includes('projects/garden/card'), 'with its capital it names the page, as before');
});

test('the map stays silent when the ask names nothing the brain knows', (t) => {
  const box = juniper(t);
  for (const ask of ['what is the door code for the Lisbon office', 'did Quarry Lane sign yet?', 'any news',
    'should I work on the site today', 'hello', '']) {
    const result = map(box, ask);
    assert.equal(result.silent, true, `"${ask}" got a map: ${result.text}`);
    assert.equal(result.text, '');
  }
  assert.match(map(box, 'did Quarry Lane sign yet?').why, /"Quarry Lane" is not in the brain/);
});

test('a name the brain never wrote down is left out and said, and the rest of the ask still finds its pages', (t) => {
  const box = juniper(t);
  // A person the brain does not know beside a project it does; a typo of a name beside an other name.
  const beside = map(box, 'did Quarry Lane hear about the Crumb site?');
  assert.deepEqual(slugs(beside), ['projects/bakery-site/card']);
  assert.deepEqual(beside.unknown, ['Quarry Lane']);
  assert.match(beside.text, /^Brain pages for this ask[^\n]*\nNothing in the brain under "Quarry Lane"\.\n- projects\/bakery-site\/card/);
  assert.match(map(box, 'tell Rosalnd about the Crumb site').text, /Nothing in the brain under "Rosalnd"\./);
  // Days and months are not names, and a capital opening a sentence is the sentence's.
  for (const ask of ['Crumb site review on Thursday Dec 3?', 'Status? Crumb site first']) {
    const result = map(box, ask);
    assert.deepEqual(slugs(result), ['projects/bakery-site/card'], ask);
    assert.equal(result.unknown, undefined, `${ask}: ${result.text}`);
  }
});

test('with tags off, a theme no longer opens the map, nor links pages', (t) => {
  const box = juniper(t);
  const themed = map(box, 'how is the field gear going');
  assert.deepEqual(slugs(themed).sort(), ['projects/kit-builder/card', 'projects/orchard-rollout/card']);
  assert.ok(themed.pages.every((entry) => entry.why === 'tag field-gear'), JSON.stringify(themed.pages));
  assert.equal(map(box, 'how is the field gear going', { COGBY_NO_TAGS: '1' }).silent, true);
  assert.equal(map(box, 'how is the Crumb site going', { COGBY_NO_TAGS: '1' }).silent, true, 'an other name is a tag-part name');
  const named = map(box, 'news on kit builder');
  assert.ok(slugs(named).includes('projects/orchard-rollout/card'));
  const alone = map(box, 'news on kit builder', { COGBY_NO_TAGS: '1' });
  assert.deepEqual(slugs(alone), ['projects/kit-builder/card']);
});

test('the text stays under its cap: lines go before pages', () => {
  const long = 'x'.repeat(88);
  const pages = Array.from({ length: 5 }, (_, i) => ({ slug: `projects/a-rather-long-project-name-${i}/card`, changed: '2026-11-29', behind: 20,
    lines: [{ date: '2026-11-29', text: long }, { date: '2026-11-28', text: long }] }));
  const text = render(pages, CAP);
  assert.ok(text.length <= CAP, `${text.length} characters`);
  for (let i = 0; i < 5; i++) assert.ok(text.includes(`a-rather-long-project-name-${i}/card`), `page ${i} was dropped before the lines`);
  assert.ok(text.startsWith(HEADER));
  assert.equal(render(pages, 2000).split('\n').length, 1 + 5 * 3 + 1, 'with room, every page keeps its two lines, and the line on going further closes it');
});

test('the hook: the map once a session, again when the page moved, never for a slash command or with the switch off', (t) => {
  const box = juniper(t);
  const ask = (prompt, session = 's1', env = {}) => {
    const run = hook(box, 'prompt-pointers', { session_id: session, hook_event_name: 'UserPromptSubmit', prompt }, { env: { ...ENV, ...env } });
    assert.equal(run.code, 0, run.err);
    return run.out ? JSON.parse(run.out).hookSpecificOutput.additionalContext : '';
  };
  const first = ask('how is the Crumb site going');
  assert.match(first, /projects\/bakery-site\/card · changed 2026-11-29/);
  assert.equal(ask('and the Crumb site copy?'), '', 'the same page is not shown twice in a session');
  assert.match(ask('how is the Crumb site going', 's2'), /bakery-site/, 'another session sees it');
  assert.equal(cogby(box, ['log', 'projects/bakery-site', 'Menu page drafted', '--source', 'call', '--date', '2026-11-30', '--brain', box.brain]).code, 0);
  assert.match(ask('and the Crumb site now?'), /changed 2026-11-30/, 'shown again once it moved');
  assert.equal(ask('/wrap-up the Crumb site'), '');
  assert.equal(ask('how is the Crumb site going', 's3', { COGBY_NO_MAP: '1' }), '');
  assert.equal(ask('how is the Crumb site going', 's4', { BRAIN_NO_POINTERS: '1' }), '', 'the older name of the switch still works');
});

test('a page counts as shown only when its lines were: one the cap cut short is shown again', (t) => {
  const box = juniper(t);
  const { respond } = require(path.join(ROOT, '.claude', 'hooks', 'prompt-pointers.cjs'));
  const payload = { session_id: 'cut1', prompt: 'how is the Crumb site going' };
  const env = { ...process.env, ...ENV };
  // A cap with room for the page but not its line (the map is one page and one line).
  const whole = map(box, payload.prompt).text;
  assert.equal(whole.split('\n').length, 4, whole);
  const cap = whole.split('\n').slice(0, 2).join('\n').length;
  const short = respond(payload, { brain: box.brain, env, cap });
  assert.match(short, /bakery-site/);
  assert.doesNotMatch(short, /Hero copy/, 'the line was cut');
  const again = respond(payload, { brain: box.brain, env });
  assert.match(again, /Hero copy cut to one line/, 'shown again, now with its line');
  assert.equal(respond(payload, { brain: box.brain, env }), '', 'and then counted as shown');
});

test('the hook finds its brain as the session start does: in a folder outside the brain, the default brain\'s map', (t) => {
  const box = juniper(t);
  const repo = path.join(box.dir, 'some-repo');
  fs.mkdirSync(repo);
  const run = hook(box, 'prompt-pointers', { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'how is the Crumb site going' }, { cwd: repo, env: ENV });
  assert.equal(run.code, 0, run.err);
  assert.match(run.out ? JSON.parse(run.out).hookSpecificOutput.additionalContext : '', /projects\/bakery-site\/card/);
  const started = hook(box, 'brain-context', { session_id: 's1', hook_event_name: 'SessionStart', source: 'startup' }, { cwd: repo, env: ENV });
  assert.ok(started.out.includes(box.brain), 'the session start names the same brain');
});

test('the hook says nothing, and fails nothing, when there is no index', (t) => {
  const box = juniper(t);
  fs.rmSync(path.join(box.brain, '.cogby', 'index.db'), { force: true });
  for (const name of ['index.db-wal', 'index.db-shm']) fs.rmSync(path.join(box.brain, '.cogby', name), { force: true });
  const run = hook(box, 'prompt-pointers', { session_id: 's1', prompt: 'how is the Crumb site going' }, { env: ENV });
  assert.equal(run.code, 0, run.err);
  assert.equal(run.out, '');
  assert.equal(fs.existsSync(path.join(box.brain, '.cogby', 'index.db')), false, 'the hook made an index');
});

test('cogby map "<ask>" prints the map, and says why when there is none', (t) => {
  const box = juniper(t);
  const printed = cogby(box, ['map', 'how is the Crumb site going', '--brain', box.brain], { env: ENV });
  assert.equal(printed.code, 0, printed.err);
  assert.match(printed.out, /^Brain pages for this ask/);
  assert.match(printed.out, /projects\/bakery-site\/card/);
  const none = cogby(box, ['map', 'what is the door code for the Lisbon office', '--brain', box.brain], { env: ENV });
  assert.match(none.out, /No map for "what is the door code for the Lisbon office": "Lisbon" is not in the brain\./);
  const data = json(box, ['map', 'how is the Crumb site going', '--brain', box.brain], { env: ENV }).data;
  assert.equal(data.pages[0].slug, 'projects/bakery-site/card');
  assert.equal(data.pages[0].lines[0].date, '2026-11-29');
  // With no words, the map of the whole brain, as before.
  assert.match(cogby(box, ['map', '--brain', box.brain]).out, /^Map of /);
});
