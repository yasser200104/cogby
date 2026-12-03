'use strict';

// With every memory-map switch set (COGBY_NO_TAGS, COGBY_NO_MAP, COGBY_NO_RICH_SEARCH,
// COGBY_NO_WORKING_MEMORY), Cogby reads a brain exactly as 0.4.0 did: the same session-start text, no
// per-message text, the same search. Checked against 0.4.0 itself, taken from the repository's history
// into a folder of its own, on an invented brain that carries tags, other names and a theme list.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT, newBrain, cogby, hook, release } = require('./helpers.cjs');

const OFF = { COGBY_NO_TAGS: '1', COGBY_NO_MAP: '1', COGBY_NO_RICH_SEARCH: '1', COGBY_NO_WORKING_MEMORY: '1' };
const NOW = '2026-11-30';

function byHand(box, rel, lines) {
  const file = path.join(box.brain, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

// Saltmarsh Co-op, its projects and its people do not exist.
function saltmarsh(t) {
  const box = newBrain(t);
  byHand(box, '.cogby/tags.md', ['# Tags', '', '- **tide-works** — the sea wall and the sluices · also: sea-defences']);
  byHand(box, 'projects/sea-wall/card.md', ['---', 'type: project', 'last-reviewed: 2026-10-01', 'tags: [tide-works]', 'aliases: [Wall repair]', '---',
    '# sea-wall', '', 'Repair the sea wall before the spring tides.', '', '<!-- timeline -->',
    '- **2026-10-01** | survey — Cracks mapped along the east stretch.',
    '- **2026-11-28** | session 2b3c4d5e, owner — Stone ordered from the quarry. [owner · human · confirmed · #tide-works]']);
  byHand(box, 'projects/sluice-gates/card.md', ['---', 'type: project', 'last-reviewed: 2026-11-25', 'tags: [tide-works]', '---',
    '# sluice-gates', '', 'Replace the two sluice gates. See [[projects/sea-wall/card]].', '', '<!-- timeline -->',
    '- **2026-11-29** | session 2b3c4d5e — Gate one lifted out.']);
  byHand(box, 'areas/people/nell-ashby.md', ['---', 'type: person', 'tags: [sea-wall]', '---', '# Nell Ashby', '', 'Site lead on the sea wall.', '', '<!-- timeline -->',
    '- **2026-11-27** | call — Nell wants the stone by Friday.']);
  assert.equal(cogby(box, ['sync', '--brain', box.brain]).code, 0);
  return box;
}

const normal = (text, root) => String(text).split(root).join('<program>').replace(/This is Cogby version \S+,/g, 'This is Cogby version <v>,');

test('with every switch set, the session start, the per-message text and search are 0.4.0\'s', (t) => {
  const box = saltmarsh(t);
  const old = release(box.dir);
  if (!old) { t.skip('0.4.0 is not in this checkout\'s history'); return; }
  const env = { ...box.env, ...OFF, COGBY_NOW: NOW, CLAUDE_PROJECT_DIR: box.brain };
  const payload = JSON.stringify({ cwd: box.brain, session_id: 's1', hook_event_name: 'SessionStart', source: 'startup' });
  const startOf = (root) => normal(spawnSync(process.execPath, [path.join(root, '.claude', 'hooks', 'brain-context.cjs')], { env, cwd: box.brain, encoding: 'utf8', input: payload }).stdout, root);
  const now = startOf(ROOT);
  assert.match(now, /## Latest evidence/);
  assert.equal(now, startOf(old), 'the session start differs from 0.4.0');

  const message = hook(box, 'prompt-pointers', { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'how is the Wall repair going' }, { env: { ...OFF, COGBY_NOW: NOW } });
  assert.equal(message.code, 0, message.err);
  assert.equal(message.out, '', '0.4.0 says nothing per message');

  for (const query of ['sea wall', 'Wall repair', 'tide works stone', 'Nell', 'gate']) {
    for (const extra of [[], ['--json']]) {
      const run = (root) => spawnSync(process.execPath, [path.join(root, 'core', 'brain', 'cli.cjs'), 'search', query, '--brain', box.brain, ...extra], { env, cwd: box.dir, encoding: 'utf8' }).stdout;
      assert.equal(run(ROOT), run(old), `cogby search "${query}" ${extra.join(' ')} differs from 0.4.0`);
    }
  }
});

// The MCP server of a program, given one list of requests: one parsed reply per request.
function serve(root, env, cwd, requests) {
  const input = requests.map((request, index) => JSON.stringify({ jsonrpc: '2.0', id: index + 1, ...request })).join('\n') + '\n';
  const result = spawnSync(process.execPath, [path.join(root, 'core', 'brain', 'cli.cjs'), 'serve', '--mcp'], { env, cwd, encoding: 'utf8', input });
  return result.stdout.trim().split('\n').map((line) => JSON.parse(line));
}

test('with every switch set, the MCP tool list is 0.4.0\'s, and a write given tags writes what 0.4.0 writes', (t) => {
  const box = saltmarsh(t);
  const twin = saltmarsh(t); // the same brain, for 0.4.0 to write on
  const old = release(box.dir);
  if (!old) { t.skip('0.4.0 is not in this checkout\'s history'); return; }
  const envOf = (b) => ({ ...b.env, ...OFF, COGBY_NOW: NOW, CLAUDE_PROJECT_DIR: b.brain });
  const list = (root) => serve(root, envOf(box), box.brain, [{ method: 'tools/list' }])[0].result.tools;
  assert.deepEqual(list(ROOT), list(old), 'the tool list differs from 0.4.0');
  // And with every switch off it is not: the switches are what made them equal.
  assert.notDeepEqual(serve(ROOT, { ...box.env, COGBY_NOW: NOW, CLAUDE_PROJECT_DIR: box.brain }, box.brain, [{ method: 'tools/list' }])[0].result.tools, list(old));

  // A line logged through the MCP tool with tags: 0.4.0 knows no tags and writes the line without them.
  const args = { slug: 'projects/sluice-gates', line: 'Gate two ordered.', source: 'call with the yard', date: '2026-11-30', tags: ['tide-works', 'no-such-tag'], new_tag: true };
  const logged = (root, b) => {
    const [reply] = serve(root, envOf(b), b.brain, [{ method: 'tools/call', params: { name: 'log', arguments: args } }]);
    const { commit, ...rest } = JSON.parse(reply.result.content[0].text);
    return { reply: { ...rest, path: path.relative(b.brain, rest.path) }, page: fs.readFileSync(path.join(b.brain, 'projects', 'sluice-gates', 'card.md'), 'utf8'), list: fs.readFileSync(path.join(b.brain, '.cogby', 'tags.md'), 'utf8') };
  };
  const now = logged(ROOT, box);
  const then = logged(old, twin);
  assert.equal(now.page, then.page, 'the page differs from what 0.4.0 writes');
  assert.match(now.page, /Gate two ordered\./);
  assert.doesNotMatch(now.page, /#tide-works|#no-such-tag/);
  assert.deepEqual(now.reply, then.reply);
  assert.equal(now.list, then.list, 'the tag list was touched');

  // The command refuses the option, as 0.4.0 does.
  const cli = (root) => {
    const run = spawnSync(process.execPath, [path.join(root, 'core', 'brain', 'cli.cjs'), 'log', 'projects/sluice-gates', 'Gate three ordered.', '--source', 'call', '--tags', 'tide-works', '--brain', box.brain], { env: envOf(box), cwd: box.dir, encoding: 'utf8' });
    return { code: run.status, out: run.stdout, err: run.stderr };
  };
  assert.deepEqual(cli(ROOT), cli(old));
});
