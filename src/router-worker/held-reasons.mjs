import { within } from './write-boundary.mjs';

// Why a ticket is held, and which tickets wait on one that is.

export const DEPENDENCY_HELD = 'dependency-held';
export const FILES_FAILED = 'ticket-files-failed';
export const HELD_FOR_OWNER = 'held-for-owner';
export const HELD_REASONS = [HELD_FOR_OWNER, 'rejected', 'review-not-obtained', 'verification-failed-after-removal', DEPENDENCY_HELD, FILES_FAILED];
// Inside a batch dependsOn is a delivery dependency: a ticket is committed only when every ticket of the batch it builds on,
// directly or through others, is delivered. `dropped`: the ids of the batch's tickets that are not. Returns, for each other
// ticket that depends on one of them, the ids of the batch it waits on directly. before refuses a dependency later in the batch.
// An owner waits on the follower that shares its file, since the file goes with the follower: that runs backwards, so the walk repeats.
export function waitingOn(tickets, dropped) {
  const out = new Set(dropped.map(id => String(id).toLowerCase())), waits = {};
  const followers = ticket => tickets.filter(other => other !== ticket && (other.sharedPaths ?? []).some(path => within(path, ticket.paths))).map(other => other.id);
  for (let grew = true; grew;) {
    grew = false;
    for (const ticket of tickets.filter(entry => !out.has(entry.id.toLowerCase()))) {
      const on = [...(ticket.dependsOn ?? []), ...followers(ticket)].filter(id => out.has(id.toLowerCase()));
      if (on.length) { waits[ticket.id] = on; out.add(ticket.id.toLowerCase()); grew = true; }
    }
  }
  return waits;
}
