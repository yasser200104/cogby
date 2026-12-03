'use strict';

// Tags and other names: `aliases:` on a page found like its title, `tags:` on a page, `--tags` on a
// line or a fact, the brain's list of themes (.cogby/tags.md) and `cogby tags`. Every name here is
// invented.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT, CLI, cogby, json, newBrain, git } = require('./helpers.cjs');

const page = require(path.join(ROOT, 'core', 'brain', 'page.cjs'));
const { readList } = require(path.join(ROOT, 'core', 'lib', 'frontmatter.cjs'));
const { aliasesOf } = require(path.join(ROOT, 'core', 'lib', 'graph-scan.cjs'));
const db = require(path.join(ROOT, 'core', 'brain', 'db.cjs'));

function byHand(box, rel, text) {
  const file = path.join(box.brain, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const read = (box, rel) => fs.readFileSync(path.join(box.brain, ...rel.split('/')), 'utf8');

const CARD = [
  '---', 'type: project', 'aliases: [Harbor brain rollout, "Crew kit, field edition"]', 'tags:', '  - field-work', '---',
  '# kit-rollout', '', 'Put the Kit in the hands of the field crews.', '', '<!-- timeline -->',
  '- **2026-11-03** | kickoff notes — Rollout planned around the desktop app', '',
].join('\n');

function harbor(t) {
  const box = newBrain(t);
  byHand(box, 'projects/kit-rollout/card.md', CARD);
  byHand(box, 'areas/people/dana-reyes.md', '---\ntype: person\n---\n# Dana Reyes\n\nOperations lead at Pinecrest.\n');
  assert.equal(cogby(box, ['sync', '--brain', box.brain]).code, 0);
  return box;
}

test('a list in frontmatter is read in all three ways it is written, by one parser', () => {
  assert.deepEqual(readList('aliases: [Harbor brain rollout, "Crew kit, field"]', 'aliases'), ['Harbor brain rollout', 'Crew kit, field']);
  assert.deepEqual(readList('title: x\naliases: Harbor # a comment\nother: y', 'aliases'), ['Harbor']);
  assert.deepEqual(readList('aliases:\n  - One\n  - "Two"\nnext: z', 'aliases'), ['One', 'Two']);
  assert.deepEqual(readList('tags: []', 'tags'), []);
  assert.deepEqual(readList('title: x', 'aliases'), []);
  // graph-scan reads the same names the index does.
  assert.deepEqual(aliasesOf(`---\n${'aliases:\n  - One\n  - Two'}\n---\n# x\n`), ['One', 'Two']);
  const parsed = page.parsePage('projects/kit-rollout/card.md', CARD);
  assert.deepEqual(parsed.aliases, ['Harbor brain rollout', 'Crew kit, field edition']);
  assert.deepEqual(parsed.tags, ['field-work']);
});

test('a tag is one spelling: lowercase words joined by hyphens, with a letter in it', () => {
  assert.equal(page.tagName('Field Kit'), 'field-kit');
  assert.equal(page.tagName('#field_kit'), 'field-kit');
  assert.equal(page.tagName('  --Hiring!! '), 'hiring');
  assert.equal(page.isTag('2026'), false);
  assert.equal(page.isTag('q4-2026'), true);
  assert.deepEqual(page.tagList(['A b', 'a-b', '#c', '', '42']), ['a-b', 'c']);
});

test('tags ride at the end of a line\'s tail and of a fact\'s by cell, and read back as written', () => {
  const by = { author: 'sam', actor: 'agent', agent_name: 'claude-code', confirmed: false, tags: ['rollout', 'field-kit'] };
  const line = page.renderTimelineLine({ date: '2026-11-29', source: 'session 5a1b2c3d', summary: 'Pilot crew picked', ...by });
  assert.equal(line, '- **2026-11-29** | session 5a1b2c3d — Pilot crew picked [sam · agent claude-code · unconfirmed · #rollout #field-kit]');
  const back = page.parseTimelineLine(line);
  assert.deepEqual([back.source, back.summary, back.author, back.actor, back.agent_name, back.confirmed, back.tags],
    ['session 5a1b2c3d', 'Pilot crew picked', 'sam', 'agent', 'claude-code', false, ['rollout', 'field-kit']]);
  // A decision keeps its trailing group: the tags are in the tail, not in the words.
  const decided = page.parseTimelineLine(page.renderTimelineLine({ date: '2026-11-29', source: 'call', summary: page.asDecision('Go with the store', { who: 'owner' }), ...by }));
  assert.equal(page.parseDecision(decided).who, 'owner');
  assert.equal(page.parseDecision(decided).text, 'Go with the store');
  // Confirming a line changes its state and keeps its tags.
  assert.equal(page.retagLine(line, { author: 'sam', actor: 'agent', confirmed: true }),
    '- **2026-11-29** | session 5a1b2c3d — Pilot crew picked [sam · agent claude-code · confirmed · #rollout #field-kit]');
  // The same line with no tags has the same id: the words are what an id is made of.
  const { lineId } = require(path.join(ROOT, 'core', 'brain', 'confirm.cjs'));
  assert.equal(lineId(back), lineId(page.parseTimelineLine(page.renderTimelineLine({ date: '2026-11-29', source: 'session 5a1b2c3d', summary: 'Pilot crew picked', ...by, tags: [] }))));
  const facts = page.parseFacts(page.renderFacts([{ row: 1, claim: 'Budget is 10k', kind: 'fact', valid_from: '2026-11-29', source: 'email', ...by, recorded: '2026-11-29' }]));
  assert.deepEqual(facts[0].tags, ['rollout', 'field-kit']);
  assert.equal(facts[0].author, 'sam');
});

// The released 0.4.0 parser, from the repository's history, given a page this version wrote.
test('a page written with tags reads the same with 0.4.0\'s parser', (t) => {
  const old = spawnSync('git', ['-C', ROOT, 'show', '4d83df4:core/brain/page.cjs'], { encoding: 'utf8' });
  if (old.status !== 0) { t.skip('0.4.0 is not in this checkout\'s history'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogby-old-parser-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.cjs'), old.stdout);
  const oldPage = require(path.join(dir, 'page.cjs'));
  const by = { author: 'sam', actor: 'agent', agent_name: 'claude-code', confirmed: false, tags: ['rollout'] };
  const text = [CARD.trimEnd(),
    page.renderTimelineLine({ date: '2026-11-29', source: 'session 5a1b2c3d', summary: 'Pilot crew picked', ...by }),
    page.renderTimelineLine({ date: '2026-11-29', source: 'call', summary: page.asDecision('Go with the store', { who: 'accepted', review: '2027-01-15' }), ...by, actor: 'human', agent_name: '', confirmed: true }),
    ''].join('\n');
  const withFacts = text.replace('<!-- timeline -->', `${page.renderFacts([{ row: 1, claim: 'Budget is 10k', kind: 'fact', valid_from: '2026-11-29', source: 'email', ...by, recorded: '2026-11-29' }])}\n\n<!-- timeline -->`);
  const now = page.parsePage('projects/kit-rollout/card.md', withFacts);
  const then = oldPage.parsePage('projects/kit-rollout/card.md', withFacts);
  const lineFields = (line) => ({ date: line.date, source: line.source, summary: line.summary, author: line.author, actor: line.actor, agent_name: line.agent_name, confirmed: line.confirmed, decision: line.decision });
  assert.deepEqual(then.timeline.map(lineFields), now.timeline.map(lineFields));
  assert.deepEqual(then.timeline.map((line) => oldPage.parseDecision(line)), now.timeline.map((line) => page.parseDecision(line)));
  const factFields = (fact) => ({ row: fact.row, claim: fact.claim, author: fact.author, actor: fact.actor, agent_name: fact.agent_name, confirmed: fact.confirmed, source: fact.source });
  assert.deepEqual(then.facts.map(factFields), now.facts.map(factFields));
  assert.equal(then.title, now.title);
  assert.equal(then.type, now.type);
});

test('log and remember take --tags: a theme, an other spelling of one, or a page\'s name; and keep them through a confirm', (t) => {
  const box = harbor(t);
  const base = ['--brain', box.brain];
  assert.equal(cogby(box, ['tags', 'add', 'rollout', 'putting the Kit in the crews\' hands', '--also', 'roll-out, deployment', ...base]).code, 0);
  const logged = json(box, ['log', 'projects/kit-rollout', 'Pilot crew picked', '--source', 'session 5a1b2c3d', '--date', '2026-11-29', '--tags', 'Roll-out, dana-reyes', ...base], { env: { CLAUDECODE: '1' } });
  assert.equal(logged.code, 0, logged.out);
  assert.match(logged.data.line, /\[[^\]]* · agent claude-code · unconfirmed · #rollout #dana-reyes\]$/);
  assert.deepEqual(logged.data.tags, ['rollout', 'dana-reyes']);
  assert.deepEqual(logged.data.tags_spelled, { 'roll-out': 'rollout' });
  const fact = json(box, ['remember', 'projects/kit-rollout', 'Budget is 10k', '--source', 'email', '--tags', 'deployment', ...base], { env: { CLAUDECODE: '1' } });
  assert.equal(fact.code, 0, fact.out);
  assert.match(read(box, 'projects/kit-rollout/card.md'), /\| email \| [^|]* · agent claude-code · unconfirmed · #rollout \| active \|/);

  // The index holds each one, by page, line and fact.
  const listed = json(box, ['tags', ...base]).data;
  const rollout = listed.themes.find((theme) => theme.name === 'rollout');
  assert.deepEqual([rollout.lines, rollout.facts, rollout.on_pages], [1, 1, 0]);
  assert.deepEqual(listed.pages.map((entry) => [entry.name, entry.lines]), [['dana-reyes', 1]]);
  assert.deepEqual(listed.unlisted.map((entry) => entry.name), ['field-work'], 'a tag on a page that is on no list is shown as such');

  // The owner confirms both: the state changes, the tags stay.
  const id = logged.data.id;
  assert.equal(cogby(box, ['confirm', 'projects/kit-rollout', id, '#1', ...base]).code, 0);
  const text = read(box, 'projects/kit-rollout/card.md');
  assert.match(text, /Pilot crew picked \[[^\]]* · agent claude-code · confirmed · #rollout #dana-reyes\]/);
  assert.match(text, /\| email \| [^|]* · agent claude-code · confirmed · #rollout \| active \|/);
  assert.equal(json(box, ['tags', ...base]).data.themes.find((theme) => theme.name === 'rollout').lines, 1);
});

test('an unknown tag is refused with the nearest known ones, unless --new-tag: then it is written and put on the list', (t) => {
  const box = harbor(t);
  const base = ['--brain', box.brain];
  cogby(box, ['tags', 'add', 'rollout', 'putting the Kit in the crews\' hands', ...base]);
  const before = read(box, 'projects/kit-rollout/card.md');
  const refused = json(box, ['log', 'projects/kit-rollout', 'Budget raised', '--source', 'call', '--tags', 'rolout', ...base]);
  assert.equal(refused.code, 1);
  assert.equal(refused.data.error.code, 'UNKNOWN_TAG');
  assert.match(refused.data.error.hint, /Closest: rollout/);
  assert.match(refused.data.error.hint, /--new-tag/);
  assert.equal(read(box, 'projects/kit-rollout/card.md'), before, 'nothing was written');
  assert.equal(json(box, ['log', 'projects/kit-rollout', 'x', '--source', 'call', '--tags', '2026', ...base]).data.error.code, 'BAD_TAG');

  const added = json(box, ['log', 'projects/kit-rollout', 'Budget raised', '--source', 'call', '--tags', 'budget', '--new-tag', ...base]);
  assert.equal(added.code, 0, added.out);
  assert.deepEqual(added.data.new_tags, ['budget']);
  assert.equal(added.data.tags_list.commit.committed, true);
  assert.match(read(box, '.cogby/tags.md'), /^- \*\*budget\*\*$/m);
  assert.match(cogby(box, ['log', 'projects/kit-rollout', 'Budget agreed', '--source', 'call', '--tags', 'budgett', '--new-tag', ...base]).out, /New tag budgett, added to the list with no meaning yet/);
  // Known from now on, and named as a near-duplicate by the weekly check. An archived page's own tags
  // are done with: the check leaves them alone.
  assert.equal(cogby(box, ['remember', 'projects/kit-rollout', 'Budget is 12k', '--source', 'call', '--tags', 'budget', ...base]).code, 0);
  byHand(box, 'archive/old-kit/card.md', '---\ntags: [budgets, old-thing]\n---\n# old-kit\n\nDone.\n');
  cogby(box, ['sync', ...base]);
  const checked = json(box, ['tags', 'check', ...base]).data;
  assert.deepEqual(checked.near.map((entry) => entry.tags.slice().sort()), [['budget', 'budgett']]);
  assert.deepEqual(checked.once.map((entry) => entry.tag).sort(), ['budgett', 'field-work']);
  assert.deepEqual(checked.unlisted.map((entry) => entry.tag), ['field-work']);
  assert.deepEqual(checked.no_meaning.sort(), ['budget', 'budgett']);
  // The same through the tool server.
  const replies = spawnSync(process.execPath, [CLI, 'serve', '--mcp'], {
    env: { ...box.env, CLAUDE_PROJECT_DIR: box.brain }, cwd: box.brain, encoding: 'utf8',
    input: [
      { name: 'log', arguments: { slug: 'projects/kit-rollout', line: 'Crew two trained', source: 'call', tags: ['crew-training'] } },
      { name: 'log', arguments: { slug: 'projects/kit-rollout', line: 'Crew two trained', source: 'call', tags: ['crew-training'], new_tag: true } },
    ].map((params, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params })).join('\n') + '\n',
  }).stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(replies[0].result.isError, true);
  assert.match(JSON.parse(replies[0].result.content[0].text).error.code, /UNKNOWN_TAG/);
  assert.deepEqual(JSON.parse(replies[1].result.content[0].text).new_tags, ['crew-training']);
});

test('an other name finds its page like its title, in lookup and in search; COGBY_NO_TAGS=1 reads as 0.4.0', (t) => {
  const box = harbor(t);
  const base = ['--brain', box.brain];
  const got = json(box, ['get', 'Harbor brain rollout', ...base]);
  assert.equal(got.data.slug, 'projects/kit-rollout/card');
  const logged = json(box, ['log', 'crew kit, field edition', 'Kit 0.2.0 built', '--source', 'session 5a1b2c3d', ...base]);
  assert.equal(logged.data.slug, 'projects/kit-rollout/card', 'a write finds the page by its other name too');
  const found = json(box, ['search', 'harbor brain rollout', ...base]).data.results[0];
  assert.deepEqual([found.slug, found.match, found.alias], ['projects/kit-rollout/card', 'exact-title', 'Harbor brain rollout']);
  assert.match(cogby(box, ['search', 'harbor brain rollout', ...base]).out, /also called "Harbor brain rollout"/);
  const words = json(box, ['search', 'harbor rollout', ...base]).data.results[0];
  assert.deepEqual([words.slug, words.match], ['projects/kit-rollout/card', 'title']);

  const off = { env: { COGBY_NO_TAGS: '1' } };
  assert.equal(json(box, ['get', 'Harbor brain rollout', ...base], off).code, 1);
  const plain = json(box, ['search', 'harbor brain rollout', ...base], off).data.results;
  assert.ok(!plain.some((hit) => hit.alias), 'no hit is matched by an other name');
  assert.ok(!plain.some((hit) => hit.match === 'exact-title'));
  const started = cogby(box, ['context', ...base]).out;
  assert.match(started, /Tag what you save from the brain's list/);
  assert.doesNotMatch(cogby(box, ['context', ...base], off).out, /Tag what you save/);
  // Two pages with one other name: neither is the page that name means.
  byHand(box, 'projects/other-kit/card.md', '---\naliases: [Harbor brain rollout]\n---\n# other-kit\n\nAnother kit.\n');
  cogby(box, ['sync', ...base]);
  assert.equal(json(box, ['get', 'Harbor brain rollout', ...base]).code, 1);
});

test('merge and rename change the list alone: no page is rewritten, and what carried the old name counts for the kept one', (t) => {
  const box = harbor(t);
  const base = ['--brain', box.brain];
  cogby(box, ['tags', 'add', 'field-work', 'work done on site by the crews', ...base]);
  cogby(box, ['tags', 'add', 'site-visits', 'going to a site', ...base]);
  cogby(box, ['log', 'projects/kit-rollout', 'North yard visited', '--source', 'call', '--tags', 'site-visits', ...base]);
  const before = read(box, 'projects/kit-rollout/card.md');
  const merged = json(box, ['tags', 'merge', 'site-visits', 'field-work', ...base]);
  assert.equal(merged.code, 0, merged.out);
  assert.deepEqual(merged.data.also, ['site-visits']);
  assert.equal(read(box, 'projects/kit-rollout/card.md'), before, 'merge rewrote a page');
  assert.match(read(box, '.cogby/tags.md'), /^- \*\*field-work\*\* — work done on site by the crews · also: site-visits$/m);
  assert.doesNotMatch(read(box, '.cogby/tags.md'), /^- \*\*site-visits\*\*/m);
  const field = json(box, ['tags', ...base]).data.themes.find((theme) => theme.name === 'field-work');
  assert.deepEqual([field.on_pages, field.lines], [1, 1]);
  // A line can still be tagged with the old spelling: it is written as the kept theme.
  assert.match(json(box, ['log', 'projects/kit-rollout', 'South yard visited', '--source', 'call', '--tags', 'site-visits', ...base]).data.line, /#field-work\]$/);

  const renamed = json(box, ['tags', 'rename', 'field-work', 'on-site', ...base]);
  assert.equal(renamed.code, 0, renamed.out);
  assert.deepEqual(renamed.data.also, ['field-work', 'site-visits']);
  const onSite = json(box, ['tags', ...base]).data.themes.find((theme) => theme.name === 'on-site');
  assert.deepEqual([onSite.on_pages, onSite.lines], [1, 2], 'the page and lines that say field-work and site-visits count as on-site');
  assert.equal(json(box, ['tags', 'merge', 'on-site', 'nothing-here', ...base]).data.error.code, 'NO_TAG');
  assert.equal(json(box, ['tags', 'rename', 'site-visits', 'x-y', ...base]).data.error.code, 'NO_TAG');
  assert.equal(json(box, ['tags', 'add', 'site-visits', 'again', ...base]).data.error.code, 'TAG_TAKEN');
});

test('suggest proposes themes for pages one chat worked on together and other names from the pages, and writes nothing', (t) => {
  const box = newBrain(t);
  const card = (name, lines) => byHand(box, `projects/${name}/card.md`, `---\ntype: project\n---\n# ${name}\n\nSome work.\n\n<!-- timeline -->\n${lines.join('\n')}\n`);
  card('crew-rollout', ['- **2026-11-28** | session aaaa1111 — Store planned', '- **2026-11-29** | session bbbb2222 — Pilot crew picked']);
  card('kit-plugin', ['- **2026-11-28** | session aaaa1111 — Plugin started', '- **2026-11-29** | session bbbb2222 — Kit 0.2.0 built']);
  card('kit-store', ['- **2026-11-29** | session bbbb2222 — Store opened', '- **2026-11-28** | session aaaa1111 — Store named']);
  card('website', ['- **2026-11-29** | session cccc3333 — Copy reviewed']);
  byHand(box, 'areas/organizations/pinecrest-land-trust.md', '---\ntype: organization\n---\n# Pinecrest Land Trust\n\nA client. See [[projects/website/card|the public site]].\n');
  for (const name of ['a', 'b']) byHand(box, `areas/notes-${name}.md`, `# Notes ${name}\n\nThe PLT renewal is in December.\n`);
  const base = ['--brain', box.brain];
  cogby(box, ['sync', ...base]);
  git(box.brain, ['add', '-A']);
  git(box.brain, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'pages']);
  const files = () => fs.readdirSync(box.brain, { recursive: true }).filter((name) => !String(name).includes('index.db')).sort()
    .map((name) => { const file = path.join(box.brain, String(name)); return fs.statSync(file).isFile() ? `${name}:${fs.readFileSync(file, 'utf8').length}` : String(name); });
  const before = files();
  const proposed = json(box, ['tags', 'suggest', ...base]);
  assert.equal(proposed.code, 0, proposed.out);
  assert.deepEqual(proposed.data.themes.map((group) => group.pages), [['projects/crew-rollout/card', 'projects/kit-plugin/card', 'projects/kit-store/card']]);
  assert.deepEqual(proposed.data.themes[0].chats, ['aaaa1111', 'bbbb2222']);
  assert.equal(proposed.data.themes[0].name, 'kit');
  const aliases = proposed.data.aliases.map((entry) => `${entry.page}=${entry.alias}`);
  assert.ok(aliases.includes('projects/website/card=the public site'), aliases.join(', '));
  assert.ok(aliases.includes('areas/organizations/pinecrest-land-trust=PLT'), aliases.join(', '));
  assert.match(cogby(box, ['tags', 'suggest', ...base]).out, /Nothing was written/);
  assert.deepEqual(files(), before, 'suggest wrote a file');
  assert.equal(git(box.brain, ['status', '--porcelain']), '', 'suggest left something to commit');
  assert.ok(!fs.existsSync(path.join(box.brain, '.cogby', 'tags.md')));
});

test('an index built before tags existed upgrades in place: no rebuild, and the next sync reads the names', (t) => {
  const box = harbor(t);
  const base = ['--brain', box.brain];
  // As 0.4.0 left it: the same schema version, no tag or alias table, nothing recorded about names.
  const { db: handle } = db.open(box.brain);
  try {
    for (const table of ['tags', 'aliases', 'aliases_fts']) handle.exec(`DROP TABLE ${table}`);
    handle.prepare("DELETE FROM meta WHERE key = 'names'").run();
  } finally { handle.close(); }
  const first = json(box, ['search', 'harbor brain rollout', ...base]);
  assert.equal(first.code, 0, 'a read of the older index works');
  assert.ok(!first.data.results.some((hit) => hit.alias), 'before the next sync, a read answers as 0.4.0');
  const synced = json(box, ['sync', '--quick', ...base]).data;
  assert.equal(synced.rebuilt, false);
  assert.equal(synced.changed, 1, 'only the page that carries names was read again');
  assert.equal(json(box, ['search', 'harbor brain rollout', ...base]).data.results[0].alias, 'Harbor brain rollout');
  assert.equal(json(box, ['tags', ...base]).data.unlisted[0].name, 'field-work');
});

test('after 0.4.0 read a page again or removed one, the next sync makes its tags and other names true again', (t) => {
  const { release } = require('./helpers.cjs');
  const box = harbor(t);
  const old = release(box.dir);
  if (!old) { t.skip('0.4.0 is not in this checkout\'s history'); return; }
  const base = ['--brain', box.brain];
  byHand(box, 'areas/people/ida-lunde.md', '---\ntype: person\ntags: [kit-rollout]\naliases: [Ida L]\n---\n# Ida Lunde\n\nCrew lead.\n');
  assert.equal(cogby(box, ['sync', ...base]).code, 0);
  const rows = () => {
    const { db: handle } = db.open(box.brain);
    try {
      return {
        tags: handle.prepare('SELECT p.slug, t.tag FROM tags t LEFT JOIN pages p ON p.id = t.page_id ORDER BY t.tag').all().map((row) => `${row.slug || '(gone)'}:${row.tag}`),
        aliases: handle.prepare('SELECT p.slug, a.alias FROM aliases a LEFT JOIN pages p ON p.id = a.page_id ORDER BY a.alias').all().map((row) => `${row.slug || '(gone)'}:${row.alias}`),
        words: handle.prepare('SELECT COUNT(*) AS n FROM aliases_fts').get().n,
      };
    } finally { handle.close(); }
  };
  // The card's names change by hand and the person's page is removed; 0.4.0 syncs, knowing no names.
  byHand(box, 'projects/kit-rollout/card.md', CARD.replace('aliases: [Harbor brain rollout, "Crew kit, field edition"]', 'aliases: [Yard kit]').replace('  - field-work', '  - yard-work'));
  fs.rmSync(path.join(box.brain, 'areas', 'people', 'ida-lunde.md'));
  const synced = spawnSync(process.execPath, [path.join(old, 'core', 'brain', 'cli.cjs'), 'sync', ...base], { env: box.env, cwd: box.dir, encoding: 'utf8' });
  assert.equal(synced.status, 0, synced.stderr);
  const left = rows();
  assert.ok(left.tags.includes('projects/kit-rollout/card:field-work') && left.tags.some((row) => row.startsWith('(gone)')), `0.4.0 left the rows as they were: ${left.tags}`);
  // This version's next sync, a quick one: the rows read from the page as it is now, none for the page that is gone.
  assert.equal(cogby(box, ['sync', '--quick', ...base]).code, 0);
  const now = rows();
  assert.deepEqual(now.tags, ['projects/kit-rollout/card:yard-work']);
  assert.deepEqual(now.aliases, ['projects/kit-rollout/card:Yard kit']);
  assert.equal(now.words, 1);
  assert.equal(json(box, ['search', 'Yard kit', ...base]).data.results[0].alias, 'Yard kit');
  // Nothing more to read the next time.
  assert.equal(json(box, ['sync', '--quick', ...base]).data.changed, 0);
});

test('the eval\'s apply-tags joins names into a page\'s frontmatter, keeps the rest, and refuses a folder in a git work tree', (t) => {
  const { withNames, main } = require(path.join(ROOT, 'evals', 'apply-tags.cjs'));
  const before = '---\r\ntype: project\r\naliases: [Old name]\r\nrevision: 3\r\n---\r\n# kit\r\n\r\nBody.\r\n';
  const next = withNames(before, { aliases: ['old name', 'New name, field'], tags: ['Field Work', 'rollout'] });
  assert.equal(next.text, '---\r\ntype: project\r\naliases:\r\n  - Old name\r\n  - New name, field\r\nrevision: 3\r\ntags:\r\n  - field-work\r\n  - rollout\r\n---\r\n# kit\r\n\r\nBody.\r\n');
  assert.deepEqual([next.aliases, next.tags], [1, 2]);
  const parsed = page.parsePage('projects/kit/card.md', next.text);
  assert.deepEqual([parsed.aliases, parsed.tags, parsed.revision], [['Old name', 'New name, field'], ['field-work', 'rollout'], 3]);
  assert.equal(withNames(next.text, { aliases: ['New name, field'], tags: ['rollout'] }), null, 'nothing new: the file is left alone');
  // A brain is a git repository: the script runs on a frozen copy only.
  const box = newBrain(t);
  const proposal = path.join(box.dir, 'proposal.json');
  fs.writeFileSync(proposal, JSON.stringify({ themes: [], pages: {} }));
  assert.throws(() => main(['--brain', box.brain, '--tags', proposal]), /git work tree/);
});
