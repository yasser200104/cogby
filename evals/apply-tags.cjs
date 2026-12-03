#!/usr/bin/env node
'use strict';

// Puts a proposed set of tags and other names on a frozen copy of a brain, for an eval.
//
//   node evals/apply-tags.cjs --brain <snapshot> --tags <proposal.json> [--config-dir <folder>] [--dry-run]
//
// The proposal:
//   { "themes": [{ "name": "hiring", "meaning": "…", "also": ["recruiting"] }],
//     "pages":  { "projects/payroll/card": { "aliases": ["…"], "tags": ["hiring"] } } }
//
// Each theme goes on the brain's list (.cogby/tags.md, through core/brain/tags.cjs, so the file is
// the one `cogby tags add` writes). Each page gets `aliases:` and `tags:` in its frontmatter, joined
// with what it already carries; nothing else in the file changes, and its modified time is put back,
// so the page's date in the index stays its real one. With --config-dir the copy's index is then
// synced, in the eval's own environment (evals/lib.cjs evalEnv).
//
// Only ever on a copy: a folder inside a git work tree is refused, and a brain is one (snapshot.cjs
// makes its copy outside every repository). Paths are arguments: nothing here knows whose brain it is.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('../core/lib/spawn.cjs');
const { ROOT, CLI, evalEnv, parseArgs } = require('./lib.cjs');
const page = require('../core/brain/page.cjs');
const { readList } = require('../core/lib/frontmatter.cjs');

const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const inside = (child, parent) => { const rel = path.relative(fold(parent), fold(child)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

function inGitTree(dir) {
  const result = spawnSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
  return result.status === 0 && String(result.stdout).trim() === 'true';
}

function readProposal(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  const themes = (Array.isArray(data.themes) ? data.themes : []).map((theme, i) => {
    if (!theme || typeof theme.name !== 'string' || typeof theme.meaning !== 'string' || !theme.meaning.trim()) throw new Error(`theme ${i + 1}: needs a name and a meaning`);
    return { name: theme.name, meaning: theme.meaning, also: Array.isArray(theme.also) ? theme.also.map(String) : [] };
  });
  const pages = data.pages && typeof data.pages === 'object' && !Array.isArray(data.pages) ? data.pages : {};
  for (const [slug, entry] of Object.entries(pages)) {
    if (!entry || typeof entry !== 'object') throw new Error(`${slug}: expected { aliases, tags }`);
    for (const key of ['aliases', 'tags']) if (entry[key] !== undefined && !Array.isArray(entry[key])) throw new Error(`${slug}: ${key} must be a list`);
  }
  return { themes, pages };
}

// One page's frontmatter with the proposed names joined in. Returns null when nothing changes.
function withNames(text, entry) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const { fmRaw, body } = page.splitFrontmatter(page.lf(text));
  const had = { aliases: readList(fmRaw, 'aliases'), tags: readList(fmRaw, 'tags') };
  const seen = new Set(had.aliases.map(page.nameKey));
  const aliases = [...had.aliases];
  for (const alias of entry.aliases || []) { const k = page.nameKey(alias); if (k && !seen.has(k)) { seen.add(k); aliases.push(page.oneLine(alias)); } }
  const tags = page.tagList([...had.tags, ...(entry.tags || [])]);
  const addedAliases = aliases.length - had.aliases.length;
  const addedTags = tags.filter((tag) => !page.tagList(had.tags).includes(tag)).length;
  if (!addedAliases && !addedTags) return null;
  let fm = fmRaw == null ? '' : fmRaw;
  if (addedAliases) fm = page.setBlock(fm, 'aliases', aliases);
  if (addedTags) fm = page.setBlock(fm, 'tags', tags);
  fm = fm.replace(/^\n+/, '');
  return { text: `---\n${fm}\n---\n${body}`.replace(/\n/g, eol), aliases: addedAliases, tags: addedTags };
}

function main(argv) {
  const args = parseArgs(argv, { flags: ['dry-run'] });
  if (!args.brain || !args.tags) throw new Error('usage: apply-tags.cjs --brain <snapshot> --tags <proposal.json> [--config-dir <folder>] [--dry-run]');
  const brain = path.resolve(args.brain);
  if (!fs.existsSync(path.join(brain, '.cogby', 'brain.json'))) throw new Error(`${brain} is not a brain`);
  if (inside(brain, ROOT)) throw new Error(`${brain} is inside the plugin repository`);
  if (inGitTree(brain)) throw new Error(`${brain} is in a git work tree: this runs on a frozen copy only (evals/snapshot.cjs makes one)`);
  const proposal = readProposal(path.resolve(args.tags));
  const dry = !!args['dry-run'];
  const report = { brain, dry_run: dry, themes: { added: [], refused: [] }, pages: { changed: 0, aliases: 0, tags: 0, missing: [], unchanged: 0 }, unknown_tags: [] };

  // The list first, so every tag a page is given below is a known one.
  const tags = require('../core/brain/tags.cjs');
  for (const theme of proposal.themes) {
    if (dry) { report.themes.added.push(page.tagName(theme.name)); continue; }
    try {
      const done = tags.add(brain, theme.name, theme.meaning, { also: theme.also });
      if (done.status !== 'unchanged') report.themes.added.push(done.tag);
    } catch (error) { report.themes.refused.push({ name: theme.name, why: error.message }); }
  }
  const known = new Set();
  for (const theme of proposal.themes) { known.add(page.tagName(theme.name)); for (const spelling of theme.also) known.add(page.tagName(spelling)); }

  for (const [slug, entry] of Object.entries(proposal.pages)) {
    const rel = `${slug.replace(/\\/g, '/').replace(/\.md$/i, '')}.md`;
    const file = path.join(brain, ...rel.split('/'));
    if (!inside(file, brain) || !fs.existsSync(file)) { report.pages.missing.push(slug); continue; }
    for (const tag of page.tagList(entry.tags || [])) {
      // A page's name is a tag too: projects/<name>, areas/<name>, areas/people|organizations/<name>.
      const named = [`projects/${tag}/card.md`, `projects/${tag}.md`, `areas/${tag}/card.md`, `areas/${tag}.md`, `areas/people/${tag}.md`, `areas/organizations/${tag}.md`, `archive/${tag}/card.md`]
        .some((candidate) => fs.existsSync(path.join(brain, ...candidate.split('/'))));
      if (!known.has(tag) && !named && !report.unknown_tags.includes(tag)) report.unknown_tags.push(tag);
    }
    const stat = fs.statSync(file);
    const next = withNames(fs.readFileSync(file, 'utf8'), entry);
    if (!next) { report.pages.unchanged++; continue; }
    report.pages.changed++;
    report.pages.aliases += next.aliases;
    report.pages.tags += next.tags;
    if (dry) continue;
    fs.writeFileSync(file, next.text);
    fs.utimesSync(file, stat.atime, stat.mtime);
  }

  if (!dry && args['config-dir']) {
    const env = evalEnv({ configDir: path.resolve(args['config-dir']) });
    const synced = spawnSync(process.execPath, [CLI, 'sync', '--json'], { cwd: brain, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (synced.status !== 0) throw new Error(`sync failed: ${synced.stderr || synced.stdout}`);
    const stats = JSON.parse(synced.stdout);
    report.sync = { pages: stats.pages, changed: stats.changed, rebuilt: stats.rebuilt, synced_at: stats.synced_at };
  }
  return report;
}

if (require.main === module) {
  try {
    process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`apply-tags: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { main, withNames };
