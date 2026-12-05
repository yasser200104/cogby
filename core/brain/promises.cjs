'use strict';

// `cogby promises`: what was promised, by the owner and to the owner, read from the brain.
//
// A promise is not stored anywhere of its own. It is an active fact of kind `commitment` on any page
// of the brain: "Mira will send the audit notes by 2026-12-07." on areas/people/mira, row 2. This
// file reads those rows and says of each who promised, in which direction, what, and by when; it is
// named by its page and row, `areas/people/mira#2`.
//
// Closing one goes through the page it is on, like every other write to a page (write.cjs writePage):
//   - kept, or dropped: the row stays in the table, its status `expired <day>`, and a dated line on
//     the same page says which it was ("Promise kept: …", "Promise dropped: …"). No command expired a
//     fact before this one: `expire` below is the smallest that does, and only for a commitment;
//   - a new date: the same promise saved again with the date changed, replacing the old row
//     (`remember --replaces`), so the old date stays on the page, superseded.
// Each needs a source, as `log` does. Nothing is deleted, and a closed promise is no longer listed.

const { BrainError } = require('./db.cjs');
const brainLib = require('./brain.cjs');
const page = require('./page.cjs');

const pad = (n) => String(n).padStart(2, '0');
const isoDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const key = (text) => String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();

// [[Mira]] and [[areas/people/mira|Mira]] read as the words a person sees.
const plain = (text) => String(text || '').replace(/\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, '$2').replace(/\[\[([^\]|\n]+)\]\]/g, '$1');
// "<Subject> will …", "<Subject> promised (to) …": whoever comes before the verb, up to six words
// ("Tomas", "The Acme team", "PMs and tech leads"), with no comma or colon among them.
const WILL_RE = /^((?:[^\s,;:]+\s+){0,5}?[^\s,;:]+)\s+(?:will|promised(?:\s+to)?|has\s+promised\s+to|have\s+promised\s+to|agreed\s+to|committed\s+to)\s+(\S.*)$/iu;
// "<Name> to …" is read more narrowly, because "Reply to Tomas" opens the same way: the subject is
// a name (one to four capitalised words), what follows is a verb, and a lone word that is itself
// an instruction ("Send to finance") is not a subject unless the brain knows it as a name.
const TO_RE = /^(I|We|Cogby|\p{Lu}[\p{L}\p{N}'’.&-]*(?:\s+\p{Lu}[\p{L}\p{N}'’.&-]*){0,3})\s+to\s+(\p{Ll}\S*.*)$/u;
const INSTRUCTIONS = new Set(['send', 'reply', 'talk', 'speak', 'write', 'go', 'get', 'give', 'report', 'respond', 'reach', 'deliver', 'present', 'return', 'move', 'add', 'share', 'forward', 'escalate', 'submit', 'hand', 'call', 'email', 'apply', 'listen', 'introduce', 'explain', 'show', 'ship', 'migrate', 'switch', 'upgrade', 'commit', 'agree', 'talk', 'remind', 'point', 'refer', 'stick', 'need', 'try', 'start', 'continue', 'remember', 'plan', 'decide', 'learn', 'respond', 'look', 'push', 'pull', 'bring', 'take', 'post', 'publish', 'transfer', 'pay', 'up', 'due']);
// The day a promise is due is written in its words: "… by 2026-12-07".
const DUE_RE = /\b(?:by|before|on|due)\s+(\d{4}-\d{2}-\d{2})\b/gi;
const DUE_TAIL_RE = /\s+(?:by|before|on|due)\s+\d{4}-\d{2}-\d{2}\s*\.?\s*$/i;
const SELF_RE = /^(?:i|we|cogby)$/i;

function dueIn(claim) {
  let last = '';
  for (const match of String(claim).matchAll(DUE_RE)) if (page.isDate(match[1])) last = match[1];
  return last;
}

// One commitment read as a promise. `names` is what the brain knows: the owner's names and the
// titles of the people's pages.
function reading(fact, names) {
  const claim = plain(fact.claim).trim();
  const isOwner = (name) => SELF_RE.test(name) || names.owner.some((own) => key(own) === key(name) || key(own).split(' ')[0] === key(name));
  const known = (name) => isOwner(name) || names.people.some((person) => key(person) === key(name) || key(person).split(' ')[0] === key(name));
  const personPage = /^areas\/people\//i.test(fact.page);
  let who = '';
  let rest = claim;
  const will = WILL_RE.exec(claim);
  const to = will ? null : TO_RE.exec(claim);
  if (will) { who = will[1]; rest = will[2]; }
  else if (to && (known(to[1]) || /\s/.test(to[1]) || !INSTRUCTIONS.has(to[1].toLowerCase()))) { who = to[1]; rest = to[2]; }
  // Whoever is named and is not the owner promised it to the owner; the owner's own, and a claim
  // with nobody in it, are the owner's to keep.
  let dir;
  if (who) dir = isOwner(who) ? 'out' : 'in';
  else if (personPage && !isOwner(fact.page_title)) { who = fact.page_title; dir = 'in'; }
  else dir = 'out';
  const what = rest.replace(DUE_TAIL_RE, '').replace(/[\s.,;]+$/, '').trim().replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  const due = dueIn(claim) || (page.isDate(fact.valid_until || '') ? fact.valid_until : '');
  // Who the owner promised it to, when the page says: a promise of the owner's kept on a person's page.
  const toWhom = dir === 'out' && personPage && !isOwner(fact.page_title) ? fact.page_title : '';
  return { who: SELF_RE.test(who) ? (names.owner[0] || who) : who, dir, what, due, to: toWhom };
}

// The owner's names (USER.md) and the titles of the people's pages.
function knownNames(brain, db) {
  let owner = [];
  try { owner = require('./dream.cjs').ownerNames(brain).filter((name) => name && !/^\[.*\]$/.test(name)); } catch { owner = []; }
  const people = db.prepare("SELECT title FROM pages WHERE source_id = 'brain' AND slug LIKE 'areas/people/%'").all().map((row) => row.title).filter(Boolean);
  return { owner, people };
}

// Every open promise, the soonest due first and the undated last. A read: the index as it is.
function list(brain, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const today = isoDay(now);
  return brainLib.withIndex(brain, (db) => {
    const names = knownNames(brain, db);
    const rows = db.prepare(
      `SELECT p.slug, p.title, f.row_num, f.claim, f.valid_until, f.source FROM facts f JOIN pages p ON p.id = f.page_id
        WHERE p.source_id = 'brain' AND f.kind = 'commitment' AND f.superseded_by IS NULL AND f.expired_at IS NULL AND f.retracted_at IS NULL
        ORDER BY p.slug, f.row_num`,
    ).all();
    return rows.map((row) => {
      const read = reading({ claim: row.claim, valid_until: row.valid_until, page: row.slug, page_title: row.title }, names);
      const late = !!read.due && read.due < today;
      return {
        id: `${row.slug}#${row.row_num}`, page: row.slug, page_title: row.title, row: row.row_num,
        what: read.what, who: read.who, dir: read.dir, due: read.due, source: row.source || '',
        late, days_late: late ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${read.due}T00:00:00Z`)) / 86400000) : 0,
        ...(read.to ? { to: read.to } : {}),
      };
    }).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || a.page.localeCompare(b.page) || a.row - b.row);
  });
}

// What My view needs: the same list.
const forView = (brain, now = new Date()) => list(brain, { now });

// A promise is named by its page and row: areas/people/mira#2 (the page's own `promise:` prefix is passed over).
function parseId(id) {
  const match = /^(?:promise:)?(.+)#(\d+)$/.exec(String(id || '').trim());
  if (!match) throw new BrainError('BAD_ID', `"${id || ''}" does not name a promise.`, 'A promise is its page and row, like areas/people/mira#2. `cogby promises` lists them.');
  return { slug: match[1].replace(/\.md$/i, ''), row: Number(match[2]) };
}

function sourceOf(options, command) {
  const text = page.cleanSource(options.source);
  if (!text) throw new BrainError('SOURCE_REQUIRED', `promises ${command} needs a source: where this comes from.`, 'Add --source "<evidence>", for example --source "call with Mira 2026-12-04" or --source "My view".');
  return text;
}

// The fact as the page's file holds it now, or a refusal that says why it is not an open promise.
function openOn(parsed, row) {
  const fact = parsed.facts.find((entry) => entry.row === row);
  if (!fact || fact.kind !== 'commitment') throw new BrainError('NO_PROMISE', `No promise #${row} on ${parsed.slug}.`, '`cogby promises` lists the open ones.');
  if (!page.isActive(fact)) throw new BrainError('NOT_OPEN', `Promise #${row} on ${parsed.slug} is ${page.factStatus(fact)}: it is closed already.`, '`cogby promises` lists the open ones.');
  return fact;
}

// The smallest "expire": the row keeps its place and its words, its status becomes `expired <day>`,
// and the reason is the dated line written with it, in the same write and the same commit.
function expire(brain, id, word, options = {}) {
  const { slug, row } = parseId(id);
  const source = sourceOf(options, word === 'kept' ? 'done' : 'drop');
  const write = require('./write.cjs');
  const by = write.writer(brain, options);
  const day = isoDay(options.now ? new Date(options.now) : new Date());
  let names = { owner: [], people: [] };
  try { names = brainLib.withIndex(brain, (db) => knownNames(brain, db)); } catch { /* read without them */ }
  const written = write.writePage(brain, slug, (parsed) => {
    const fact = openOn(parsed, row);
    const read = reading({ claim: fact.claim, valid_until: fact.valid_until, page: parsed.slug, page_title: parsed.title }, names);
    fact.expired_at = day;
    parsed.truth = page.replaceFacts(parsed.truth, parsed.facts);
    const summary = `Promise ${word}: ${read.what}${read.who ? ` (${read.who})` : ''}`;
    const text = page.renderTimelineLine({ date: day, source, summary, ...by });
    parsed.timelineText = page.insertTimelineLine(parsed.timelineText, text, day);
    parsed.hasMarker = true;
    return { changed: true, status: word, promise: { id: `${parsed.slug}#${row}`, page: parsed.slug, row, what: read.what, who: read.who, dir: read.dir, due: read.due }, line: text, message: `promise ${word}(${parsed.slug}): ${read.what.slice(0, 72)}` };
  }, { env: options.env, by });
  return { ...written, did: word === 'kept' ? 'done' : 'drop' };
}

const done = (brain, id, options = {}) => expire(brain, id, 'kept', options);
const drop = (brain, id, options = {}) => expire(brain, id, 'dropped', options);

// The same promise with a new date: saved again with the day in its words changed (or added, when it
// had none), replacing the old row. The old one stays on the page, superseded.
function setDue(brain, id, due, options = {}) {
  const { slug, row } = parseId(id);
  const source = sourceOf(options, 'due');
  const date = String(due || '').trim();
  if (!page.isDate(date)) throw new BrainError('BAD_DATE', `"${date}" is not a day.`, 'cogby promises due <id> YYYY-MM-DD');
  const found = brainLib.getPage(brain, slug, { source: 'brain' });
  const parsed = page.parsePage(`${found.slug}.md`, found.content);
  const fact = openOn(parsed, row);
  let last = null;
  for (const match of fact.claim.matchAll(DUE_RE)) if (page.isDate(match[1])) last = match;
  const claim = last
    ? `${fact.claim.slice(0, last.index)}${last[0].replace(last[1], date)}${fact.claim.slice(last.index + last[0].length)}`
    : `${fact.claim.replace(/\s*\.\s*$/, '')} by ${date}${/\.\s*$/.test(fact.claim) ? '.' : ''}`;
  const write = require('./write.cjs');
  // The words are the ones already on the page, so names in them are not linked a second time.
  const fields = { source, kind: 'commitment', replaces: row, validFrom: page.isDate(fact.valid_from || '') ? fact.valid_from : undefined, validUntil: fact.valid_until ? date : undefined, env: options.env, actor: options.actor, author: options.author, link: false };
  let saved;
  try { saved = write.remember(brain, parsed.slug, claim, { ...fields, tags: fact.tags && fact.tags.length ? fact.tags : undefined }); }
  catch (error) {
    // A tag the list no longer holds must not stop a date from moving: the promise is saved without it.
    if (!(error instanceof BrainError) || !fact.tags || !fact.tags.length || ['NO_FACT', 'SOURCE_REQUIRED', 'BUSY'].includes(error.code)) throw error;
    saved = write.remember(brain, parsed.slug, claim, fields);
  }
  const next = `${parsed.slug}#${saved.row}`;
  // What the owner marked on the old row (seen, labels) follows the promise to its new one.
  if (saved.status === 'superseded') { try { require('./viewstate.cjs').rekey(brain, `promise:${parsed.slug}#${row}`, `promise:${next}`); } catch { /* the marks are a help, never a reason to fail */ } }
  return { ...saved, did: 'due', promise: { id: next, page: parsed.slug, row: saved.row, due: date }, was: `${parsed.slug}#${row}` };
}

// The list as text a person reads.
function text(result) {
  if (result.promises) {
    if (!result.promises.length) return 'No open promise.';
    const one = (p) => `${p.id}  ${p.due || 'no date'}${p.late ? ` (${p.days_late} day${p.days_late === 1 ? '' : 's'} late)` : ''}  ${p.who || 'you'}: ${p.what}`;
    const mine = result.promises.filter((p) => p.dir === 'out');
    const theirs = result.promises.filter((p) => p.dir === 'in');
    return [...(theirs.length ? ['Promised to you', ...theirs.map((p) => `  ${one(p)}`)] : []), ...(mine.length ? ['Promised by you', ...mine.map((p) => `  ${one(p)}`)] : [])].join('\n');
  }
  const commit = result.commit && result.commit.committed ? `commit ${result.commit.sha}` : `not committed: ${result.commit ? result.commit.why : 'nothing written'}`;
  if (result.did === 'due') return result.status === 'duplicate' ? `${result.was} is already due ${result.promise.due}; nothing written.` : `Promise ${result.was} is now ${result.promise.id}, due ${result.promise.due}: ${commit}`;
  return `Promise ${result.status} on ${result.slug}: ${commit}\n${result.line}`;
}

module.exports = { list, forView, done, drop, setDue, expire, reading, parseId, text };
