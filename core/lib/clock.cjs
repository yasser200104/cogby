'use strict';

// The time Cogby takes as "now" where an answer depends on the day: what is due or overdue, what is
// recent. COGBY_NOW fixes it, a day (2026-11-30) or a full time, so an eval over a frozen copy of a
// brain gives the same answer on any day. Unset or unreadable, it is the real clock.

function now(env = process.env) {
  const fixed = String(env.COGBY_NOW == null ? '' : env.COGBY_NOW).trim();
  if (fixed) {
    // A bare day is noon of that day where the machine is, so the local day it turns into is that day.
    const at = new Date(/^\d{4}-\d{2}-\d{2}$/.test(fixed) ? `${fixed}T12:00:00` : fixed);
    if (!Number.isNaN(at.getTime())) return at;
  }
  return new Date();
}

module.exports = { now };
