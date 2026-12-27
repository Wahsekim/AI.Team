import { rmSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { acquireLease, releaseLease, readLease, alive, commandRunning } from './lease.mjs';
import { TICKET_ID } from './ticket-id.mjs';
import { closeBoundary, readBoundary, stateOf } from './write-boundary.mjs';
import { settleForAbort, holdUnpassed, savedWhole, attributable, BY_HAND, HELD } from './review-resolve.mjs';
import { LEFT_COMMAND, intact } from './batch-record.mjs';
import { leftAt, LEFT } from './batch-left.mjs';
import { unsavedWork, savable, saveNotClosed } from './batch-not-closed.mjs';
import { recordsFor } from './external-call-state.mjs';
import { Refusal, need } from './refusals.mjs';
import { BATCH_FILE, LAUNCH_FILE, AFTER_FILE, PROGRESS_FILE, ARCHIVE, RUN_ID, MODE_FILE, JOURNAL, LEDGER, refuse, exists, readJSON, plain, oneLine, given } from './batch-files.mjs';
import { HOOKS_MOVED, hooksOf, changedPaths } from './product-state.mjs';
import { archiveBatch } from './batch-archive.mjs';

// The abort command: it archives a batch that cannot be committed.

// What a closed batch left of the write boundary: the review between batches it ran beside is open again.
const leftOpen = instance => { const now = readBoundary(instance); return now?.periodic ? now.runId : null; };
const stillOpen = id => `The review ${plain(id)} is still open: the batch ran beside it. Judge it, or end it with a second: rw-batch.mjs abort --instance <instance-root>`;

// The note of an abort that archived this very batch and died before it cleared the team's root, which is cleared here.
function finishArchived(instance, record, closed) {
  const id = closed?.runId ?? record?.runId, folder = typeof id === 'string' && RUN_ID.test(id) ? join(instance, ARCHIVE, id) : null, note = folder && readJSON(join(folder, 'abandoned.json'));
  const same = (name, file) => { try { return readFileSync(join(folder, name)).equals(readFileSync(join(instance, file))); } catch { return false; } };
  if (!intact(note, 'batch-archived-without-commit') || !same('after.json', AFTER_FILE) || (exists(join(instance, BATCH_FILE)) && !same('batch.json', BATCH_FILE))) return null;
  for (const file of Object.values(recordsFor(readJSON(join(folder, 'batch.json'))))) rmSync(join(instance, file), { recursive: true, force: true });
  return note;
}

// Clears a batch that will not be run, or what a "before" that died left behind: the boundary is closed, this
// team's lock is released and the batch record removed. It checks nothing about the work; that is "after".
// `notClosed`: the PM's reason to end a batch no after closed while its tickets' work is in the tree; that work is saved first.
export function abortBatch({ teamRoot, instanceRoot, notClosed, testOnlyBase }) {
  let taken = null, productRoot;
  try {
    need(notClosed === undefined || oneLine(notClosed), `abort --not-closed takes a reason: one line, at most 200 characters${given(notClosed)}, no space at either end, that says why after does not close this batch`);
    let instance;
    try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
    const profile = readJSON(join(instance, MODE_FILE)); productRoot = profile?.spec?.project?.productRoot;
    need(profile?.mode === 'router-worker' && profile.status === 'live' && typeof productRoot === 'string', 'The team is not live in Router/Worker mode');
    need(!exists(join(instance, JOURNAL)), 'A mode switch was interrupted; roll it back first with: team-mode.mjs switch recover --instance <instance-root>');
    const record = readJSON(join(instance, BATCH_FILE)), held = readLease({ productRoot }), boundary = readBoundary(instance);
    const ours = held.status === 'held' && held.lease.teamRoot === instance, open = boundary ? stateOf(boundary) !== 'closed' : false;
    // Neither a command of this team nor an after of this batch that still runs loses its lock or its records under it.
    need(!(ours && commandRunning(held.lease)), `A command of this team holds the lock on the product repository and is still running (process ${held.lease?.commandPid}): wait for it to end, or stop it, then run abort again. If process ${held.lease?.commandPid} is not a command of the kit (its id was given to another program), release the lock with: node kit/scripts/lease-router-worker.mjs release --product-root <product-root> --lease ${held.lease?.digest}`);
    const closed = readJSON(join(instance, AFTER_FILE));
    need(!(closed?.stage === 'batch-closing' && alive(closed.pid)), `An after of this batch is still running (process ${plain(closed?.pid)}); it may be running the verification commands: wait for it to end, or stop it, then run abort again. If process ${plain(closed?.pid)} is not an after of this batch (its id was given to another program), remove ${AFTER_FILE}, which then holds only that claim, and run abort again`);
    const claimed = closed?.stage === 'batch-closing', whole = intact(record, 'batch-open') && RUN_ID.test(record.runId) && Array.isArray(record.tickets) && record.tickets.every(ticket => TICKET_ID.test(ticket.id));
    if (notClosed !== undefined) {
      need(exists(join(instance, BATCH_FILE)), 'There is no batch to abort, so --not-closed has nothing to save. Nothing was changed');
      need(!exists(join(instance, AFTER_FILE)) || claimed, `--not-closed is for a batch after has not closed, and after closed this batch (${AFTER_FILE}). Nothing was changed. Run abort without it: rw-batch.mjs abort --instance <instance-root>`);
      need(whole, `${BATCH_FILE} was changed after the batch opened, so ${BY_HAND}. Nothing was changed. Then run abort without --not-closed`);
    }
    const archived = finishArchived(instance, record, closed);
    if (archived) return archived;
    let saved = null, lock = ours ? held.lease.digest : null;
    if (whole && (claimed || !exists(join(instance, AFTER_FILE)))) {
      if (notClosed === undefined) { const unsaved = unsavedWork({ productRoot, batch: record, changed: changedPaths(productRoot), claimed }); need(!unsaved, unsaved); }
      else {
        const state = savable(productRoot, record);
        // The batch's own lock is kept until its work is saved; without it, this command takes one.
        if (!ours || held.lease.commandPid !== undefined) {
          const got = acquireLease({ teamRoot: instance, productRoot, command: true });
          need(!got.errors, `The lock on the product repository could not be taken: ${got.errors?.[0]?.reason}. Nothing was changed`); lock = taken = got.lease.digest;
        }
        if (open) closeBoundary({ teamRoot: instance });
        saved = saveNotClosed({ instance, productRoot, batch: record, state, claimed });
      }
    }
    const release = () => { if (!lock) return; const released = releaseLease({ productRoot, lease: lock }); need(!released.errors, `The lock could not be released: ${released.errors?.[0]?.reason}`); taken = null; };
    const kept = saved ? { notClosed, tickets: saved.tickets, shared: saved.shared, outside: saved.outside } : {};
    // Patches after, resolve or an earlier abort already saved, which records that cannot be traced do not name.
    const patchesOf = names => [...new Set(names)].filter(name => typeof name === 'string' && RUN_ID.test(name)).flatMap(name => [`${LEFT}/${name}`, `${HELD}/${name}`])
      .flatMap(folder => { try { return readdirSync(join(instance, folder)).filter(file => file.endsWith('.patch') && TICKET_ID.test(file.slice(0, -6))).sort().map(file => `${folder}/${file}`); } catch { return []; } });
    const hooksMoved = typeof record?.hooks?.digest === 'string' && hooksOf(productRoot).digest !== record.hooks.digest ? `${HOOKS_MOVED}. ` : '';
    // After releases the lock when it closes a batch: a free lock is reported as such, not as a release that failed.
    const lockReleased = ours || (held.status === 'free' ? 'already-free' : false);
    // A batch that after claimed or closed and commit cannot finish: the boundary is closed and the lock released
    // if after did not get that far, its records are archived, and nothing is committed.
    if (exists(join(instance, AFTER_FILE))) {
      if (open) closeBoundary({ teamRoot: instance });
      const beside = leftOpen(instance);
      release();
      const id = typeof record?.runId === 'string' && RUN_ID.test(record.runId) && !exists(join(instance, ARCHIVE, record.runId)) ? record.runId : `unreadable-${Date.now()}`;
      // Commits the kit already made for this batch are named: they are on the branch and stay there.
      const made = (readJSON(join(instance, PROGRESS_FILE))?.commits ?? []).filter(commit => typeof commit?.ticket === 'string' && TICKET_ID.test(commit.ticket) && /^[a-f0-9]{40}$/.test(commit?.sha ?? '')).map(commit => `${commit.ticket} ${commit.sha.slice(0, 8)}`);
      // ADR 0011, amendment of 2026-11-26: no ticket flagged for review that no review passed is left for a commit by hand.
      // left refuses a batch whose records were changed, so its work is saved by hand.
      const traced = attributable(record, closed), unknown = `the batch's records are not the ones before and after wrote, so ${BY_HAND}`;
      const found = traced || saved ? [] : patchesOf([record?.runId, closed?.runId]);
      const unsettled = settleForAbort(instance), holds = holdUnpassed({ instance, productRoot, runId: id }), [out, stuck, gone] = ['patch', 'in-tree', 'not-in-tree'].map(state => holds.filter(entry => entry.state === state));
      // after saved these and took them out of the tree; they stay patches.
      const aside = traced && Array.isArray(closed.setAside) ? closed.setAside.filter(entry => entry?.state === 'patch' && TICKET_ID.test(entry.ticket ?? '') && entry.patch === leftAt(closed.runId, entry.ticket) && exists(join(instance, entry.patch))) : [];
      const work = saved ? `Nothing was committed by the kit; ${saved.said}` : (made.length ? `${made.length} commit(s) were already made by the kit and stay on the branch (${made.join(', ')}); the rest of what the batch changed is still in the product work tree` : 'Nothing was committed by the kit; what the batch changed is still in the product work tree') + (out.length ? ', less the tickets held as patches' : '');
      const named = [unsettled ? `The reviews of this batch could not be finalized (${unsettled}); a ticket whose review is not final is held as not reviewed` : '', aside.length ? `Set aside by after as patches, out of the work tree: ${aside.map(entry => `${entry.ticket} ${entry.patch}`).join(', ')}` : '',
        out.length ? `Held as patches, out of the work tree: ${out.map(entry => `${entry.ticket} (${entry.reason}${entry.by === 'resolve' ? ', by resolve' : ''}) ${entry.patch}`).join(', ')}` : '',
        stuck.length ? `LEFT IN THE WORK TREE with no review passed, since abort could not take them out: ${stuck.map(entry => `${entry.ticket} (${entry.reason}; ${entry.problem}${entry.patch ? `; ${savedWhole(entry.patch)}` : ''})`).join(', ')}` : '',
        gone.length ? `Flagged for review, not passed, and no longer in the work tree: ${gone.map(entry => `${entry.ticket} (${entry.reason})`).join(', ')}` : '',
        found.length ? `Already saved as patches for this batch, and taken out of the work tree or being taken out: ${found.join(', ')}; that work is not saved again by hand` : ''].filter(Boolean).map(text => ` ${text}.`).join('');
      const stamp = new Date().toISOString(), note = { schemaVersion: 1, stage: 'batch-archived-without-commit', runId: id, archivedAt: stamp, commitsMade: made, held: holds, ...kept, ...(unsettled ? { unsettled } : {}), boundary: beside ? 'periodic-review-open' : boundary ? 'closed' : 'not-restored', lockReleased,
        next: `${hooksMoved}${work}${saved ? `${saved.next && '. '}${saved.next}` : `: ${traced ? `save the work each ticket left as a patch, out of the work tree, with: ${LEFT_COMMAND}, then commit by hand on the working branch, or discard, only what belongs to no ticket${stuck.length ? '; a ticket left in the work tree that no review passed is never committed by hand: once the cause named below is gone, left saves it, unless abort already saved its patch' : ''}` : unknown}`}.${named}${out.length || stuck.length || aside.length ? ' A held patch comes back as the resume of a ticket of a later batch, where it is checked and reviewed as that ticket\'s work.' : ''}${boundary ? '' : ' The write-boundary file is missing or was changed: the owner rebuilds it with: node kit/scripts/team-mode.mjs boundary --instance <instance-root>'}${beside ? ` ${stillOpen(beside)}` : ''}` };
      appendToLedger(join(instance, LEDGER), `${stamp.slice(0, 10)} BATCH ${id} ARCHIVED WITHOUT COMMIT by rw-batch.mjs abort: the batch was not finished by the kit${saved ? ` (--not-closed: ${notClosed})` : ''}. ${work}${traced || saved ? '' : `: ${unknown}`}.${named}\n`);
      const disposal = archiveBatch(instance, id, { 'abandoned.json': { ...note, digest: digest(note) } }, recordsFor(record), testOnlyBase);
      return { ...note, digest: digest(note), ...(disposal.length ? { disposal } : {}) };
    }
    need(exists(join(instance, BATCH_FILE)) || ours || open, 'There is no batch to abort');
    // A review between batches ends here only when no batch, nor a before that died, stands over it.
    if (open) closeBoundary({ teamRoot: instance, periodic: !exists(join(instance, BATCH_FILE)) && !ours });
    const beside = leftOpen(instance);
    release();
    // The record is a file the PM can write; only a well-formed id reaches the ledger.
    const named = record?.runId ?? boundary?.runId, at = new Date().toISOString(), runId = typeof named === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(named) ? named : null;
    // A --not-closed that died after it saved the work left patches that no record names.
    const earlier = saved ? [] : patchesOf([runId]), alreadySaved = `Already saved as patches for this batch: ${earlier.join(', ')}`;
    // A boundary that is missing or was changed refuses every subagent's write and shell command. This command cannot rebuild it; team-mode.mjs boundary does.
    appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} BATCH ${runId ?? '(no readable record)'} ABORTED by rw-batch.mjs abort: ${beside ? `the review ${plain(beside)} is still open` : boundary ? 'the write boundary is closed' : 'the write boundary is missing or was changed and was NOT restored'}${ours ? ', the lock released' : ''}.${saved ? ` After did not close it (--not-closed: ${notClosed}); ${saved.said}.` : earlier.length ? ` ${alreadySaved}.` : ''} Nothing about the work was checked.\n`);
    rmSync(join(instance, LAUNCH_FILE), { force: true });
    rmSync(join(instance, BATCH_FILE), { recursive: true, force: true });
    const body = { schemaVersion: 1, stage: 'batch-aborted', runId, boundary: beside ? 'periodic-review-open' : boundary ? 'closed' : 'not-restored', lockReleased, abortedAt: at, ...kept,
      ...(boundary && !hooksMoved && !beside && !saved?.next && !earlier.length ? {} : { next: `${hooksMoved}${saved?.next ? `${saved.next}. ` : ''}${earlier.length ? `${alreadySaved}. ` : ''}${beside ? stillOpen(beside) : ''}${boundary ? '' : 'The write boundary is missing or was changed: every subagent write and shell command is refused until the owner rebuilds it with: node kit/scripts/team-mode.mjs boundary --instance <instance-root>'}`.trim() }) };
    return { ...body, digest: digest(body) };
  } catch (error) {
    return refuse(error instanceof Refusal || error?.code === 'BOUNDARY_REFUSED' ? error.message : `The batch could not be aborted: ${error?.code ?? error?.message}`);
  } finally { if (taken) releaseLease({ productRoot, lease: taken }); }
}
