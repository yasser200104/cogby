'use strict';

// The off switches of the memory-map parts: tags and other names (COGBY_NO_TAGS), the map, richer
// search and working memory. Each is read from the environment at the moment it is needed, never
// kept in the index, so one index answers under every configuration an eval runs. With every switch
// set, Cogby reads the brain as 0.4.0 did.

const SET = /^(1|true|yes|on)$/i;
const off = (name, env = process.env) => SET.test(String(env && env[name] != null ? env[name] : '').trim());

module.exports = { off };
