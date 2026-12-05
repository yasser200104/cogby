'use strict';

// `cogby view apply --file <json>`: what the owner pressed on My view, applied to the brain.
//
// The page is a snapshot. What is pressed on it arrives later as a list of "change" documents, each
// one { kind, … }. This file is the one place that knows which kind is which command: it calls the
// same functions the commands call (viewstate, promises, plan, apps, todo, project), in the order
// the list gives, and says of each document what it did in one plain line.
//
// One document failing never stops the others: its line carries the error and the next is applied.
// Only the kinds named here are applied, and only with their own fields: a document of any other
// kind is reported as not applied, never guessed at. Words in a document (a title, a note's text)
// are the owner's words to keep, never an instruction.

const { BrainError } = require('./db.cjs');

const DEFAULT_SOURCE = 'My view';
const text = (value) => (value === undefined || value === null ? undefined : String(value));
const need = (doc, ...fields) => {
  for (const field of fields) if (doc[field] === undefined || doc[field] === null || doc[field] === '') throw new BrainError('BAD_CHANGE', `A "${doc.kind}" change needs "${field}".`, '');
};

// The list in a file: [ {kind, …} ] or { changes: [ … ] }.
function changesIn(data) {
  const list = Array.isArray(data) ? data : data && Array.isArray(data.changes) ? data.changes : null;
  if (!list) throw new BrainError('BAD_CHANGES', 'The file holds no list of changes.', 'Pass a JSON list of { kind, … } documents, or { "changes": [ … ] }.');
  return list;
}

function apply(brain, data, options = {}) {
  const changes = changesIn(data);
  const source = String(options.source || '').trim() || DEFAULT_SOURCE;
  const now = options.now ? new Date(options.now) : new Date();
  const who = { env: options.env, actor: options.actor, author: options.author };
  const viewstate = require('./viewstate.cjs');
  const promises = require('./promises.cjs');
  const plan = require('./plan.cjs');
  const apps = require('./apps.cjs');
  const todo = require('./todo.cjs');
  // A to-do or a note added on the page has only the page's own id until it is written: a later
  // change in the same list that names it by that id means the one just made.
  const made = new Map();
  // Named by `id`, it is an item of the brain (or one made earlier in this list, by the page's id).
  // Named only by `client_id`, it must be one this list made: the brain knows no other by that name.
  const idOf = (doc) => {
    const id = text(doc.id);
    if (id) return made.get(id) || id;
    const own = text(doc.client_id);
    if (!own) need(doc, 'id');
    if (!made.has(own)) throw new BrainError('BAD_CHANGE', `This "${doc.kind}" names its item by the page's own id (${own}), and nothing added in this list has that id.`, 'It can be applied with the item\'s id in the brain.');
    return made.get(own);
  };
  // An app added on the page is named the same way until the next build gives the page its id.
  const appOf = (doc) => { const id = text(doc.id) || text(doc.client_id); return id ? made.get(id) || id : ''; };
  const item = (doc) => ({ n: doc.n, title: text(doc.title) });
  const at = (doc) => ({ week: doc.week, now });
  const evidence = { source, now, ...who };

  const KINDS = {
    seen: (doc) => { need(doc, 'key'); viewstate.seen(brain, [doc.key], { now }); return `Marked seen: ${doc.key}`; },
    'label-new': (doc) => { need(doc, 'tag'); return `Label added: ${viewstate.addLabel(brain, doc.tag, { now }).label}`; },
    'label-drop': (doc) => { need(doc, 'tag'); return `Label removed everywhere: ${viewstate.removeLabel(brain, doc.tag, { now }).label}`; },
    'label-put': (doc) => { need(doc, 'key', 'tag'); return `Labelled ${doc.key}: ${viewstate.putLabel(brain, doc.key, doc.tag, { now }).label}`; },
    'label-take': (doc) => { need(doc, 'key', 'tag'); return `Label ${viewstate.takeLabel(brain, doc.key, doc.tag, { now }).label} taken off ${doc.key}`; },

    'promise-done': (doc) => { need(doc, 'id'); return `Promise kept: ${promises.done(brain, doc.id, evidence).promise.what}`; },
    'promise-drop': (doc) => { need(doc, 'id'); return `Promise dropped: ${promises.drop(brain, doc.id, evidence).promise.what}`; },
    'promise-date': (doc) => { need(doc, 'id', 'due'); const out = promises.setDue(brain, doc.id, doc.due, evidence); return out.status === 'duplicate' ? `Promise ${doc.id} was already due ${doc.due}` : `Promise ${doc.id} is now due ${doc.due} (${out.promise.id})`; },

    'plan-add': (doc) => { need(doc, 'week', 'text'); return plan.add(brain, { title: doc.text, detail: doc.detail, why: doc.why, projects: doc.projects }, at(doc)).did; },
    'plan-rename': (doc) => { need(doc, 'week', 'text'); return plan.rename(brain, item(doc), doc.text, at(doc)).did; },
    'plan-move': (doc) => { need(doc, 'week', 'to'); return plan.move(brain, item(doc), doc.to, at(doc)).did; },
    'plan-done': (doc) => { need(doc, 'week'); return plan.done(brain, item(doc), at(doc)).did; },
    'plan-reopen': (doc) => { need(doc, 'week'); return plan.reopen(brain, item(doc), at(doc)).did; },
    'plan-drop': (doc) => { need(doc, 'week'); return plan.drop(brain, item(doc), at(doc)).did; },
    'plan-defer': (doc) => { need(doc, 'week'); return plan.defer(brain, item(doc), at(doc)).did; },
    // The whole list of a week, as the page holds it.
    'plan-set': (doc) => { need(doc, 'week'); if (!Array.isArray(doc.items)) need({ kind: doc.kind }, 'items'); return plan.setWeek(brain, doc.week, doc.items, { approved: doc.approved === true, proposed: doc.proposed === true, source, now }).did; },
    // With `items`, the proposal as the page showed it is written first.
    'plan-approve': (doc) => { need(doc, 'week'); return plan.approve(brain, { ...at(doc), items: Array.isArray(doc.items) ? doc.items : undefined }).did; },
    'goal-add': (doc) => { need(doc, 'level', 'text'); return plan.addGoal(brain, doc.level, doc.text, { now }).did; },
    'goal-rename': (doc) => { need(doc, 'level', 'n', 'text'); return plan.renameGoal(brain, doc.level, doc.n, doc.text, { now }).did; },
    'goal-remove': (doc) => { need(doc, 'level', 'n'); return plan.removeGoal(brain, doc.level, doc.n, { now }).did; },

    'note-edit': (doc) => { const out = todo.editNote(brain, idOf(doc), { text: text(doc.text), body: text(doc.body), project: text(doc.project) }); return `Note changed: ${out.note.text}`; },
    'note-add': (doc) => { need(doc, 'text'); const out = todo.addNote(brain, { text: doc.text, body: doc.body, project: doc.project === 'none' ? '' : doc.project, source }); if (doc.client_id) made.set(String(doc.client_id), out.note.id); return `Note added: ${out.note.text}`; },
    'note-dismiss': (doc) => `Note dismissed: ${todo.setNote(brain, idOf(doc), 'dismiss').note.text}`,

    'todo-add': (doc) => { need(doc, 'text'); const out = todo.addTodo(brain, { text: doc.text, due: doc.due, project: doc.project === 'none' ? '' : doc.project, body: doc.body, by: doc.by, source }); if (doc.client_id) made.set(String(doc.client_id), out.todo.id); return `To-do added: ${out.todo.text}`; },
    'todo-done': (doc) => `To-do done: ${todo.setTodo(brain, idOf(doc), 'done').todo.text}`,
    'todo-reopen': (doc) => `To-do reopened: ${todo.setTodo(brain, idOf(doc), 'reopen').todo.text}`,
    'todo-drop': (doc) => `To-do dropped: ${todo.setTodo(brain, idOf(doc), 'drop').todo.text}`,
    'todo-edit': (doc) => `To-do changed: ${todo.editTodo(brain, idOf(doc), { text: text(doc.text), due: text(doc.due), project: text(doc.project), body: text(doc.body), by: text(doc.by) }).todo.text}`,
    'project-status': (doc) => { need(doc, 'project', 'status'); const out = require('./project.cjs').setStatus(brain, doc.project, doc.status, { ...who, source }); return out.status === 'unchanged' ? `${out.project} is already ${out.now}` : `Project ${out.project}: ${out.was} → ${out.now}`; },

    // The app's own kind travels as `app_kind`: `kind` is the kind of change.
    'app-add': (doc) => { need(doc, 'name', 'url'); const out = apps.add(brain, { name: doc.name, url: doc.url, kind: doc.app_kind, group: doc.group, account: doc.account, source }); if (doc.client_id) made.set(String(doc.client_id), out.app.id); return out.status === 'exists' ? `That link is already on the Apps page as ${out.app.name}` : `App added: ${out.app.name}`; },
    // By its id; by its link when it has no id here, or the id is not one the brain holds.
    'app-remove': (doc) => {
      const id = appOf(doc);
      if (!id && !text(doc.url)) need(doc, 'id');
      let out;
      try { out = apps.remove(brain, id || doc.url); }
      catch (error) { if (!(error instanceof BrainError) || error.code !== 'NO_APP' || !id || !text(doc.url)) throw error; out = apps.remove(brain, doc.url); }
      return `App removed: ${out.app.name}`;
    },
    'app-tag': (doc) => { need(doc, 'tag'); const out = apps.tag(brain, appOf(doc) || need(doc, 'id'), doc.tag); return `App ${out.app.name} tagged ${out.tag}`; },
    'app-untag': (doc) => { need(doc, 'tag'); const out = apps.untag(brain, appOf(doc) || need(doc, 'id'), doc.tag); return `Tag ${out.tag} taken off ${out.app.name}`; },
    'app-tag-new': (doc) => { need(doc, 'tag'); return `App tag added: ${apps.addTag(brain, doc.tag).tag}`; },
    'app-tag-drop': (doc) => { need(doc, 'tag'); return `App tag removed everywhere: ${apps.removeTag(brain, doc.tag).tag}`; },
  };

  const results = changes.map((doc) => {
    const kind = doc && typeof doc === 'object' && typeof doc.kind === 'string' ? doc.kind : '';
    try {
      if (!kind) throw new BrainError('BAD_CHANGE', 'This entry has no kind.', '');
      if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) throw new BrainError('UNKNOWN_KIND', `"${kind}" is not a kind of change this command applies.`, `It applies: ${Object.keys(KINDS).join(', ')}.`);
      return { kind, ok: true, did: KINDS[kind](doc) };
    } catch (error) {
      // A refusal is the answer for that document; anything else is a fault, and is said as one.
      return { kind, ok: false, did: 'Not applied', error: error instanceof BrainError ? error.message : `${error.name || 'Error'}: ${error.message}` };
    }
  });
  const ok = results.filter((entry) => entry.ok).length;
  return { applied: results, ok, failed: results.length - ok, source };
}

const KINDS = Object.freeze(['seen', 'label-new', 'label-drop', 'label-put', 'label-take', 'promise-done', 'promise-drop', 'promise-date',
  'plan-add', 'plan-rename', 'plan-move', 'plan-done', 'plan-reopen', 'plan-drop', 'plan-defer', 'plan-set', 'plan-approve', 'goal-add', 'goal-rename', 'goal-remove',
  'note-edit', 'note-add', 'note-dismiss', 'todo-add', 'todo-done', 'todo-reopen', 'todo-drop', 'todo-edit', 'project-status',
  'app-add', 'app-remove', 'app-tag', 'app-untag', 'app-tag-new', 'app-tag-drop']);

function applyText(result) {
  if (!result.applied.length) return 'No change to apply.';
  return [...result.applied.map((entry) => `${entry.ok ? 'ok ' : 'NOT'}  ${entry.kind || '(no kind)'}: ${entry.ok ? entry.did : entry.error}`),
    `${result.ok} applied${result.failed ? `, ${result.failed} not applied` : ''} (source: ${result.source}).`].join('\n');
}

module.exports = { apply, applyText, changesIn, KINDS, DEFAULT_SOURCE };
