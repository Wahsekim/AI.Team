import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { git, gitRun, acquireLease, releaseLease, readLease, alive } from './lease.mjs';
import { accountRun, guardianHold, runFaultOf, launchedAs } from './run-args.mjs';
import { readBoundary, closeBoundary, reviewBoundary, stateOf, within } from './write-boundary.mjs';
import { flagPaths } from './review-triggers.mjs';
import { heldCauses } from './held-work.mjs';
import { runCommands, declaredEnv, ENV_CHANGED } from './run-commands.mjs';
import { patchAdvice } from './batch-left.mjs';
import { interfaceChanges } from './packages.mjs';
import { ticketFiles, READ_LIMIT } from './ticket-files.mjs';
import { checkExitsOf } from './command-exit.mjs';
import { stoppedAtLimit } from './slow-command.mjs';
import { BATCH_FILE, LAUNCH_FILE, AFTER_FILE, RETURN_FILE, plain } from './batch-files.mjs';
import { changedPaths, contentOf, entriesOf, hooksOf, HOOKS_FIRST } from './product-state.mjs';
import { LEDGER, LEFT_COMMAND, ABANDON, Refusal, need, refuse, exists, readJSON, sealed, replace, openBatch } from './batch-record.mjs';
import { LIMITS_PROPOSAL, shellWord, limitsReached } from './batch-limits.mjs';
import { HOLD_ALL, hookSeen, outcomeOf, setAsideUnpassed, inTheWay } from './batch-outcomes.mjs';
import { failedRuns, lastRun, ending, verifyTree, retriedOf, secondPassOutside, strictReason, notRunWhy } from './batch-verify.mjs';
import { waitingOn } from './held-reasons.mjs';

// ADR 0010, decisions 12 and 13: what a PM runs when a batch ends in a standing Router/Worker team.
// after: the engine's return is matched against what was frozen, the product is compared with the tickets'
//   paths, the write boundary is closed and the lock released. It decides which tickets may be committed.
// commit: one commit per such ticket, on the batch's branch, then the batch is archived. Nothing is pushed.
// A claim that names no process, an earlier kit's, is taken to be running while it is this recent.
const CLAIM_MS = 60000;

export function afterBatch({ teamRoot, instanceRoot, result, run = runCommands }) {
  let retaken = null, unreleased = null, product;
  try {
    const { instance, batch } = openBatch(teamRoot, instanceRoot), afterPath = join(instance, AFTER_FILE);
    product = batch.productRoot;
    // A return that is not this batch's return changes nothing: the lock stays held and the boundary open.
    const account = accountRun({ args: batch.args, record: batch.runRecord, result });
    need(account.status === 'accounted', `The engine return is not the return of this batch: ${account.findings.join(', ')}`);
    // The script launched is checked first-hand: the pinned engine, by the digest frozen with the arguments, and those arguments. An earlier kit wrote none.
    if (batch.launch !== undefined) {
      let script = null; try { script = readFileSync(join(instance, LAUNCH_FILE)); } catch { /* judged below */ }
      need(script && bytesDigest(script) === batch.launch.digest && launchedAs(script, batch.args, batch.runRecord.engineDigest),
        `${LAUNCH_FILE} is missing or is not the pinned engine with the frozen arguments: what ran may not be what was frozen. ${ABANDON}`);
    }
    need(Array.isArray(batch.review?.triggers) && Array.isArray(batch.review.reviewers) && batch.review.reviewers.every(reviewer => typeof batch.reviewWrappers?.[reviewer] === 'string'),
      `${BATCH_FILE} holds no frozen review trigger list or reviewer wrappers: an earlier kit opened it. ${ABANDON}`);
    const { env, reason: envChanged, ownerStep } = declaredEnv(instance, batch);
    if (envChanged) throw new Refusal(`${envChanged}. Nothing was changed. ${ABANDON}`, { code: ENV_CHANGED }, ownerStep);
    const earlier = readJSON(afterPath);
    need(!exists(afterPath) || earlier?.stage === 'batch-closing' || earlier?.stage !== 'batch-closed', 'This batch was already closed; finish it with: rw-batch.mjs commit --instance <instance-root>');
    // The lock is read before the close is claimed or anything is changed (review finding H2). Free (a resumed close whose earlier
    // run released it, or one an operator removed) or left by a command of this team that ended, it is taken for this after's length.
    const found = readLease({ productRoot: product });
    if (found.status !== 'held' || found.lease.digest !== batch.lease) {
      const taken = acquireLease({ teamRoot: instance, productRoot: product, command: true });
      need(!taken.errors, `${String(taken.errors?.[0]?.reason ?? '').replace(/\.$/, '')}. Nothing was changed: no work was set aside and no command was run. Wait for the holder to finish and run after again; if the batch cannot be closed, archive it with: rw-batch.mjs abort --instance <instance-root>`);
      retaken = unreleased = taken.lease.digest;
    }
    // The close is claimed before anything is changed, so two calls never close the same batch together and
    // one that died is taken up again, not judged as if someone had tampered with the batch.
    const claim = () => ({ stage: 'batch-closing', runId: batch.runId, claimedAt: new Date().toISOString(), pid: process.pid });
    need(!exists(afterPath) || earlier?.stage === 'batch-closing', `${AFTER_FILE} cannot be read. ${ABANDON}`);
    const resumed = earlier?.stage === 'batch-closing', age = resumed ? Date.now() - Date.parse(earlier.claimedAt) : null;
    // An after runs the verification commands, as long as they take: its claim stands while its process lives. A claim
    // with no process, no readable time, or a time in the future, is not a running after.
    need(!resumed || (earlier.pid === undefined ? !(age >= 0 && age <= CLAIM_MS) : !alive(earlier.pid)),
      `Another after is closing this batch${earlier?.pid === undefined ? '; if none is running, run the command again in a minute' : ` (process ${plain(earlier.pid)}); it may be running the verification commands: wait for it to end. If process ${plain(earlier.pid)} is not an after of this batch (its id was given to another program), archive the batch with: rw-batch.mjs abort --instance <instance-root>`}`);
    // The file check's verdict, kept in the claim before any work is set aside: a resumed close cannot judge it again on a
    // tree from which that work is gone.
    const judgedBefore = resumed && Array.isArray(earlier.ticketFiles) ? earlier.ticketFiles : null, claimed = { ...claim(), ...(judgedBefore ? { ticketFiles: judgedBefore } : {}) };
    if (resumed) replace(afterPath, claimed);
    else {
      try { writeFileSync(afterPath, JSON.stringify(claimed) + '\n', { flag: 'wx' }); }
      catch (error) { need(error?.code !== 'EEXIST', 'Another after is closing this batch'); throw error; }
    }

    const findings = retaken && !resumed ? [{ code: 'LOCK_TAKEN_AGAIN' }] : [], boundary = readBoundary(instance);
    // A resumed close may find its own work done: the boundary already closed, the lock already released.
    const workers = [batch.args.plan[0].agentType, batch.args.plan[0].verifierAgentType, batch.args.guardianAgentType].sort();
    const ownClosed = resumed && boundary && boundary.productRoot === product && stateOf(boundary) !== 'batch'
      && digest(Object.entries(boundary.wrappers).filter(([, entry]) => entry.duty !== 'review').map(([name]) => name).sort()) === digest(workers);
    if (boundary?.digest !== batch.boundaryDigest && !ownClosed) findings.push({ code: 'BOUNDARY_CHANGED' });
    if ((git(product, 'rev-parse', 'HEAD')?.trim() ?? null) !== batch.productHead) findings.push({ code: 'PRODUCT_HEAD_MOVED' });
    if ((git(product, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim() ?? null) !== batch.branch) findings.push({ code: 'PRODUCT_BRANCH_CHANGED' });
    if (hooksOf(product).digest !== batch.hooks?.digest) findings.push({ code: 'HOOKS_CHANGED' });
    // accountRun applies the same rule to arguments frozen with standingBatch, so its blockers name the Guardian exactly when this holds the commits.
    const guardian = result.guardian ?? {}, hold = guardianHold(result, batch.args.standingBatch === true);
    if (hold) findings.push({ code: 'GUARDIAN_NOT_CLEAN', status: plain(guardian.status ?? 'none'), verdict: plain(guardian.verdict ?? 'none'), ...(hold.gateFault ? { budgetGate: 'inconsistent' } : {}) });
    else if (guardian.verdict !== 'clean') findings.push({ code: 'GUARDIAN_ATTENTION', verdict: plain(guardian.verdict ?? 'none'), missedHaltRisk: guardian.missedHaltRisk === true, budgetGateCorrect: guardian.budgetGateCorrect === true,
      ...(result.budgetStatus?.unmeasured ? { budgetGateUnverified: plain(result.budgetStatus.unmeasured.cause ?? 'unknown') } : {}) });
    // ADR 0010, amendment of 2026-12-10: the code's reading of the run beside the Guardian's flags, which still hold as above. A batch an earlier kit opened is closed by the earlier rule.
    const runCheck = batch.runFaultJudged === true ? { fault: runFaultOf(result, batch.args.standingBatch === true),
      guardian: Object.fromEntries(['runawayDetected', 'droppedFixRetest', 'missedHaltRisk'].map(flag => [flag, typeof guardian[flag] === 'boolean' ? guardian[flag] : null])) } : null;
    if (runCheck?.fault) findings.push({ code: 'RUN_FAULT', rule: runCheck.fault });

    // What the batch changed: everything the work tree holds now that was not already there when it opened.
    const changedNow = () => changedPaths(product).filter(path => !batch.preexisting.includes(path)), worked = changedNow();
    // A path changed where the hooks live, or beside husky's stub folder: it would run at the commit.
    const hookedIn = paths => paths.filter(path => (batch.hooks?.guarded ?? []).some(guard => path === guard || path.startsWith(`${guard}/`)));
    const hooked = hookedIn(worked);
    if (hooked.length) findings.push({ code: 'HOOKS_WRITTEN', paths: hooked });
    const outcomes = batch.tickets.map((ticket, i) => outcomeOf(result.results[i]));
    // A shared file belongs to the follower once it ran, and to its owner while it did not: before allows one of each.
    const ran = i => Boolean(result.results[i]) && result.results[i].workerStatus !== 'skipped';
    const takenBy = new Map(batch.tickets.flatMap((ticket, i) => ran(i) ? (ticket.sharedPaths ?? []).map(path => [path, ticket.id]) : []));
    const claims = (ticket, path) => within(path, ticket.paths) && (takenBy.has(path) ? takenBy.get(path) === ticket.id : !(ticket.sharedPaths ?? []).includes(path));
    const ownedShared = (ticket, paths) => paths.filter(path => takenBy.has(path) && takenBy.get(path) !== ticket.id && within(path, ticket.paths));
    const { refused, checkRuns, exits, ...hook } = hookSeen(instance, workers, batch.args.plan[0].verifierAgentType, batch.openedAt, batch.hookLogsSearches === true);
    // A resumed path that still holds what "before" applied was written by the PM, not by a worker.
    const applied = Object.assign({}, ...batch.tickets.map(ticket => ticket.resume?.content ?? {})), now = contentOf(product, Object.keys(applied));
    if (worked.some(path => !Object.hasOwn(applied, path) || applied[path] !== now[path]) && hook.workerCalls === 0) findings.push({ code: 'HOOK_SAW_NO_WORKER' });
    // The log does not say which ticket a run was for, so the runs are counted against every passed ticket. An earlier kit's hook logged no approved command.
    const counted = batch.hookLogsCommands === true ? batch.verificationCommands.map(command => ({ command,
      needed: outcomes.filter((outcome, i) => outcome.status === 'passed' && (batch.tickets[i].verificationCommands ?? batch.verificationCommands).includes(command)).length,
      seen: checkRuns.filter(run => run.command === command).length })) : null, short = (counted ?? []).filter(entry => entry.seen < entry.needed);
    if (short.length) findings.push({ code: 'CHECK_RUNS_MISSING', commands: short });
    // Recorded for the owner, never judged: an exit the hook did not record is null, and an earlier kit's batch recorded none.
    const checkExits = counted && checkExitsOf({ commands: batch.verificationCommands, runs: checkRuns, exits, recorded: batch.hookLogsExits === true });
    // The kit's file check fails a passed ticket as a failed verification would, and those of the batch that build on it; the
    // checker's runs above are still counted against the engine's outcomes.
    const listed = batch.productHead === null ? null : gitRun(product, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', batch.productHead]);
    need(!listed || (listed.status === 0 && !listed.error), `The files of the product's commit ${batch.productHead} cannot be listed (git ls-tree failed), so the kit cannot check the passed tickets' files. Nothing was set aside and no command was run: run after again`);
    const filesOf = (passedIds, changed) => ticketFiles({ productRoot: product, tickets: batch.tickets, passed: passedIds, changed, head: listed?.stdout.split('\0').filter(Boolean) ?? [], dependents: ids => Object.keys(waitingOn(batch.tickets, ids)) });
    // An owner whose follower did not pass is not committed: the check judges the tree without it.
    const droppedFollowers = batch.tickets.filter((ticket, i) => ticket.sharedPaths && ran(i) && outcomes[i].status !== 'passed').map(ticket => ticket.id), heldOwners = waitingOn(batch.tickets, droppedFollowers);
    const filesFailed = judgedBefore ?? filesOf(batch.tickets.filter((ticket, i) => outcomes[i].status === 'passed' && !heldOwners[ticket.id]).map(ticket => ticket.id), worked);
    if (!judgedBefore) replace(afterPath, { ...claimed, ticketFiles: filesFailed });
    if (filesFailed.length) findings.push({ code: 'TICKET_FILES_FAILED', tickets: filesFailed });
    const fileWaits = waitingOn(batch.tickets, filesFailed.map(entry => entry.ticket)), waits = waitingOn(batch.tickets, [...filesFailed.map(entry => entry.ticket), ...droppedFollowers]);
    const judged = outcomes.map((outcome, i) => { const id = batch.tickets[i].id, failed = filesFailed.some(entry => entry.ticket === id);
      return outcome.status === 'passed' && (failed || waits[id]) ? { status: 'not-passed', workerStatus: plain(result.results[i].workerStatus ?? 'none'), verificationStatus: plain(result.results[i].verificationStatus ?? 'none'), ...(failed ? { ticketFiles: 'failed' } : { waitsOn: waits[id] }) } : outcome; });
    const outsideOf = paths => paths.filter(path => !path.endsWith('/') && !batch.tickets.some(ticket => within(path, ticket.paths))), strays = outsideOf(worked);
    // ADR 0010, amendment of 2026-11-26: the commands run before anything is pinned, so what is pinned is what they left; they run
    // under the lock the batch still holds, on a tree that holds the planned commits and nothing else. A batch held already, or
    // with no ticket passed, has nothing they could clear.
    const passedTickets = batch.tickets.filter((ticket, i) => judged[i].status === 'passed');
    let verification = { ran: false, failed: false, commands: [], dropped: [] }, setAsideList = [];
    if (!findings.some(finding => HOLD_ALL.includes(finding.code)) && passedTickets.length) {
      setAsideList = setAsideUnpassed(instance, batch, judged, worked, claims);
      const planned = path => !batch.preexisting.includes(path) && !path.endsWith('/') && passedTickets.some(ticket => within(path, ticket.paths));
      const blocking = changedPaths(product).filter(path => !planned(path));
      if (blocking.length) {
        verification = { ...verification, reason: inTheWay(batch, judged, blocking), paths: blocking };
        findings.push({ code: 'VERIFICATION_NOT_RUN', reason: verification.reason, paths: blocking });
      } else {
        verification = verifyTree(instance, batch, passedTickets, run, env);
        if (verification.failed) findings.push({ code: 'VERIFICATION_FAILED', commands: failedRuns(verification.commands.map(lastRun)).map(({ command, exit, timedOut, overflowed, groupLeft }) => ({ command, exit, timedOut, ...(overflowed ? { overflowed } : {}), ...(groupLeft ? { groupLeft } : {}) })), dropped: verification.dropped });
        else if (verification.changed.length) findings.push({ code: 'VERIFICATION_CHANGED_TREE', paths: verification.changed });
        if (!verification.failed && (verification.outsideTracked.length || secondPassOutside(verification))) findings.push({ code: 'VERIFICATION_WROTE_OUTSIDE', tracked: verification.outsideTracked, created: verification.outside.filter(path => !verification.outsideTracked.includes(path)) });
        if (!verification.failed && retriedOf(verification).length) findings.push({ code: 'VERIFICATION_PASSED_ON_RETRY', commands: retriedOf(verification) });
        // A command that writes where the hooks live holds every commit, as a worker's write does.
        if (hooksOf(product).digest !== batch.hooks?.digest) findings.push({ code: 'HOOKS_CHANGED' });
        const hookedByRun = hookedIn(changedNow());
        if (hookedByRun.length) findings.push({ code: 'HOOKS_WRITTEN', paths: hookedByRun });
      }
      // The verdict above judged the files before the commands ran, or before an after that died ran them: a command may have rewritten
      // one (review R02-02). The commands judged a tree that held the files, so a failure now holds every commit; it is not kept in the claim.
      const rewrittenFiles = verification.failed ? [] : filesOf(passedTickets.map(ticket => ticket.id), changedNow());
      if (rewrittenFiles.length) findings.push({ code: 'TICKET_FILES_CHANGED_BY_COMMANDS', tickets: rewrittenFiles });
    }
    // ADR 0010, amendment of 2026-12-03: a ticket that passed after one whose check failed was written and checked beside that work,
    // which stays in the tree until it is set aside here; unless the kit verified the passed tickets alone, nothing is committed.
    const ranBefore = i => batch.tickets.filter((ticket, j) => j < i && result.results[j] && result.results[j].workerStatus !== 'skipped' && outcomes[j].status !== 'passed').map(ticket => ticket.id);
    const beside = verification.ran ? [] : batch.tickets.map((ticket, i) => ({ ticket: ticket.id, after: ranBefore(i) }))
      .filter((entry, i) => judged[i].status === 'passed' && entry.after.length && worked.some(path => within(path, batch.tickets[i].paths)));
    if (beside.length) findings.push({ code: 'WRITTEN_BESIDE_FAILED', tickets: beside });
    const changed = changedNow();
    // A changed path that is a directory is a repository of its own inside the product: Git would commit a link to it, not its files.
    const nested = changed.filter(path => path.endsWith('/')), files = changed.filter(path => !path.endsWith('/'));
    if (nested.length) findings.push({ code: 'NESTED_REPOSITORY', paths: nested });
    const was = batch.preexistingContent ?? {}, is = contentOf(product, batch.preexisting);
    const rechanged = batch.preexisting.filter(path => Object.hasOwn(was, path) && was[path] !== is[path]);
    if (rechanged.length) findings.push({ code: 'PREEXISTING_PATH_CHANGED', paths: rechanged });
    const tickets = batch.tickets.map((ticket, i) => ({ id: ticket.id, ...judged[i], changedPaths: files.filter(path => claims(ticket, path)) }));
    // ADR 0011, decision 3: the reviewers each passed ticket's changes require, by the list frozen at "before"; commit is gated on their verdicts.
    // Every changed path is pinned, flagged or not: an elective review reads what after saw, not what is there later. The reviews
    // read the bytes; commit binds what Git records (review finding F2): a mode, a link's target, an absence.
    // A passed ticket that changed nothing is not committed, so it is not flagged, even when it declared itself sensitive.
    const unread = [], unstaffed = [];
    // The owner's work is in a shared file its follower commits: the file counts for the owner's review too, even when it is all the owner changed.
    const frozenOf = id => batch.tickets.find(entry => entry.id === id), ownerOf = (follower, path) => batch.tickets.find(ticket => ticket.id !== follower && within(path, ticket.paths)).id;
    const reviewedOf = ticket => [...ticket.changedPaths, ...ownedShared(frozenOf(ticket.id), files)], flagsOf = ticket => flagPaths(batch.review, reviewedOf(ticket), frozenOf(ticket.id).declared ?? []);
    for (const ticket of tickets.filter(entry => entry.status === 'passed' && reviewedOf(entry).length)) {
      // The follower's commit holds the owner's edit of a shared file: the owner's declared reasons count on that file for the follower too.
      const inherited = ticket.changedPaths.filter(path => takenBy.get(path) === ticket.id)
        .flatMap(path => flagsOf(tickets.find(entry => entry.id === ownerOf(ticket.id, path))).because.filter(entry => entry.declared && entry.path === path));
      const own = [...flagsOf(ticket).because, ...heldCauses(instance, frozenOf(ticket.id).resume, reviewedOf(ticket))], because = [...own, ...inherited.filter(entry => !own.some(mine => JSON.stringify(mine) === JSON.stringify(entry)))], reviewed = reviewedOf(ticket);
      ticket.review = { required: batch.review.reviewers.filter(name => because.some(entry => entry.reviewer === name)), because, flaggedFiles: [...new Set(because.map(entry => entry.path))] };
      unstaffed.push(...new Set(because.filter(entry => entry.heldBy && !batch.review.reviewers.includes(entry.reviewer)).map(entry => `${ticket.id} resumes work held by ${plain(entry.reviewer)}'s review of ${entry.heldBy.ticket} in batch ${entry.heldBy.runId}`)));
      ticket.content = contentOf(product, reviewed);
      // A path Git refuses to stage (a repository with no commit, a path beyond a link) could not be committed either: the close goes on and holds.
      try { ticket.entries = entriesOf(product, batch.productHead, ticket.changedPaths); } catch { unread.push(ticket.id); }
    }
    if (unread.length) findings.push({ code: 'ENTRIES_NOT_READ', tickets: unread });
    const reviews = Object.fromEntries(batch.review.reviewers.map(name => [name, { tickets: tickets.filter(ticket => ticket.review?.required.includes(name)).map(ticket => ticket.id) }]).filter(([, entry]) => entry.tickets.length));
    // The workers' writes outside every ticket, and those of the kit's run of the commands.
    const outside = [...new Set([...strays, ...outsideOf(files)])].sort();
    if (outside.length) findings.push({ code: 'WRITE_OUTSIDE_PATHS', paths: outside });

    // ADR 0011, decision 4: a batch whose changes need a review leaves the workers closed and the reviewers judged.
    // A batch whose commits are all held is not reviewed: no verdict could release them.
    if (findings.some(finding => HOLD_ALL.includes(finding.code))) for (const name of Object.keys(reviews)) delete reviews[name];
    let boundaryClosed = false;
    try {
      if (Object.keys(reviews).length) reviewBoundary({ teamRoot: instance, runId: batch.runId, reviewers: batch.reviewWrappers }); else closeBoundary({ teamRoot: instance });
      boundaryClosed = true;
    } catch { findings.push({ code: 'BOUNDARY_NOT_RESTORED' }); }
    // The lock may have changed hands while the commands ran: only the one this after holds is released.
    const mine = retaken ?? batch.lease, lease = readLease({ productRoot: product }), ours = lease.status === 'held' && lease.lease.digest === mine;
    const leaseReleased = ours && !releaseLease({ productRoot: product, lease: mine }).errors; unreleased = null;
    if (!leaseReleased) findings.push({ code: ours ? 'LOCK_RELEASE_FAILED' : 'LOCK_NOT_HELD_BY_THIS_BATCH' });

    // Decision 13: one commit per ticket that passed, of that ticket's own paths. Everything else stays in the work tree.
    const holdAll = findings.some(finding => HOLD_ALL.includes(finding.code));
    const commits = holdAll ? [] : tickets.filter(ticket => ticket.status === 'passed' && ticket.changedPaths.length)
      .map(ticket => ({ ticket: ticket.id, message: batch.tickets.find(entry => entry.id === ticket.id).commitMessage, paths: ticket.changedPaths }));
    const committed = new Set(commits.flatMap(commit => commit.paths)), at = new Date().toISOString(), passed = tickets.filter(ticket => ticket.status === 'passed').length;
    const left = changed.filter(path => !committed.has(path)), next = [];
    if (!boundaryClosed) next.push('The write-boundary file is missing or was changed: every subagent write and shell command is refused until the owner rebuilds it, once this batch is committed or aborted, with: node kit/scripts/team-mode.mjs boundary --instance <instance-root>');
    const hooksTouched = findings.some(finding => ['HOOKS_CHANGED', 'HOOKS_WRITTEN'].includes(finding.code));
    if (holdAll) next.push(`No ticket of this batch is committed by the kit. ${hooksTouched ? `${HOOKS_FIRST}. ` : ''}${ABANDON}`);
    if (runCheck?.fault) next.push(`The engine's return breaks the engine's own rule ${runCheck.fault}: read the results, haltReason and queues of the engine's return kept with the batch (${RETURN_FILE}) before anything of it is committed by hand`);
    const broke = findings.find(finding => finding.code === 'VERIFICATION_FAILED');
    if (broke) next.push(`The kit ran the passed tickets' verification commands on the product as it stands and ${broke.commands.length ? `${broke.commands.map(entry => `${plain(entry.command)} (${ending(entry)})`).join(', ')} did not pass, again when run a second time` : `no verification command confirmed for the team was left to run (${broke.dropped.map(plain).join(' | ')})`}: the kit cannot tell which ticket broke the tree, so it commits none. Read the output in the record's verification`);
    const dependents = batch.tickets.filter((ticket, i) => judged[i].waitsOn && fileWaits[ticket.id]).map(ticket => ticket.id);
    const shared = files.filter(path => takenBy.has(path)).map(path => ({ path, owner: ownerOf(takenBy.get(path), path), follower: takenBy.get(path) }));
    const sharedOut = batch.tickets.filter(ticket => droppedFollowers.includes(ticket.id)).flatMap(follower => follower.sharedPaths.map(path => ({ path, follower: follower.id, owner: ownerOf(follower.id, path) })))
      .filter(({ owner }) => judged[batch.tickets.findIndex(ticket => ticket.id === owner)].waitsOn);
    for (const { path, owner, follower } of sharedOut) next.push(`${owner} is not committed: its shared file ${plain(path)} went with ${follower}, which did not pass. Replan both for a later batch`);
    const filesSaid = list => list.map(({ ticket, missing, brokenLinks, tooLarge }) => `${ticket} (${[...missing.slice(0, 5).map(path => `planned file ${plain(path)} missing`), ...brokenLinks.slice(0, 5).map(({ file, link }) => `link ${plain(link)} in ${plain(file)} names no path the commits leave in the product`), ...(tooLarge ?? []).slice(0, 5).map(file => `${plain(file)} is over the ${READ_LIMIT} bytes the kit reads, so its links were not checked`)].join(', ')})`).join(', ');
    if (beside.length) next.push(`${beside.map(entry => `${entry.ticket} (after ${entry.after.join(', ')})`).join(', ')} passed after a ticket whose check failed, so it was written and checked beside that ticket's work, and the kit did not run the commands on the passed tickets alone${notRunWhy(findings)}: it commits none. Archive the batch with: rw-batch.mjs abort --instance <instance-root>, save each ticket's work as a patch with: ${LEFT_COMMAND}, and file the passed tickets again in a later batch`);
    const skipped = tickets.filter(ticket => ticket.skippedBecauseOf);
    if (skipped.length) next.push(`${skipped.map(ticket => `${ticket.id} (depends on ${ticket.skippedBecauseOf.join(', ')})`).join(', ')} did not run, because a ticket it depends on failed its check, and is not committed. File it again in a later batch; it ran in none, so it needs no replan`);
    // The engine does not retry a clause its checker could not prove either way: the PM replans it (structured acceptance).
    for (const [i, ticket] of batch.tickets.entries()) if (judged[i].verificationStatus === 'unproven') {
      const listed = result.results[i].verifier?.clauses, unproven = Array.isArray(listed) ? listed.filter(c => c?.verdict === 'unproven') : [];
      for (const entry of unproven) next.push(`${ticket.id} is not committed: its checker could not prove acceptance clause ${plain(entry.clause)} ("${plain(ticket.acceptance?.[entry.clause - 1] ?? '')}") either way (${plain(entry.evidence)}). Replan the clause so that it can be proved, and file the ticket again in a later batch`);
      if (!unproven.length) next.push(`${ticket.id} is not committed: its checker could not prove an acceptance clause either way, and the return does not say which. Read the checker's report, replan the clause so that it can be proved, and file the ticket again in a later batch`);
    }
    if (filesFailed.length) next.push(`The kit's check of the files of ${filesSaid(filesFailed)} failed: ${dependents.length ? `they, and ${dependents.join(', ')}, which build on them,` : 'they'} did not pass and are not committed. Replan them for a later batch`);
    const rewrittenFiles = findings.find(finding => finding.code === 'TICKET_FILES_CHANGED_BY_COMMANDS')?.tickets ?? [];
    if (rewrittenFiles.length) next.push(`After the verification commands ran, the kit's check of the files of ${filesSaid(rewrittenFiles)} failed: a command changed files the check had passed, and the commands judged a tree that held them, so no ticket is committed. Replan these tickets for a later batch, with commands that leave their files as written`);
    const wroteOutside = findings.some(finding => ['VERIFICATION_WROTE_OUTSIDE', 'VERIFICATION_PASSED_ON_RETRY'].includes(finding.code)) ? strictReason(verification, 'after') : null;
    if (wroteOutside) next.push(`The verification commands passed, but ${wroteOutside}. commit refuses this tree as not verified unless given --not-verified with a reason; what the commands wrote is left in the work tree`);
    if (unread.length) next.push(`The kit could not read what Git would record for the changed paths of ${unread.join(', ')} (git add refuses one of them: a repository with no commit, a path beyond a symbolic link, a line-ending rule), so it cannot say what a commit would hold`);
    const aside = setAsideList.filter(entry => entry.state === 'patch'), stuck = setAsideList.filter(entry => entry.state === 'in-tree'), advice = patchAdvice(setAsideList);
    if (aside.length) next.push(`The work of ${aside.map(entry => `${entry.ticket} (${entry.patch})`).join(', ')}, which did not pass, was set aside as a patch, out of the work tree, so that the kit verifies only what it commits`);
    next.push(...[advice.ready, advice.refused, advice.stuck].filter(Boolean));
    const rewritten = findings.find(finding => finding.code === 'VERIFICATION_CHANGED_TREE');
    if (rewritten) next.push(`The verification commands passed but changed ${rewritten.paths.slice(0, 10).map(plain).join(', ')}${rewritten.paths.length > 10 ? ', ...' : ''} again on a second complete pass: no pass judged the bytes that would be committed, so commit refuses them unless you run the commands yourself on the commits and give --not-verified with a reason. Make the commands leave the tree as they found it (check, do not rewrite)`);
    const notRun = findings.find(finding => finding.code === 'VERIFICATION_NOT_RUN');
    if (notRun) next.push(`The kit did not verify the tree it will commit: ${notRun.reason} (${notRun.paths.slice(0, 10).map(plain).join(', ')}${notRun.paths.length > 10 ? ', ...' : ''}), and a run would have judged that with the planned commits. commit refuses this tree unless given --not-verified with a reason: run the passed tickets' verification commands yourself on a tree that holds only the planned commits first. If a command writes outside every ticket a path Git does not ignore (a cache), this repeats in every batch, since no command of the kit clears that path: ignore such paths in the product's .gitignore to get the verification`);
    if (findings.some(finding => finding.code === 'HOOK_SAW_NO_WORKER')) next.push('The hook logged no call of this batch\'s workers: either the session that ran the batch did not load the write-boundary hook of the team root (.claude/settings.json), so the write limits were not enforced, or the hook ran and could not append to its log (.claude/rw-write-boundary.log.jsonl), so what it decided is not known. Inspect every changed path before any commit by hand, and run the next batch from a session that loads the hook, with that log writable');
    const missing = findings.find(finding => finding.code === 'CHECK_RUNS_MISSING')?.commands ?? [];
    if (missing.length) next.push(`The checker ran ${missing.map(entry => `${plain(entry.command)} (${entry.seen} of ${entry.needed})`).join(', ')} fewer times than the tickets that passed verify with it: a ticket passed without its checker running its verification commands, and the log cannot say which. Run the verification commands yourself before any commit by hand`);
    if (!holdAll && left.length) next.push(`Paths are left uncommitted in the product; the next batch refuses until they are dealt with, or it is started as is. Once the batch is committed or archived, save the work each ticket left as a patch, out of the work tree, with: ${LEFT_COMMAND}; commit or discard by hand only what belongs to no ticket`);
    // ADR 0010, amendment of 2026-11-27: a file another package builds against changed; the follow-up is the PM's to file.
    const crossed = Array.isArray(batch.packages?.packages) ? interfaceChanges(batch.packages.packages, tickets.map(ticket => ({ ...ticket, package: batch.tickets.find(entry => entry.id === ticket.id).package?.name }))) : [];
    const crossedBy = [...new Set(crossed.map(entry => entry.ticket))].map(ticket => ({ ticket, paths: crossed.filter(entry => entry.ticket === ticket).map(entry => entry.path), readBy: [...new Set(crossed.filter(entry => entry.ticket === ticket).flatMap(entry => entry.readBy))] }));
    for (const { ticket, paths, readBy } of crossedBy) next.push(`${ticket} changed ${paths.map(plain).join(', ')}, which ${readBy.join(', ')} read: file a ticket for each package that must follow, with dependsOn on ${ticket}, or record in ${LEDGER} why none is needed`);
    // The owner's command is printed whole, from the instance root, with the file it takes: team-mode.mjs confirms only at a TTY.
    const limits = limitsReached(batch.limits, result, refused, { stopped: stoppedAtLimit(checkRuns, exits), listed: batch.tickets.map(ticket => ticket.verificationCommands ?? batch.verificationCommands), productRoot: product }), proposed = Object.assign({}, ...limits.map(entry => entry.proposal ?? {}));
    if (Object.keys(proposed).length) try {
      replace(join(instance, LIMITS_PROPOSAL), proposed);
      next.push(`A change of limits is proposed in ${LIMITS_PROPOSAL}. The owner decides, and a value the owner declined before gets no new to-do unless the limit changed since; to apply it, type in a separate interactive terminal (a ! command inside Claude Code is not one): cd ${shellWord(instance)} && node kit/scripts/team-mode.mjs limits ${LIMITS_PROPOSAL} --instance .`);
    } catch { next.push(`The proposed change of limits could not be written to ${LIMITS_PROPOSAL}; it is ${JSON.stringify(proposed)}`); }
    const reviewers = Object.keys(reviews);
    if (unstaffed.length) next.push(`Not reviewed, as the role is not a reviewer of the batch (${batch.review.reviewers.join(', ')}): ${unstaffed.join('; ')}`);
    if (reviewers.length) next.push(`The batch is in review: brief each reviewer with ${reviewers.map(reviewer => `rw-batch.mjs review-brief --reviewer ${reviewer} --instance <instance-root>`).join(', and ')}; no batch, switch or change of limits starts until the review is over`);
    const status = () => findings.length || account.blockers.length || reviewers.length ? 'review' : 'clean';
    try { appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} BATCH ${batch.runId} CLOSED (${status()}): ${passed} of ${tickets.length} ticket(s) passed; ${commits.length} to commit, ${left.length} changed path(s) left${aside.length ? `; set aside as patches: ${aside.map(entry => `${entry.ticket} ${entry.patch}`).join(', ')}` : ''}${stuck.length ? `; not set aside, left in the work tree: ${stuck.map(entry => entry.ticket).join(', ')}` : ''}${reviewers.length ? `; review required by ${reviewers.join(', ')}` : ''}${findings.length ? `; findings: ${findings.map(finding => finding.code).join(', ')}` : ''}.\n`); }
    catch { findings.push({ code: 'LEDGER_NOT_WRITTEN' }); }
    if (crossedBy.length) try { appendToLedger(join(instance, LEDGER), crossedBy.map(({ ticket, paths, readBy }) => `${at.slice(0, 10)} BATCH ${batch.runId} CHANGED AN INTERFACE (owner spot review): ${paths.map(plain).join(', ')} by ${ticket}; read by ${readBy.join(', ')}: file a ticket for each package that must follow, with dependsOn, or record why none is needed.\n`).join('')); }
    catch { findings.push({ code: 'LEDGER_NOT_WRITTEN' }); }
    // The engine's return is kept beside the record, which carries its digest: the settlement of usage needs it, and so does anyone who audits the batch.
    const kept = JSON.parse(JSON.stringify(result));
    const record = sealed({ schemaVersion: 1, stage: 'batch-closed', runId: batch.runId, batchDigest: batch.digest, closedAt: at, status: status(),
      account, returnDigest: digest(kept), tickets, reviews, commits, left, holdAll, ...(shared.length ? { shared } : {}), ...(crossed.length ? { interfaceChanges: crossed } : {}), hook, ...(runCheck ? { runCheck } : {}), ...(counted ? { checkRuns: { attribution: 'batch', commands: counted }, checkExits: { commands: checkExits } } : {}), setAside: setAsideList, verification, findings, limits, boundaryClosed, leaseReleased, ...(retaken ? { lockRetaken: true } : {}), next });
    replace(join(instance, RETURN_FILE), kept);
    replace(afterPath, record);
    return record;
  } catch (error) { return refuse(error); } finally { if (unreleased) releaseLease({ productRoot: product, lease: unreleased }); }
}
