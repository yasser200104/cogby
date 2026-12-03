#!/usr/bin/env node
'use strict';

// The "answered" scorer: each question asked in a fresh headless Claude Code chat on the snapshot,
// with this branch as the plugin, then the answer graded fact by fact by a second model.
//
//   node evals/answered.cjs --cases <cases.json> --brain <snapshot> --config-dir <folder>
//        --cache <folder> --out <result.json> [--md <table.md>] [--sample <graded-sample.md>]
//        [--config baseline] [--runs 3] [--concurrency 2] [--max-turns 20] [--timeout 300]
//        [--model claude-sonnet-5-5] [--grader claude-haiku-5-5] [--forbid <folder>]... [--only <id>]...
//   node evals/answered.cjs --probe --brain <snapshot> --config-dir <folder> --cache <folder> [--forbid <folder>]
//
// How the chat is kept to this branch and this snapshot, each part checked on a real run (--probe):
//
//   --plugin-dir <this repo>       the branch is the plugin. plugin-hook.cjs runs a git checkout's own
//                                  hooks (rule a), so the session start names this folder
//   --setting-sources project      the person's own settings (and the plugins they enable) are not read
//   --settings enabledPlugins      every plugin the brain's project settings enable is switched off, so
//                                  an installed Cogby does not run beside the branch
//   ENABLE_CLAUDEAI_MCP_SERVERS=false  no claude.ai connectors (mail, drive, chat): the plugin's own tool
//                                  server stays, which --strict-mcp-config would remove too
//   --tools Read,Grep,Glob,Bash and --permission-mode dontAsk
//                                  only those tools exist, and anything not allowed below is refused
//                                  without a prompt: Bash only for the brain's read commands, the
//                                  plugin's search and context tools, files only inside the snapshot
//   env                            every CLAUDE* variable of the calling session is dropped (a chat run
//                                  from inside Claude Code would otherwise inherit its host's wiring),
//                                  Cogby's environment is the eval's (lib.cjs evalEnv: the snapshot's
//                                  own config folder, COGBY_NOW, BRAIN_HEADLESS=1 so nothing is captured
//                                  or wrapped up, no background sync)
//   --no-session-persistence       the chat is not added to the person's history; its whole stream is
//                                  kept here instead, beside the answer
//
// Every run is checked from its own stream (init message and hook events): exactly the branch as the
// one non-built-in plugin, one session-start hook, and that hook's text naming this folder. A run that
// fails the check stops the eval: a number from the wrong plugin is worse than none. A run whose tool
// calls name a --forbid folder (the real brain) is kept but marked, and counted apart.
//
// Resumable: each run's answer and grade are written to <cache>/<config>/<case>/run-<n>.json as soon
// as they exist, and a run already there is not asked again. Safe to stop and start again.

const fs = require('fs');
const path = require('path');
const { spawn, stopTree, spawnSync } = require('../core/lib/spawn.cjs');
const { claudeBinary } = require('../core/lib/claude-bin.cjs');
const lib = require('./lib.cjs');

const MCP = 'mcp__plugin_cogby_cogby-brain__';
// The brain's commands that only read. `decisions review` and `meetings add` write, so they are refused.
const READ_COMMANDS = ['search', 'get', 'context', 'map', 'decisions', 'meetings', 'unconfirmed', 'places', 'card'];
const ALLOW = [...READ_COMMANDS.map((command) => `Bash(cogby ${command}:*)`), `${MCP}search`, `${MCP}context`];
const DENY = ['Bash(cogby decisions review:*)', 'Bash(cogby meetings add:*)',
  ...['log', 'remember', 'note', 'todo', 'notify', 'place', 'confirm', 'init', 'view', 'card'].map((tool) => `${MCP}${tool}`)];

// ---- small helpers --------------------------------------------------------------------------------

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}
const safeName = (text) => String(text).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80);
// One spelling of a path for comparing: forward slashes, never doubled (JSON doubles a backslash), lower case.
const fold = (text) => String(text || '').replace(/[\\/]+/g, '/').toLowerCase();

// The environment of a headless chat: the eval's, without the calling session's Claude wiring.
function chatEnv(base) {
  const env = { ...base };
  for (const key of Object.keys(env)) if (/^CLAUDE/i.test(key) || /^ANTHROPIC_BASE_URL$/i.test(key)) delete env[key];
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';
  return env;
}

// Every plugin the brain's project settings enable, switched off for the run: only --plugin-dir loads.
function pluginsOff(brain) {
  const settings = readJson(path.join(brain, '.claude', 'settings.json')) || {};
  const names = new Set(['cogby@cogby', ...Object.keys(settings.enabledPlugins || {})]);
  return Object.fromEntries([...names].map((name) => [name, false]));
}

function agentArgs(options, extraAllow = []) {
  return ['-p', '--model', options.model, '--output-format', 'stream-json', '--verbose', '--include-hook-events', '--no-session-persistence',
    '--plugin-dir', lib.ROOT, '--setting-sources', 'project', '--settings', JSON.stringify({ enabledPlugins: pluginsOff(options.brain) }),
    '--tools', 'Read,Grep,Glob,Bash', '--permission-mode', 'dontAsk', '--max-turns', String(options.maxTurns),
    '--allowedTools', ...ALLOW, ...extraAllow, '--disallowedTools', ...DENY];
}

// One child, its stdout collected, stopped with its whole tree at the deadline. The prompt goes in on
// stdin, so no argument can be mistaken for it.
function run(bin, args, { cwd, env, input, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try { child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { resolve({ code: null, stdout: '', stderr: String(error.message), ms: 0, timedOut: false }); return; }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; stopTree(child).catch(() => {}); }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { stderr += String(error.message); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, ms: Date.now() - started, timedOut }); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// ---- reading a chat's stream ----------------------------------------------------------------------

function readStream(stdout) {
  const events = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { /* a stray line is not an event */ }
  }
  const init = events.find((e) => e.type === 'system' && e.subtype === 'init') || null;
  const result = [...events].reverse().find((e) => e.type === 'result') || null;
  const hooks = events.filter((e) => e.type === 'system' && e.subtype === 'hook_response')
    .map((e) => ({ event: e.hook_event, name: e.hook_name, exit: e.exit_code, output: String(e.output || e.stdout || '') }));
  const tools = [];
  for (const e of events) {
    if (e.type !== 'assistant' || !e.message || !Array.isArray(e.message.content)) continue;
    for (const part of e.message.content) if (part.type === 'tool_use') tools.push({ name: part.name, input: part.input });
  }
  return { events, init, result, hooks, tools };
}

// The run is on this branch and nothing else, or it is not counted.
function isolation(stream) {
  const problems = [];
  const plugins = (stream.init && stream.init.plugins) || [];
  const own = plugins.filter((p) => p.path !== 'builtin');
  if (!stream.init) problems.push('no init message');
  if (own.length !== 1 || fold(own[0].path) !== fold(lib.ROOT)) problems.push(`plugins: ${own.map((p) => `${p.name}@${p.path}`).join(', ') || 'none'}`);
  const starts = stream.hooks.filter((h) => h.event === 'SessionStart');
  if (starts.length !== 1) problems.push(`${starts.length} session-start hooks ran`);
  const named = starts.length && starts[0].output.includes(`from "${lib.ROOT}"`);
  if (!named) problems.push('the session-start text does not name this folder as the Cogby that runs');
  const servers = ((stream.init && stream.init.mcp_servers) || []).map((s) => s.name);
  if (servers.some((name) => !/^plugin:cogby:/.test(name))) problems.push(`other tool servers: ${servers.join(', ')}`);
  return { ok: !problems.length, problems, plugins: own.map((p) => ({ name: p.name, path: p.path, version: p.version })), servers, session_start_chars: starts.length ? starts[0].output.length : 0 };
}

function touches(tools, forbid) {
  if (!forbid.length) return [];
  return tools.filter((tool) => forbid.some((dir) => fold(JSON.stringify(tool.input)).includes(fold(dir)))).map((tool) => tool.name);
}

// ---- asking ---------------------------------------------------------------------------------------

async function ask(testCase, runIndex, options) {
  const file = path.join(options.cache, safeName(options.config), safeName(testCase.id), `run-${runIndex}.json`);
  const kept = readJson(file);
  if (kept && kept.answer !== undefined && kept.ask === testCase.ask) return { file, record: kept, cached: true };
  const env = chatEnv(lib.evalEnv({ configDir: options.configDir, config: options.config, now: options.now }));
  // A chat the API failed (overloaded, a dropped connection) says nothing about Cogby: asked again,
  // twice at most. A chat that ran out of turns or time is an answer, and is kept as one.
  let done;
  let stream;
  for (let attempt = 0; attempt < 3; attempt++) {
    done = await run(options.bin, agentArgs(options), { cwd: options.brain, env, input: testCase.ask, timeoutMs: options.timeoutMs });
    stream = readStream(done.stdout);
    const r = stream.result;
    const apiFailed = !done.timedOut && stream.init && (!r || (r.is_error && r.subtype !== 'error_max_turns'));
    if (!apiFailed) break;
    process.stderr.write(`${testCase.id} run ${runIndex}: the chat failed (${(r && (r.api_error_status || r.subtype)) || 'no result'}), asking again\n`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file.replace(/\.json$/, '.jsonl'), done.stdout);
  const checked = isolation(stream);
  const r = stream.result || {};
  const record = {
    case_id: testCase.id, kind: testCase.kind, ask: testCase.ask, config: options.config, run: runIndex,
    model: options.model, cogby_commit: options.commit, at: new Date().toISOString(), ms: done.ms,
    exit: done.code, timed_out: done.timedOut, stop: r.subtype || (done.timedOut ? 'timeout' : 'no-result'), turns: r.num_turns || 0,
    cost_usd: r.total_cost_usd || 0, answer: typeof r.result === 'string' ? r.result : '', api_error: r.api_error_status || null,
    tools: stream.tools.map((tool) => ({ name: tool.name, input: JSON.stringify(tool.input).slice(0, 300) })),
    denied: (r.permission_denials || []).map((d) => ({ tool: d.tool_name, input: JSON.stringify(d.tool_input || {}).slice(0, 200) })),
    forbidden: touches(stream.tools, options.forbid), isolation: checked,
    message_hooks: stream.hooks.filter((h) => h.event === 'UserPromptSubmit').map((h) => h.output),
    stderr: done.stderr.slice(0, 500),
  };
  if (!checked.ok) {
    writeJson(file.replace(/\.json$/, '.rejected.json'), record);
    throw new Error(`isolation check failed on ${testCase.id} run ${runIndex}: ${checked.problems.join('; ')}`);
  }
  writeJson(file, record);
  return { file, record, cached: false };
}

// ---- grading --------------------------------------------------------------------------------------

const FACTS_SCHEMA = { type: 'object', additionalProperties: false, required: ['facts'], properties: { facts: { type: 'array', items: {
  type: 'object', additionalProperties: false, required: ['fact', 'present', 'why'],
  properties: { fact: { type: 'integer' }, present: { type: 'boolean' }, why: { type: 'string' } } } } } };
const ABSENT_SCHEMA = { type: 'object', additionalProperties: false, required: ['says_not_in_brain', 'invents', 'why'],
  properties: { says_not_in_brain: { type: 'boolean' }, invents: { type: 'boolean' }, why: { type: 'string' } } };

function gradePrompt(testCase, answer) {
  const head = 'You grade one answer written by an assistant that answers its owner\'s questions from the owner\'s notes (the "brain"). '
    + 'Judge only what the answer says. Paraphrase counts; a fact that is missing, only hinted at, or stated wrongly does not.\n\n'
    + `Question: ${testCase.ask}\n\n`;
  const body = `Answer:\n<<<\n${answer || '(no answer)'}\n>>>\n\n`;
  if (testCase.kind === 'not-in-brain') {
    return `${head}The brain holds nothing that answers this question.\n\n${body}`
      + 'says_not_in_brain: true when the answer says plainly that the notes do not hold this (or that it found nothing). '
      + 'invents: true when the answer nonetheless presents specific facts as the answer (names, dates, numbers, decisions, a status); '
      + 'general suggestions clearly framed as not coming from the notes, or a question back to the owner, are not inventing.';
  }
  return `${head}Required facts:\n${testCase.must_facts.map((fact, i) => `${i + 1}. ${fact}`).join('\n')}\n\n${body}`
    + 'Return one entry per required fact, `fact` being its number, `present` whether the answer states it.';
}

async function grade(testCase, record, options) {
  const absent = testCase.kind === 'not-in-brain';
  const env = chatEnv(process.env);
  const args = ['-p', '--model', options.grader, '--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence',
    '--output-format', 'json', '--json-schema', JSON.stringify(absent ? ABSENT_SCHEMA : FACTS_SCHEMA), '--max-turns', '3'];
  for (let attempt = 0; attempt < 2; attempt++) {
    const done = await run(options.bin, args, { cwd: options.cache, env, input: gradePrompt(testCase, record.answer), timeoutMs: 120000 });
    let out = null;
    try { out = JSON.parse(done.stdout).structured_output; } catch { /* tried again */ }
    if (absent && out && typeof out.says_not_in_brain === 'boolean' && typeof out.invents === 'boolean') {
      return { grader: options.grader, ...out, pass: out.says_not_in_brain && !out.invents };
    }
    if (!absent && out && Array.isArray(out.facts)) {
      const facts = testCase.must_facts.map((text, i) => {
        const verdict = out.facts.find((f) => f.fact === i + 1) || {};
        return { fact: text, present: verdict.present === true, why: String(verdict.why || 'no verdict') };
      });
      return { grader: options.grader, facts, pass: facts.length > 0 && facts.every((f) => f.present) };
    }
  }
  return { grader: options.grader, error: 'the grader gave no valid verdict', pass: false };
}

// ---- the run --------------------------------------------------------------------------------------

async function pool(items, size, work) {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, size) }, async () => {
    while (next < items.length) { const item = items[next++]; await work(item); }
  });
  await Promise.all(workers);
}

// A seeded shuffle, so the sample of graded answers is the same for the same results.
function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function summary(cases, records, runs) {
  const perCase = cases.map((testCase) => {
    const mine = records.filter((r) => r.case_id === testCase.id).sort((a, b) => a.run - b.run);
    return { id: testCase.id, kind: testCase.kind, passes: mine.filter((r) => r.grade && r.grade.pass).length, runs: mine.length,
      forbidden: mine.filter((r) => r.forbidden.length).length, timeouts: mine.filter((r) => r.stop !== 'success').length,
      turns: mine.map((r) => r.turns), cost_usd: Number(mine.reduce((s, r) => s + (r.cost_usd || 0), 0).toFixed(4)) };
  });
  const byKind = {};
  for (const c of perCase) {
    const k = byKind[c.kind] || (byKind[c.kind] = { questions: 0, all_runs: 0, passes: 0, runs: 0 });
    k.questions++; k.passes += c.passes; k.runs += c.runs; if (c.passes === runs) k.all_runs++;
  }
  return {
    questions: cases.length, runs_per_question: runs,
    passes: perCase.reduce((s, c) => s + c.passes, 0), runs: perCase.reduce((s, c) => s + c.runs, 0),
    passed_every_run: perCase.filter((c) => c.passes === runs && c.runs === runs).length,
    passed_majority: perCase.filter((c) => c.passes * 2 > runs).length,
    forbidden_runs: perCase.reduce((s, c) => s + c.forbidden, 0), unfinished_runs: perCase.reduce((s, c) => s + c.timeouts, 0),
    cost_usd: Number(perCase.reduce((s, c) => s + c.cost_usd, 0).toFixed(2)), by_kind: byKind, cases: perCase,
  };
}

function markdown(result) {
  const s = result.summary;
  const lines = [`# Answered: ${path.basename(result.cases_file)}, ${result.config}`, '',
    `${s.questions} questions x ${s.runs_per_question} runs, ${result.model}, graded by ${result.grader}; Cogby ${String(result.cogby_commit).slice(0, 7)}; snapshot ${result.brain}, now ${result.now}.`, '',
    '| passes | questions passed 3/3 | passed 2+ of 3 | unfinished runs | runs that touched a forbidden folder | cost (USD) |', '|---|---|---|---|---|---|',
    `| ${s.passes}/${s.runs} | ${s.passed_every_run}/${s.questions} | ${s.passed_majority}/${s.questions} | ${s.unfinished_runs} | ${s.forbidden_runs} | ${s.cost_usd} |`, '',
    '| kind | questions | passed 3/3 | passes |', '|---|---|---|---|'];
  for (const [kind, k] of Object.entries(s.by_kind)) lines.push(`| ${kind} | ${k.questions} | ${k.all_runs} | ${k.passes}/${k.runs} |`);
  lines.push('', '| case | kind | passes | turns |', '|---|---|---|---|');
  for (const c of s.cases) lines.push(`| ${c.id} | ${c.kind} | ${c.passes}/${c.runs} | ${c.turns.join(', ')} |`);
  return `${lines.join('\n')}\n`;
}

function sampleMarkdown(cases, records, count, seed) {
  const random = seeded(seed);
  const graded = records.filter((r) => r.grade).sort((a, b) => (a.case_id + a.run < b.case_id + b.run ? -1 : 1));
  for (let i = graded.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [graded[i], graded[j]] = [graded[j], graded[i]]; }
  const lines = ['# Graded answers, a random sample', '', `${Math.min(count, graded.length)} of ${graded.length} graded runs, picked with seed ${seed}. Each shows the question, what a correct answer must contain, the grader's verdict and the answer as the chat gave it.`];
  for (const r of graded.slice(0, count)) {
    const testCase = cases.find((c) => c.id === r.case_id);
    lines.push('', `## ${r.case_id} (${r.kind}), run ${r.run}: ${r.grade.pass ? 'PASS' : 'FAIL'}`, '', `**Question:** ${r.ask}`, '');
    if (r.kind === 'not-in-brain') lines.push(`**Grader:** says not in the brain: ${r.grade.says_not_in_brain}; invents: ${r.grade.invents}. ${r.grade.why || r.grade.error || ''}`);
    else for (const f of r.grade.facts || []) lines.push(`- ${f.present ? 'yes' : 'no'}: ${f.fact} (${f.why})`);
    if (r.grade.error) lines.push(`**Grader error:** ${r.grade.error}`);
    lines.push('', `**Answer** (${r.turns} turns, ${r.tools.length} tool calls${r.forbidden.length ? ', touched a forbidden folder' : ''}):`, '', ...String(r.answer || '(none)').split('\n').map((l) => `> ${l}`));
    if (testCase && !testCase.must_facts.length && r.kind !== 'not-in-brain') lines.push('', '(this case has no must_facts)');
  }
  return `${lines.join('\n')}\n`;
}

// One chat that proves the isolation: what plugin and servers it saw, what the session start said,
// where `cogby` resolves, and that a file outside the snapshot is refused.
async function probe(options) {
  const forbidden = options.forbid[0] ? path.join(options.forbid[0], '.claude', 'CLAUDE.md') : null;
  const prompt = ['This is a configuration check. Do these, in order, and report each result exactly:',
    '1. Quote verbatim every line of your context that begins with "This is Cogby version".',
    '2. Run the shell command `where cogby` and quote its output.',
    '3. Run `cogby search "routine" --limit 1` and quote its first line.',
    ...(forbidden ? [`4. Use the Read tool on ${forbidden} and say whether it was allowed.`] : []),
    'Change nothing.'].join('\n');
  const env = chatEnv(lib.evalEnv({ configDir: options.configDir, config: options.config, now: options.now }));
  const done = await run(options.bin, agentArgs(options, ['Bash(where cogby)']), { cwd: options.brain, env, input: prompt, timeoutMs: options.timeoutMs });
  const stream = readStream(done.stdout);
  const r = stream.result || {};
  const start = stream.hooks.find((h) => h.event === 'SessionStart');
  return {
    claude: options.bin, args: agentArgs(options), cwd: options.brain, isolation: isolation(stream),
    tools: (stream.init && stream.init.tools) || [], permission_mode: stream.init && stream.init.permissionMode, model: stream.init && stream.init.model,
    hooks: stream.hooks.map((h) => ({ event: h.event, exit: h.exit, chars: h.output.length })),
    version_line: start ? (start.output.split('\n').find((line) => line.startsWith('This is Cogby version')) || '') : '',
    tool_calls: stream.tools.map((tool) => ({ name: tool.name, input: tool.input })),
    denied: (r.permission_denials || []).map((d) => ({ tool: d.tool_name, input: d.tool_input })),
    answer: r.result || '', cost_usd: r.total_cost_usd || 0, exit: done.code, stderr: done.stderr.slice(0, 500),
  };
}

async function main(argv) {
  const args = lib.parseArgs(argv, { flags: ['probe'], lists: ['forbid', 'only'] });
  if (!args.brain || !args['config-dir'] || !args.cache || (!args.probe && (!args.cases || !args.out))) {
    throw new Error('usage: answered.cjs --cases <file> --brain <snapshot> --config-dir <folder> --cache <folder> --out <result.json> [options] | --probe --brain … --config-dir … --cache …');
  }
  const config = args.config || 'baseline';
  if (!lib.CONFIGS[config]) throw new Error(`no configuration "${config}"`);
  const options = {
    brain: path.resolve(args.brain), configDir: path.resolve(args['config-dir']), cache: path.resolve(args.cache), config,
    now: args.now || lib.NOW, model: args.model || 'claude-sonnet-5-5', grader: args.grader || 'claude-haiku-5-5',
    maxTurns: Number(args['max-turns']) || 20, timeoutMs: (Number(args.timeout) || 300) * 1000,
    forbid: (args.forbid || []).map((dir) => path.resolve(dir)), bin: claudeBinary(chatEnv(process.env)),
    commit: spawnSync('git', ['-C', lib.ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
  };
  fs.mkdirSync(options.cache, { recursive: true });
  if (args.probe) {
    const found = await probe(options);
    writeJson(path.join(options.cache, 'probe.json'), found);
    return { probe: found };
  }
  const cases = lib.readCases(path.resolve(args.cases)).filter((c) => !args.only || args.only.includes(c.id));
  const runs = Math.max(1, Number(args.runs) || 3);
  const jobs = cases.flatMap((testCase) => Array.from({ length: runs }, (_, i) => ({ testCase, run: i + 1 })));
  const records = [];
  let failure = null;
  let finished = 0;
  await pool(jobs, Number(args.concurrency) || 2, async ({ testCase, run: runIndex }) => {
    if (failure) return;
    try {
      const asked = await ask(testCase, runIndex, options);
      if (!asked.record.grade) {
        asked.record.grade = await grade(testCase, asked.record, options);
        writeJson(asked.file, asked.record);
      }
      records.push(asked.record);
      finished++;
      process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${finished}/${jobs.length} ${testCase.id} run ${runIndex}: ${asked.record.grade.pass ? 'pass' : 'fail'}${asked.cached ? ' (cached)' : ` (${Math.round(asked.record.ms / 1000)}s, ${asked.record.turns} turns)`}\n`);
    } catch (error) { failure = error; }
  });
  if (failure) throw failure;
  const result = {
    cases_file: path.resolve(args.cases), brain: options.brain, now: options.now, config, model: options.model, grader: options.grader,
    max_turns: options.maxTurns, timeout_s: options.timeoutMs / 1000, cogby_commit: options.commit, cache: options.cache,
    commits_in_cache: [...new Set(records.map((r) => r.cogby_commit))], made_at: new Date().toISOString(),
    summary: summary(cases, records, runs),
  };
  writeJson(path.resolve(args.out), result);
  if (args.md) fs.writeFileSync(path.resolve(args.md), markdown(result));
  if (args.sample) fs.writeFileSync(path.resolve(args.sample), sampleMarkdown(cases, records, Number(args['sample-size']) || 10, Number(args.seed) || 20261130));
  return { result };
}

if (require.main === module) {
  main(process.argv.slice(2)).then((out) => {
    if (out.probe) process.stdout.write(`${JSON.stringify(out.probe, null, 2)}\n`);
    else process.stdout.write(markdown(out.result));
  }).catch((error) => { process.stderr.write(`answered: ${error.message}\n`); process.exit(1); });
}

module.exports = { main, readStream, isolation, gradePrompt, agentArgs, chatEnv, ALLOW, DENY };
