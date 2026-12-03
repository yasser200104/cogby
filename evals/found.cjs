#!/usr/bin/env node
'use strict';

// The "found" scorer: what is put in front of the agent with no effort from it, and what its first
// search returns, scored against what each question needs. No model.
//
//   node evals/found.cjs --cases <cases.json> --brain <snapshot> --config-dir <folder> --out <result.json>
//        [--config <name>]... [--md <table.md>] [--runs 2] [--now 2026-11-30]
//
// For each case, in each configuration (a named set of the off switches, lib.cjs CONFIGS):
//
//   start     the session-start text: every SessionStart hook the plugin declares, run through
//             plugin-hook.cjs with the snapshot as the folder, exactly as Claude Code runs it
//   message   the per-message text: every UserPromptSubmit hook the plugin declares, given the ask.
//             A plugin that declares none (0.4.0) puts nothing there, and that is what is scored
//   given     the two together: what the agent has before it does anything
//   search    `cogby search "<ask>"`, top 5, the agent's first pull
//
// Scored per text (lib.cjs score): must-pages named, required lines shown (the date AND six words in a
// row of the line the case's evidence quotes, lib.cjs requiredLines), other pages named (noise); for a
// not-in-brain case, whether the per-message text stayed empty (silent_ok); its size in characters
// and estimated tokens (characters / 4); and the milliseconds each call took. Start, message and
// given are each scored, so what each half earns is seen apart.
//
// Deterministic: the whole run is made --runs times (default 2) and every result but the
// milliseconds must be identical, or the script says where they differ and exits 1. Each call gets a
// session id of its own, so nothing one call remembers (a pointer already shown) reaches the next;
// the id is replaced by <session> in what is kept, and the files it left in the snapshot are removed.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('../core/lib/spawn.cjs');
const lib = require('./lib.cjs');

const TOP = 5;

// The hooks the plugin declares for one event, as the names plugin-hook.cjs takes. A command that does
// not go through plugin-hook.cjs cannot be run faithfully here, so it stops the run.
function declared(event) {
  const manifest = JSON.parse(fs.readFileSync(path.join(lib.ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  const names = [];
  for (const group of (manifest.hooks && manifest.hooks[event]) || []) {
    // SessionStart groups may be limited to a source; the eval's session is a fresh start.
    if (event === 'SessionStart' && group.matcher && !new RegExp(`^(?:${group.matcher})$`).test('startup')) continue;
    for (const entry of group.hooks || []) {
      if (entry.type !== 'command') continue;
      const named = /plugin-hook\.cjs"?\s+([a-z][a-z0-9-]*)/.exec(entry.command || '');
      if (!named) throw new Error(`${event} hook "${entry.command}" does not go through plugin-hook.cjs`);
      names.push(named[1]);
    }
  }
  return names;
}

// What Claude Code adds to the conversation from one hook: nothing on a failure; the
// additionalContext of a JSON reply; otherwise the plain output.
function contextFrom(result) {
  if (result.status !== 0) return '';
  const out = String(result.stdout || '');
  try {
    const data = JSON.parse(out.trim());
    if (data && typeof data === 'object') return String((data.hookSpecificOutput && data.hookSpecificOutput.additionalContext) || '');
  } catch { /* plain text */ }
  return out.replace(/\s+$/, '');
}

function runHooks(names, payload, { brain, env }) {
  const texts = [];
  const ms = [];
  for (const name of names) {
    const started = process.hrtime.bigint();
    const result = spawnSync(process.execPath, [lib.HOOK, name], {
      cwd: brain, env: { ...env, CLAUDE_PROJECT_DIR: brain }, encoding: 'utf8', input: JSON.stringify({ cwd: brain, ...payload }), timeout: 60000,
    });
    ms.push(Number(process.hrtime.bigint() - started) / 1e6);
    const text = contextFrom(result);
    if (text) texts.push(text);
  }
  return { text: texts.join('\n'), ms: ms.reduce((a, b) => a + b, 0) };
}

function runSearch(ask, { brain, env }) {
  const started = process.hrtime.bigint();
  const result = spawnSync(process.execPath, [lib.CLI, 'search', ask, '--json', '--limit', String(TOP)], { cwd: brain, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60000 });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  let data = null;
  try { data = JSON.parse(result.stdout); } catch { /* scored as empty, and said */ }
  const results = (data && Array.isArray(data.results) ? data.results : []).slice(0, TOP);
  // One line per hit, the way an agent reads them: the page, then what the hit shows of it, and under
  // it any dated lines the hit carries (`lines`, as a later search may add). Dates of the page itself
  // (updated_at, index_as_of) are not lines of it and are left out. Joined with " · ", never " | ",
  // so the join cannot make a mentioned date look like the date of a line (lib.cjs datesOf).
  const shownLine = (line) => (typeof line === 'string' ? line
    : line && line.date ? `${line.date} | ${line.text || line.summary || ''}` : JSON.stringify(line));
  const text = results.map((hit) => [
    [`- ${hit.source && hit.source !== 'brain' ? `${hit.source}:` : ''}${hit.slug}`, hit.heading, hit.snippet].filter(Boolean).join(' · '),
    ...(Array.isArray(hit.lines) ? hit.lines.map((line) => `  ${shownLine(line)}`) : []),
  ].join('\n')).join('\n');
  return { text, ms, error: data ? null : (result.stderr || result.stdout || '').trim().slice(0, 300), results: results.map((hit) => ({ source: hit.source, slug: hit.slug, match: hit.match })) };
}

const sizes = (text) => ({ chars: text.length, tokens: lib.tokens(text) });

function scoreCase(rawCase, { brain, env, known, starts, messages, prefix }) {
  // Which line each required date stands for, read once from the brain (lib.cjs requiredLines).
  const testCase = rawCase.must_lines ? rawCase : lib.withRequiredLines(brain, [rawCase], known).cases[0];
  const id = `${prefix}-${testCase.id}`.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 120);
  const scrub = (text) => text.split(id).join('<session>');
  const start = runHooks(starts, { session_id: id, hook_event_name: 'SessionStart', source: 'startup' }, { brain, env });
  const message = runHooks(messages, { session_id: id, hook_event_name: 'UserPromptSubmit', prompt: testCase.ask }, { brain, env });
  const search = runSearch(testCase.ask, { brain, env });
  const startText = scrub(start.text);
  const messageText = scrub(message.text);
  const given = [startText, messageText].filter(Boolean).join('\n\n');
  const notInBrain = testCase.kind === 'not-in-brain';
  return {
    id: testCase.id, kind: testCase.kind, ask: testCase.ask,
    given: lib.score(given, testCase, known, brain),
    start: { ...lib.score(startText, testCase, known, brain), ...sizes(startText) },
    // For a not-in-brain case: silent, or at least saying the brain has nothing under the name the ask
    // gives (the map's own line, map-for.cjs render), so the pages beside it are not taken for it.
    message: {
      ...lib.score(messageText, testCase, known, brain), ...sizes(messageText), text: messageText,
      ...(notInBrain ? { silent_ok: messageText === '', said_absent: /^Nothing in the brain under /m.test(messageText) } : {}),
    },
    search: { ...lib.score(search.text, testCase, known, brain), results: search.results, ...(search.error ? { error: search.error } : {}) },
    start_text: startText,
    ms: { start: Math.round(start.ms), message: Math.round(message.ms), search: Math.round(search.ms) },
  };
}

const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
const sum = (list) => list.reduce((a, b) => a + b, 0);

function totals(cases) {
  const of = (part, field) => sum(cases.map((c) => c[part][field]));
  const nib = cases.filter((c) => c.kind === 'not-in-brain');
  const part = (name) => ({ pages: [of(name, 'pages_found'), of(name, 'pages_total')], lines: [of(name, 'lines_found'), of(name, 'lines_total')], noise: of(name, 'noise') });
  return {
    cases: cases.length,
    // The session start and the per-message text apart, then together ("given", the older column):
    // what each half earns, and what the agent has before it does anything.
    start: part('start'),
    message: part('message'),
    given: part('given'),
    search: part('search'),
    message_noise: of('message', 'noise'),
    // The session-start text is the same for every case: how many pages it names at all.
    start_pages_named: cases.length ? cases[0].start.pages_found + cases[0].start.noise : 0,
    silent_ok: [nib.filter((c) => c.message.silent_ok).length, nib.length],
    said_absent: [nib.filter((c) => c.message.said_absent).length, nib.length],
    start_tokens: cases.length ? Math.max(...cases.map((c) => c.start.tokens)) : 0,
    start_chars: cases.length ? Math.max(...cases.map((c) => c.start.chars)) : 0,
    message_tokens: { mean: cases.length ? Math.round(of('message', 'tokens') / cases.length) : 0, max: cases.length ? Math.max(...cases.map((c) => c.message.tokens)) : 0 },
    ms_median: { start: median(cases.map((c) => c.ms.start)), message: median(cases.map((c) => c.ms.message)), search: median(cases.map((c) => c.ms.search)) },
  };
}

// Everything but the milliseconds, for the determinism check.
const stable = (configs) => JSON.stringify(configs, (key, value) => (key === 'ms' || key === 'ms_median' ? undefined : value));

function firstDifference(a, b) {
  for (const name of Object.keys(a)) {
    for (let i = 0; i < a[name].cases.length; i++) {
      if (stable({ x: a[name].cases[i] }) !== stable({ x: b[name].cases[i] })) return `${name} / ${a[name].cases[i].id}`;
    }
  }
  return 'totals';
}

function cleanUp(brain, prefix) {
  const visit = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name.startsWith(prefix)) fs.rmSync(full, { force: true });
    }
  };
  visit(path.join(brain, '.cogby', 'self', '.gateway'));
}

const frac = ([a, b]) => `${a}/${b}`;

function markdown(result) {
  const lines = [`# Found: ${path.basename(result.cases_file)} (${result.totals_of} cases)`, '',
    `Snapshot ${result.brain}, now ${result.now}, Cogby ${result.cogby_commit.slice(0, 7)}${result.dirty ? ' (uncommitted changes)' : ''}, ${result.runs} identical runs.`,
    `Per-message hooks declared: ${result.hooks.UserPromptSubmit.length ? result.hooks.UserPromptSubmit.join(', ') : 'none'}.`, '',
    '| config | start pages | start lines | start noise | message pages | message lines | message noise | given pages | given lines | given noise | search pages | search lines | search noise | not-in-brain silent | not-in-brain spoke, said absent | start tokens | message tokens (mean/max) | ms start / message / search |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const [name, config] of Object.entries(result.configs)) {
    const t = config.totals;
    const cells = (p) => `${frac(p.pages)} | ${frac(p.lines)} | ${p.noise}`;
    lines.push(`| ${name} | ${cells(t.start)} | ${cells(t.message)} | ${cells(t.given)} | ${cells(t.search)} | ${frac(t.silent_ok)} | ${frac(t.said_absent || [0, 0])} | ${t.start_tokens} | ${t.message_tokens.mean}/${t.message_tokens.max} | ${t.ms_median.start} / ${t.ms_median.message} / ${t.ms_median.search} |`);
  }
  lines.push('', '"start" is the session-start text, "message" the per-message text, "given" the two together (the older column). Lines are the required lines of the must-pages: a line counts when its date and six of its words in a row are shown under its page (the line a case\'s evidence quotes). Noise is other pages named, summed over the cases. Milliseconds are medians per call.');
  if (result.line_rule) lines.push('', `Required lines resolved: ${Object.entries(result.line_rule).map(([how, n]) => `${n} by ${how}`).join(', ')}.`);
  for (const [name, config] of Object.entries(result.configs)) {
    lines.push('', `<details><summary>${name}, per case</summary>`, '', '| case | kind | start pages | start lines | message pages | message lines | given pages | given lines | search pages | search lines | message chars |', '|---|---|---|---|---|---|---|---|---|---|---|');
    const pl = (p) => `${p.pages_found}/${p.pages_total} | ${p.lines_found}/${p.lines_total}`;
    for (const c of config.cases) lines.push(`| ${c.id} | ${c.kind} | ${pl(c.start)} | ${pl(c.message)} | ${pl(c.given)} | ${pl(c.search)} | ${c.message.chars} |`);
    lines.push('', '</details>');
  }
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const args = lib.parseArgs(argv, { lists: ['config'] });
  if (!args.cases || !args.brain || !args['config-dir'] || !args.out) throw new Error('usage: found.cjs --cases <file> --brain <snapshot> --config-dir <folder> --out <result.json> [--config <name>]... [--md <file>] [--runs 2]');
  const brain = path.resolve(args.brain);
  const configs = args.config && args.config.length ? args.config : ['baseline'];
  for (const name of configs) if (!lib.CONFIGS[name]) throw new Error(`no configuration "${name}"`);
  const runs = Math.max(1, Number(args.runs) || 2);
  const now = args.now || lib.NOW;
  const known = lib.knownPages(brain);
  const resolved = lib.withRequiredLines(brain, lib.readCases(path.resolve(args.cases)), known);
  const cases = resolved.cases;
  const lineRule = {};
  for (const c of cases) for (const how of Object.values(c.line_how)) lineRule[how] = (lineRule[how] || 0) + 1;
  const hooks = { SessionStart: declared('SessionStart'), UserPromptSubmit: declared('UserPromptSubmit') };
  const warnings = [...resolved.warnings];
  for (const c of cases) for (const slug of c.must_pages) if (!known.has(lib.pageKey(slug))) warnings.push(`${c.id}: must-page ${slug} is not a page of the snapshot`);

  const passes = [];
  for (let run = 0; run < runs; run++) {
    const prefix = `eval-${crypto.randomBytes(3).toString('hex')}`;
    const pass = {};
    try {
      for (const name of configs) {
        const env = lib.evalEnv({ configDir: args['config-dir'], config: name, now });
        // A session id per configuration too: the map is shown once a session, so a configuration
        // run after another under the same id would find its pages already shown.
        const scored = cases.map((testCase) => scoreCase(testCase, { brain, env, known, starts: hooks.SessionStart, messages: hooks.UserPromptSubmit, prefix: `${prefix}-${name}` }));
        // The session-start text is the same for every case (the ask is not known yet): kept once,
        // with how many distinct texts there were, which is 1 unless something leaked between calls.
        const startTexts = [...new Set(scored.map((c) => c.start_text))];
        for (const c of scored) delete c.start_text;
        pass[name] = { switches: lib.CONFIGS[name], totals: totals(scored), start_texts: startTexts.length, start_text: startTexts[0] || '', cases: scored };
        process.stderr.write(`run ${run + 1}/${runs} ${name}: given pages ${frac(pass[name].totals.given.pages)}, lines ${frac(pass[name].totals.given.lines)}, search pages ${frac(pass[name].totals.search.pages)}\n`);
      }
    } finally { cleanUp(brain, prefix); }
    passes.push(pass);
  }
  const deterministic = passes.every((pass) => stable(pass) === stable(passes[0]));
  const head = spawnSync('git', ['-C', lib.ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const dirty = !!spawnSync('git', ['-C', lib.ROOT, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.trim();
  const result = {
    cases_file: path.resolve(args.cases), brain, now, runs, deterministic, cogby_commit: head, dirty, hooks, warnings, line_rule: lineRule,
    totals_of: cases.length, made_at: new Date().toISOString(), configs: passes[0],
    ...(deterministic ? {} : { first_difference: firstDifference(passes[0], passes.find((pass) => stable(pass) !== stable(passes[0]))) }),
  };
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(path.resolve(args.out), `${JSON.stringify(result, null, 2)}\n`);
  const md = markdown(result);
  if (args.md) fs.writeFileSync(path.resolve(args.md), md);
  return { result, md };
}

if (require.main === module) {
  try {
    const { result, md } = main(process.argv.slice(2));
    process.stdout.write(md);
    for (const warning of result.warnings) process.stderr.write(`warning: ${warning}\n`);
    if (!result.deterministic) { process.stderr.write(`found: runs differ (first at ${result.first_difference})\n`); process.exit(1); }
  } catch (error) {
    process.stderr.write(`found: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { main, declared, contextFrom, scoreCase, totals };
