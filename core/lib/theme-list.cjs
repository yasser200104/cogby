'use strict';

// How a tag is spelled, and how the brain's list of themes (.cogby/tags.md) is read. Kept apart from
// page.cjs and tags.cjs, which use it, so the per-message map (core/brain/map-for.cjs) can read the
// list without loading the whole brain library: a message pays for every module it loads.
//
//   - **hiring** — finding and taking on new people · also: recruiting, recruitment

const fs = require('fs');
const path = require('path');

const TAG_MAX = 40;
// "Field Kit", "#field_kit" and "field-kit" are one tag: field-kit.
const tagName = (value) => String(value == null ? '' : value).toLowerCase().trim().replace(/^#+/, '').replace(/[\s_]+/g, '-')
  .replace(/[^\p{L}\p{N}-]/gu, '').replace(/-+/g, '-').replace(/^-+/, '').slice(0, TAG_MAX).replace(/-+$/, '');
const isTag = (value) => typeof value === 'string' && !!value && value === tagName(value) && /\p{L}/u.test(value);
const tagList = (values) => [...new Set((values || []).map(tagName).filter(isTag))];

const LIST = ['.cogby', 'tags.md'];
const ENTRY_RE = /^- \*\*([^*\n]+)\*\*(.*)$/;
const ALSO_RE = /(?:^|\s)·\s*also:\s*(.*)$/i;

// The list's lines and its themes: [{ name, meaning, also, line }], the first entry of a name winning.
function parseThemes(text) {
  const lines = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  const themes = [];
  lines.forEach((line, index) => {
    const m = ENTRY_RE.exec(line);
    if (!m) return;
    const name = tagName(m[1]);
    if (!isTag(name) || themes.some((theme) => theme.name === name)) return;
    let rest = m[2].trim();
    let also = [];
    const tail = ALSO_RE.exec(rest);
    if (tail) { also = tagList(tail[1].split(',')).filter((spelling) => spelling !== name); rest = rest.slice(0, tail.index).trim(); }
    themes.push({ name, meaning: rest.replace(/^(?:—|--|-|:)\s*/, '').trim(), also, line: index });
  });
  return { lines, themes };
}

// The brain's list: { file, exists, lines, themes }. No file is an empty list; any other error is thrown.
function readThemeList(brain) {
  const file = path.join(brain, ...LIST);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { file, exists: false, lines: [], themes: [] };
  }
  return { file, exists: true, ...parseThemes(text) };
}

module.exports = { TAG_MAX, tagName, isTag, tagList, LIST, parseThemes, readThemeList };
