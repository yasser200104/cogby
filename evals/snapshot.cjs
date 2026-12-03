#!/usr/bin/env node
'use strict';

// Makes the frozen copy of a brain that every eval runs on, and indexes it with this branch's code.
//
//   node evals/snapshot.cjs --brain <brain> --out <folder> --config-dir <folder>
//        [--exclude <path in the brain>]... [--sources-out <folder>] [--record <file>] [--force]
//
// What is copied is the brain's working files as git sees them: every tracked file as it is on disk
// and every untracked file that is not ignored. So the copy is the brain as its owner has it now,
// edits not yet committed included, and never the index, .cogby/local.json or anything else the
// brain ignores. Times are kept, so a page's date in the index is its real one. `--exclude` leaves a
// folder out (the eval's own questions live in the brain and must not be in the copy it is asked
// about). A folder the brain registered as a source is copied too, beside the snapshot under
// --sources-out, and registered there, so search covers what it covers in the real brain.
//
// The copy is not a git repository and must sit outside every repository: it holds private text.
// It is then indexed, and one session start is run in it with the eval's environment, so whatever a
// first start writes (the AGENTS.md notice, the visit count) is written once, here, and every eval
// call after it reads the same brain. snapshot.json records where it came from: the brain's commit, how many files differ from it, the file count, the exclusions, the index.
// It is written beside the copy (--record, default <folder>/../snapshot.json), not in it: an agent
// asked about the copy should find nothing there that points back at the real brain.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('../core/lib/spawn.cjs');
const { ROOT, HOOK, evalEnv, parseArgs } = require('./lib.cjs');

function git(dir, args) {
  const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, out: result.stdout || '', err: result.stderr || '' };
}

const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const inside = (child, parent) => { const rel = path.relative(fold(parent), fold(child)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

function copyKeepingTimes(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  const stat = fs.statSync(from);
  fs.utimesSync(to, stat.atime, stat.mtime);
}

function main(argv) {
  const args = parseArgs(argv, { flags: ['force'], lists: ['exclude'] });
  if (!args.brain || !args.out || !args['config-dir']) throw new Error('usage: snapshot.cjs --brain <brain> --out <folder> --config-dir <folder> [--exclude <rel>]... [--sources-out <folder>] [--force]');
  const brain = path.resolve(args.brain);
  const out = path.resolve(args.out);
  const sourcesOut = path.resolve(args['sources-out'] || `${out}-sources`);
  const configDir = path.resolve(args['config-dir']);
  if (!fs.existsSync(path.join(brain, '.cogby', 'brain.json'))) throw new Error(`${brain} is not a brain`);
  for (const dir of [out, sourcesOut, configDir]) {
    if (inside(dir, brain) || inside(brain, dir)) throw new Error(`${dir} overlaps the brain`);
    if (inside(dir, ROOT)) throw new Error(`${dir} is inside the plugin repository`);
  }
  // Outside every repository: the nearest existing folder above it must not be in a git work tree.
  let probe = path.dirname(out);
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  if (git(probe, ['rev-parse', '--is-inside-work-tree']).out.trim() === 'true') throw new Error(`${out} would be inside a git repository`);
  if (fs.existsSync(out) || fs.existsSync(sourcesOut)) {
    if (!args.force) throw new Error(`${out} exists: pass --force to make it again`);
    fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    fs.rmSync(sourcesOut, { recursive: true, force: true, maxRetries: 5 });
  }

  const excluded = (args.exclude || []).map((rel) => rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''));
  const listed = git(brain, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (!listed.ok) throw new Error(`git ls-files failed in ${brain}: ${listed.err.trim()}`);
  const files = [...new Set(listed.out.split('\0').filter(Boolean))]
    .filter((rel) => !excluded.some((ex) => rel === ex || rel.startsWith(`${ex}/`)))
    .filter((rel) => { try { return fs.statSync(path.join(brain, rel)).isFile(); } catch { return false; } }) // tracked, deleted on disk
    .sort();
  for (const rel of files) copyKeepingTimes(path.join(brain, rel), path.join(out, rel));

  // Registered sources, copied as they are now and registered in the copy under the same id.
  const local = (() => { try { return JSON.parse(fs.readFileSync(path.join(brain, '.cogby', 'local.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; } })();
  const sources = {};
  const sourceNotes = [];
  for (const [id, entry] of Object.entries(local.sources || {})) {
    if (!entry || typeof entry.path !== 'string' || !fs.existsSync(entry.path)) { sourceNotes.push({ id, copied: false, why: 'folder not found' }); continue; }
    const to = path.join(sourcesOut, id);
    fs.cpSync(entry.path, to, { recursive: true, preserveTimestamps: true });
    sources[id] = { path: to, in_default_search: entry.in_default_search !== false, added: entry.added || null };
    sourceNotes.push({ id, copied: true, in_default_search: entry.in_default_search !== false });
  }
  fs.mkdirSync(path.join(out, '.cogby'), { recursive: true });
  fs.writeFileSync(path.join(out, '.cogby', 'local.json'), `${JSON.stringify({ sources, repos: {} }, null, 2)}\n`);

  // Indexed by this branch, in a child with the eval's environment, as a person's `cogby sync` would.
  fs.mkdirSync(configDir, { recursive: true });
  const env = evalEnv({ configDir });
  const synced = spawnSync(process.execPath, [path.join(ROOT, 'core', 'brain', 'cli.cjs'), 'sync', '--json'], { cwd: out, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (synced.status !== 0) throw new Error(`sync failed: ${synced.stderr || synced.stdout}`);
  const index = JSON.parse(synced.stdout);

  // One session start, so what a first start writes is written now and not during an eval.
  const settle = spawnSync(process.execPath, [HOOK, 'brain-context'], {
    cwd: out, env: { ...env, CLAUDE_PROJECT_DIR: out }, encoding: 'utf8',
    input: JSON.stringify({ cwd: out, session_id: 'snapshot-settle', hook_event_name: 'SessionStart', source: 'startup' }),
  });
  const said = (settle.stdout || '').split(/\r?\n/).filter((line) => /AGENTS\.md|context-index/.test(line));

  const head = git(brain, ['rev-parse', 'HEAD']).out.trim();
  const dirty = git(brain, ['status', '--porcelain', '--untracked-files=all']).out.split(/\r?\n/).filter(Boolean)
    .map((line) => line.slice(3).replace(/^"|"$/g, ''))
    .filter((rel) => !excluded.some((ex) => rel === ex || rel.startsWith(`${ex}/`))).length;
  const record = {
    made_at: new Date().toISOString(), brain, brain_commit: head, changed_since_commit: dirty,
    files: files.length, excluded, sources: sourceNotes,
    index: { pages: index.pages, scanned: index.scanned, changed: index.changed, synced_at: index.synced_at },
    cogby: { root: ROOT, commit: git(ROOT, ['rev-parse', 'HEAD']).out.trim() },
    first_start: { code: settle.status, said },
  };
  const recordFile = path.resolve(args.record || path.join(path.dirname(out), 'snapshot.json'));
  if (inside(recordFile, out) || inside(recordFile, brain) || inside(recordFile, ROOT)) throw new Error(`${recordFile} must be outside the copy, the brain and the repository`);
  fs.writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`);
  return { ...record, record: recordFile };
}

if (require.main === module) {
  try {
    const record = main(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`snapshot: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { main };
