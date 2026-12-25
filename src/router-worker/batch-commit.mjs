import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { git, gitRun, acquireLease, releaseLease, HOLDER_WAIT_MS } from './lease.mjs';
import { within } from './write-boundary.mjs';
import { reviewGate, verdictsOf } from './review-judge.mjs';
import { escalationsOf } from './escalations.mjs';
import { declaredEnv, ENV_CHANGED } from './run-commands.mjs';
import { recordsFor } from './external-call-state.mjs';
import { BATCH_FILE, AFTER_FILE, PROGRESS_FILE, RESOLUTION_FILE, ARCHIVE, RUN_ID, oneLine, plain, given } from './batch-files.mjs';
import { changedPaths, contentOf, entriesOf, hooksOf, HOOKS_MOVED, IN_PROGRESS } from './product-state.mjs';
import { archiveBatch } from './batch-archive.mjs';
import { LEDGER, ABANDON, Refusal, need, refuse, exists, readJSON, intact, sealed, replace, openBatch } from './batch-record.mjs';
import { strictReason, startedOutside } from './batch-verify.mjs';
import { HELD_REASONS, waitingOn } from './held-reasons.mjs';
import { unlikeOf, checkPushGate } from './batch-push-gate.mjs';

// The commit command: one commit per ticket that may be committed, then the archive.

// The plan of a batch: after's commits, or for a reviewed batch the commits of its resolution, checked again against
// the verdicts, after's plan and the held patches on disk.
function resolutionOf(instance, batch, after) {
  const { reasons, flagged, heldWithoutCommit } = reviewGate(instance, batch, after);
  if (!flagged) return { plan: after.commits, held: [], wrote: [], reviewed: false };
  const path = join(instance, RESOLUTION_FILE), resolution = readJSON(path);
  need(intact(resolution, 'batch-resolved'), `This batch was reviewed: resolve it first with: rw-batch.mjs resolve --instance <instance-root>${exists(path) ? `. ${RESOLUTION_FILE} is not a finished resolution: run resolve again` : ''}`);
  need(resolution.afterDigest === after.digest && resolution.reviewsDigest === digest(verdictsOf(instance, batch.runId)), `${RESOLUTION_FILE} belongs to another close of the batch or to other verdicts. ${ABANDON}`);
  const removed = Array.isArray(resolution.removed) ? resolution.removed : null, ids = new Set((removed ?? []).map(entry => entry?.ticket));
  const plan = after.commits.filter(commit => !ids.has(commit.ticket)), waits = waitingOn(batch.tickets, [...ids, ...heldWithoutCommit]);
  need(removed && removed.every(entry => HELD_REASONS.includes(entry.reason) && after.commits.some(commit => commit.ticket === entry.ticket && digest(commit.paths) === digest(entry.paths))) && digest(resolution.commits) === digest(plan)
    && after.commits.every((commit, i) => !reasons[i] || ids.has(commit.ticket)) && plan.every(commit => !waits[commit.ticket]) && Array.isArray(resolution.verification?.wrote),
  `${RESOLUTION_FILE} does not hold after's commits less the tickets a review held and those that depend on them. ${ABANDON}`);
  const lost = removed.filter(entry => entry.patch !== `reviews/held/${batch.runId}/${entry.ticket}.patch` || !exists(join(instance, entry.patch)) || bytesDigest(readFileSync(join(instance, entry.patch))) !== entry.patchDigest);
  need(!lost.length, `The patch of ${lost.map(entry => plain(String(entry.ticket))).join(', ')} is missing or was changed; the held work would be lost. ${ABANDON}`);
  const committing = new Set(plan.flatMap(commit => commit.paths)), wrote = resolution.verification.wrote;
  need(wrote.every(file => typeof file === 'string' && !committing.has(file)), `${RESOLUTION_FILE} records as written by a command a path it commits. ${ABANDON}`);
  return { plan, held: removed.map(({ ticket, reason, patch }) => ({ ticket, reason, patch })), wrote, reviewed: true, rerun: resolution.verification };
}

// Paths go to Git on standard input, NUL-separated and taken literally: no length limit, no pattern.
const withPaths = (product, args, paths, timeout) => gitRun(product, ['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: paths.join('\0'), timeout });
const said = result => plain(`${result.error?.code ?? ''} ${result.stderr ?? ''} ${result.stdout ?? ''}`.trim().slice(0, 300));

// What commit may do, from the records of the batch, its reviews and its resolution; refuses when it may commit nothing.
function decided({ teamRoot, instanceRoot, notVerified }) {
  const { instance, batch } = openBatch(teamRoot, instanceRoot), after = readJSON(join(instance, AFTER_FILE));
  need(exists(join(instance, AFTER_FILE)) && after?.stage !== 'batch-closing', 'This batch has not been closed; run: rw-batch.mjs after RESULT.json --instance <instance-root>');
  need(intact(after, 'batch-closed') && after.batchDigest === batch.digest, `${AFTER_FILE} was changed, or belongs to another batch. ${ABANDON}`);
  // The plan is derived again from the tickets: a path is committed only inside the paths of a ticket that passed.
  const planned = Array.isArray(after.commits) && after.commits.every(commit => {
    const ticket = batch.tickets.find(entry => entry.id === commit?.ticket), outcome = after.tickets?.find(entry => entry.id === commit?.ticket);
    return ticket && outcome?.status === 'passed' && commit.message === ticket.commitMessage && Array.isArray(commit.paths) && commit.paths.length > 0
      && commit.paths.every(path => typeof path === 'string' && !path.endsWith('/') && within(path, ticket.paths) && !batch.preexisting.includes(path));
  });
  need(planned && (after.holdAll !== true || after.commits.length === 0), `${AFTER_FILE} plans a commit that is not a passed ticket's own paths. ${ABANDON}`);
  // A held batch commits nothing: archiving it with commit would log it as committed.
  need(after.holdAll !== true, `Every commit of this batch is held (${(after.findings ?? []).filter(finding => typeof finding?.code === 'string').map(finding => plain(finding.code)).join(', ')}); nothing can be committed. Archive it with: rw-batch.mjs abort --instance <instance-root>`);
  // ADR 0011, decisions 14 and 15: a reviewed batch commits what its resolution kept; the tickets it held are patches.
  const { plan, held, wrote, reviewed, rerun } = resolutionOf(instance, batch, after);
  // What the kit itself ran on the tree it commits: a checker's pass is not that. A failed run of after's holds every commit, so one that
  // ran passed; once resolve held a ticket, only its own run, passed and changing nothing, judged what is left.
  // A run that changed the tree judged bytes other than those committed; an earlier kit's after did not look (review R30-01).
  // A pass that may rest on a write outside the commits judged another tree than the one committed (review R02-01).
  const ranAfter = after.verification?.ran === true, settled = Array.isArray(after.verification?.changed) && !after.verification.changed.length;
  const outsideAfter = ranAfter && settled ? strictReason(after.verification, 'after\'s run of the commands') : null;
  const reran = !held.length || (rerun.ran === true && !rerun.failed && !(rerun.changed ?? []).length), outsideRerun = held.length && reran ? startedOutside(rerun) ?? strictReason(rerun, 'resolve\'s run of the commands') : null;
  const verified = ranAfter && settled && !outsideAfter && reran && !outsideRerun;
  const verification = { committedTree: verified ? 'verified' : 'not-verified',
    ...(verified ? {} : { reason: !ranAfter ? after.verification?.reason ?? 'no command was run'
      : !settled ? (Array.isArray(after.verification?.changed) ? 'the verification commands changed the tree they judged, again on a second complete pass' : 'the batch was closed by an earlier kit that did not check whether the verification commands changed the tree')
        : outsideAfter ?? (!reran ? 'tickets were held after the kit last ran the commands, which did not run again, or did not pass, on what is left' : outsideRerun),
      ...(notVerified === undefined ? {} : { exception: notVerified }) }),
    after: ranAfter ? 'passed' : 'not-run', ...(reviewed ? { resolve: rerun.ran ? (rerun.failed ? 'failed' : 'passed') : 'not-run' } : {}) };
  // ADR 0010, amendment of 2026-12-15: a tree the kit did not verify is committed only with the PM's reason, and no other tree takes one.
  const unverified = plan.length > 0 && !verified;
  need(unverified === (notVerified !== undefined), unverified
    ? `The kit did not verify the tree this batch would commit (${plain(verification.reason)}); nothing was committed. Run the tickets' verification commands yourself on a tree that holds only the planned commits, then commit with what you ran and what it showed as the reason (one line, at most 200 characters, no space at either end): rw-batch.mjs commit --instance <instance-root> --not-verified "<reason>"; or archive the batch with: rw-batch.mjs abort --instance <instance-root>`
    : `${plan.length ? 'The kit verified the tree this batch would commit' : 'This batch plans no commit'}, so --not-verified has nothing to except; nothing was committed. Run commit without it: rw-batch.mjs commit --instance <instance-root>`);
  return { instance, batch, after, plan, held, wrote, reviewed, verified, verification };
}

export function commitBatch({ teamRoot, instanceRoot, notVerified, testOnlyBase }) {
  let lease = null, product;
  try {
    need(notVerified === undefined || oneLine(notVerified), `commit --not-verified takes a reason: one line, at most 200 characters${given(notVerified)}, no space at either end, that says what was run on the planned commits and what it showed`);
    // A commit that archived the batch and died before it cleared the team's root is finished here. The archive
    // must be this batch's own: its record there, and a result that names the after record still in the root.
    try {
      const root = instanceOf(resolve(teamRoot), instanceRoot), closed = readJSON(join(root, AFTER_FILE)), id = closed?.runId ?? readJSON(join(root, PROGRESS_FILE))?.runId ?? readJSON(join(root, BATCH_FILE))?.runId;
      const folder = typeof id === 'string' && RUN_ID.test(id) ? join(root, ARCHIVE, id) : null, archived = folder ? readJSON(join(folder, 'commit.json')) : null;
      const still = exists(join(root, BATCH_FILE)) ? readJSON(join(root, BATCH_FILE)) : null;
      if ((!exists(join(root, BATCH_FILE)) || (intact(still, 'batch-open') && still.digest === archived?.batchDigest && closed)) && intact(archived, 'batch-committed') && intact(readJSON(join(folder, 'batch.json')), 'batch-open') && archived.batchDigest === readJSON(join(folder, 'batch.json')).digest
        && (!closed || closed.digest === archived.afterDigest)) { for (const file of Object.values(recordsFor(readJSON(join(folder, 'batch.json'))))) rmSync(join(root, file), { force: true }); return archived; }
    } catch { /* judged below */ }
    // Decided first for a refusal that needs no lease, then under the lease, which each command that changes these records holds.
    const asked = decided({ teamRoot, instanceRoot, notVerified });
    product = asked.batch.productRoot;
    const taken = acquireLease({ teamRoot: asked.instance, productRoot: product, command: true, waitMs: HOLDER_WAIT_MS });
    need(!taken.errors, `The lock on the product repository could not be taken: ${taken.errors?.[0]?.reason}`);
    lease = taken.lease.digest;
    const now = decided({ teamRoot, instanceRoot, notVerified }), { instance, batch, after, plan, held, wrote, reviewed, verified, verification } = now;
    need(JSON.stringify(now) === JSON.stringify(asked), 'The batch, its reviews or its resolution changed while this commit waited for the lock on the product repository; nothing was committed. Run commit again');

    need(git(product, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim() === batch.branch, `The product repository is no longer on the batch's branch (${plain(batch.branch)}). ${ABANDON}`);
    const gitDir = git(product, 'rev-parse', '--absolute-git-dir')?.trim(), busy = IN_PROGRESS.filter(name => gitDir && exists(join(gitDir, name)));
    need(gitDir && !busy.length, `A Git operation is in progress in the product repository (${busy.join(', ')})`);
    need(hooksOf(product).digest === batch.hooks?.digest, `${HOOKS_MOVED}. ${ABANDON}`);
    need(!exists(join(instance, ARCHIVE, batch.runId)), `batches/${batch.runId} already exists: an archive of this batch was started. ${ABANDON}`);
    // The commits this command already made, by their ids: the branch must be the batch's start plus exactly those.
    const progressPath = join(instance, PROGRESS_FILE), progress = exists(progressPath) ? readJSON(progressPath) : { commits: [] };
    need(Array.isArray(progress?.commits) && progress.commits.length <= plan.length && progress.commits.every((made, i) => made?.ticket === plan[i].ticket && /^[a-f0-9]{40}$/.test(made.sha ?? '')),
      `${PROGRESS_FILE} cannot be read. ${ABANDON}`);
    const done = progress.commits, head = () => git(product, 'rev-parse', 'HEAD')?.trim(), parentOf = sha => git(product, 'rev-parse', `${sha}^`)?.trim();
    const holds = (sha, paths) => digest((git(product, 'diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', sha) ?? '').split('\0').filter(Boolean).sort()) === digest([...paths].sort());
    // What after pinned of a ticket's paths: what Git records, or for a record of an earlier kit the bytes of each file.
    const pinnedOf = id => after.tickets.find(ticket => ticket.id === id) ?? {};
    const drift = commits => commits.flatMap(commit => { const { entries, content = {} } = pinnedOf(commit.ticket), now = entries ? entriesOf(product, head(), commit.paths) : contentOf(product, commit.paths);
      return commit.paths.filter(path => now[path] !== (entries ?? content)[path]); });
    // The same of a commit's tree; an earlier kit's record binds only the bytes of a file it saw.
    const unlike = unlikeOf(product, after);
    // A commit that was made just before this command died, and so was never recorded, is taken up when it is the next planned one.
    const tip = done.length ? done.at(-1).sha : batch.productHead, upNext = plan[done.length];
    if (upNext && head() !== tip && parentOf(head()) === tip && holds(head(), upNext.paths)) {
      // It holds what after saw when the work tree does and the commit is the work tree.
      const differ = [...new Set([...drift([upNext]), ...changedPaths(product).filter(path => upNext.paths.includes(path)), ...unlike(head(), upNext)])];
      need(!differ.length, `The commit ${head().slice(0, 8)} found for ticket ${upNext.ticket} does not hold what after saw (${differ.slice(0, 5).map(plain).join(', ')}). ${ABANDON}`);
      done.push({ ticket: upNext.ticket, sha: head() }); replace(progressPath, { schemaVersion: 1, runId: batch.runId, commits: done });
    }
    need(done.every((made, i) => holds(made.sha, plan[i].paths)), `A commit recorded for this batch does not hold its ticket's paths. ${ABANDON}`);
    const unbound = done.flatMap((made, i) => unlike(made.sha, plan[i]).map(path => `${made.ticket}: ${plain(path)}`));
    need(!unbound.length, `A commit recorded for this batch does not hold what after saw (${unbound.slice(0, 5).join(', ')}). ${ABANDON}`);
    need(head() === (done.length ? done.at(-1).sha : batch.productHead) && done.every((made, i) => parentOf(made.sha) === (i ? done[i - 1].sha : batch.productHead)),
      `The product branch is not the batch's start plus the commits this command made: someone committed, or moved the branch. ${ABANDON}`);
    const todo = plan.slice(done.length);
    // What is still to commit must be exactly what after saw, less what resolve removed, plus what its commands wrote.
    const pending = changedPaths(product).filter(path => !batch.preexisting.includes(path)), expected = [...new Set([...todo.flatMap(commit => commit.paths), ...after.left, ...wrote])].sort();
    need(digest(pending) === digest(expected), `The product repository changed since the batch was closed. ${ABANDON}`);
    const moved = drift(todo);
    need(!moved.length, `${moved.slice(0, 5).map(plain).join(', ')} changed since the batch was closed; what would be committed is not what after saw${reviewed ? ' and the review read' : ''}. ${ABANDON}`);
    const { env, reason: envChanged, ownerStep } = declaredEnv(instance, batch);
    if (envChanged) throw new Refusal(`${envChanged}; nothing was committed. ${ABANDON}`, { code: ENV_CHANGED }, ownerStep);
    const pushGate = todo.length ? checkPushGate(instance, batch, after, todo, head(), env) : null;

    for (const commit of todo) {
      // A path a worker already removed from the index has nothing to add; the commit below records its deletion.
      const addable = commit.paths.filter(path => exists(join(product, path)) || (git(product, '--literal-pathspecs', 'ls-files', '--', path) ?? '').trim() !== '');
      const added = addable.length ? withPaths(product, ['add', '-A'], addable) : { status: 0 };
      need(added.status === 0 && !added.error, `git add failed for ticket ${commit.ticket}: ${said(added)}. ${ABANDON}`);
      // --only: what else is staged, such as a path changed before the batch, is not carried into this commit. --cleanup=verbatim:
      // a commit.cleanup=strip in the user's config would drop a message that starts with '#', as one for ticket #12 does.
      const parent = head(), committed = withPaths(product, ['commit', '-q', '--cleanup=verbatim', '-m', commit.message, '--only'], commit.paths, 600000);
      need(committed.status === 0 && !committed.error, `git commit failed for ticket ${commit.ticket} (${done.length} of ${plan.length} made): ${said(committed)}. Fix the cause and run commit again. ${ABANDON}`);
      const sha = head();
      need(sha && sha !== parent && parentOf(sha) === parent, `The commit of ticket ${commit.ticket} did not land on the product branch. ${ABANDON}`);
      // A hook may have put other paths into the commit: what it holds must be the ticket's paths, nothing else.
      need(holds(sha, commit.paths), `The commit of ticket ${commit.ticket} (${sha.slice(0, 8)}) does not hold exactly that ticket's paths; a commit hook may have added or dropped some. It is left as it is. ${ABANDON}`);
      // And each path holds what after saw, which a hook that rewrites, restores or re-modes and stages a path would change (review findings R23-01, F2).
      const rewritten = unlike(sha, commit);
      need(!rewritten.length, `The commit of ticket ${commit.ticket} (${sha.slice(0, 8)}) holds other content than after saw in ${rewritten.slice(0, 5).map(plain).join(', ')}; a commit hook may have rewritten them. It is left as it is: inspect the hooks and the commit before anything else. ${ABANDON}`);
      done.push({ ticket: commit.ticket, sha });
      replace(progressPath, { schemaVersion: 1, runId: batch.runId, commits: done });
    }
    const left = changedPaths(product).filter(path => !batch.preexisting.includes(path)), at = new Date().toISOString(), escalations = escalationsOf(instance, batch.runId);
    const record = sealed({ schemaVersion: 1, stage: 'batch-committed', runId: batch.runId, batchDigest: batch.digest, afterDigest: after.digest, committedAt: at, branch: batch.branch, commits: done, held, verification, ...(pushGate ? { pushGate } : {}), escalations, left, pushed: false });
    let ledgerWritten = true;
    try { appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} BATCH ${batch.runId} COMMITTED on ${plain(batch.branch)}: ${done.length} commit(s)${done.length ? ` (${done.map(commit => `${commit.ticket} ${commit.sha.slice(0, 8)}`).join(', ')})` : ''}; ${left.length} changed path(s) left uncommitted${left.length ? ` (${left.slice(0, 10).map(plain).join(', ')}${left.length > 10 ? ', ...' : ''})` : ''}${held.length ? `; held: ${held.map(entry => `${entry.ticket} (${entry.reason})`).join(', ')}` : ''}${escalations.length ? `; escalated to the owner: ${escalations.map(entry => entry.id).join(', ')}` : ''}${done.length && !verified ? `; the kit did not verify the committed tree (--not-verified: ${plain(notVerified)})` : ''}${pushGate ? '; the push-gate check passed on the planned commits' : ''}. Nothing was pushed.\n`); }
    catch { ledgerWritten = false; }
    const disposal = archiveBatch(instance, batch.runId, { 'commit.json': record }, recordsFor(batch), testOnlyBase);
    return { ...record, ...(ledgerWritten ? {} : { warning: `${LEDGER} could not be written; add the COMMITTED line by hand` }), ...(disposal.length ? { disposal } : {}) };
  } catch (error) { return refuse(error); } finally { if (lease) releaseLease({ productRoot: product, lease }); }
}
