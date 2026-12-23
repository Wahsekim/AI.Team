import { readFileSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { acquireLease, releaseLease, readLease } from './lease.mjs';
import { freezeRun, launchScript, ENGINE } from './run-args.mjs';
import { openBoundary, closeBoundary, readBoundary, quotable, stateOf, searchScriptOf, UNQUOTABLE } from './write-boundary.mjs';
import { observeIsolation } from './isolation.mjs';
import { rosterWrapper } from './switch.mjs';
import { loadReview, isReviewListError, triggerChanges, recordFrozen } from './review-triggers.mjs';
import { blockedTickets } from './escalations.mjs';
import { periodicDue, periodicDueReason, betweenOpen, smokeBatch, runsBeside } from './review-periodic.mjs';
import { resumePlan, applyResume, revertResume } from './batch-resume.mjs';
import { checkOnlySource } from './batch-check-only.mjs';
import { settleAborted } from './review-resolve.mjs';
import { earlierRuns } from './earlier-runs.mjs';
import { loadPackages, isPackagesError, packagedTicket, packageOf, PACKAGES } from './packages.mjs';
import { checkBase } from './baseline.mjs';
import { readSetting, frozenSetting, routedSetting } from './external-setting.mjs';
import { disposeRun } from './external-call-state.mjs';
import { methodCatalog, selectMethods } from './methods.mjs';
import { usedLine } from './setup.mjs';
import { pinnedKit } from './smoke-evidence.mjs';
import { reviewHistory } from './review-estimate.mjs';
import { undelivered } from './batch-deliver.mjs';
import { unindexedLessons, LESSONS_FILE } from './lessons.mjs';
import { readingsAtOpen } from './dispatch-reading.mjs';
import { lifecycleCounters, LIFECYCLE } from './lifecycle-counter.mjs';
import { originProblem, originDropped } from './scan-decisions.mjs';
import { planChecksOf, REFUSED as PLAN_REFUSED } from './plan-checks.mjs';
import { Refusal, need, gather, needNone, each } from './refusals.mjs';
import { BATCH_FILE, LAUNCH_FILE, AFTER_FILE, PROGRESS_FILE, RETURN_FILE, SETTLE_FILE, ARCHIVE, REVIEW_FILE, VERDICTS_FILE, RUN_ID, LEDGER, refuse, exists, readJSON, plain } from './batch-files.mjs';
import { settles } from './batch-record.mjs';
import { covers, overlap, guards } from './path-grants.mjs';
import { declaredOf } from './declared-reasons.mjs';
import { hooksOf, contentOf, entriesOf } from './product-state.mjs';
import { checkProduct, productListings, checkSpelling, hiddenFromGit, checkFilesInProduct } from './batch-product.mjs';
import { methodChoices, gitCommandsOf, inputOf, workerRules, verifiedMethods } from './batch-input.mjs';
import { liveTeam, checkRunsAgain, setupConfirmation, confirmedOnly, withinOutput, checkForm, withinReview } from './batch-admission.mjs';
import { outsideCommits } from './outside-commits.mjs';
import { boundaryRebuild, toldOwner } from './owner-step.mjs';
import { archivesOf, recordsOf, ticketsOf } from './batch-archive.mjs';

// ADR 0010, decisions 8 to 12: the one command a PM runs before a batch in a standing Router/Worker team.
// It builds the engine's inputs from the PM's tickets, checks the product repository, computes the ceiling,
// takes the lock and opens the write boundary. A refusal leaves the team and the product as they were.
// What a standing team accepts by decision: no sandbox is required, and Git-ignored build output is tolerated.
const STANDING = ['BASH_NOT_SANDBOXED', 'IGNORED_PATHS_PRESENT'];

export async function beforeBatch({ teamRoot, instanceRoot, batch, startAsIs = false, manifest, runner, canSleep, testOnlyBase, testOnlyPlatform }) {
  let lease = null, opened = false, instance, productRoot;
  // The draft's problems found from the plan checks to the lock, answered with any refusal that comes after them.
  const applied = [], problems = [];
  try {
    let early;
    ({ instance, productRoot, limits: early } = liveTeam(teamRoot, instanceRoot));
    const asleep = canSleep?.();
    need(!asleep, asleep);
    need(!exists(join(instance, BATCH_FILE)) && !exists(join(instance, AFTER_FILE)), `A batch is already open (${BATCH_FILE}); close it with after and commit, or abort it, before starting another`);
    const standing = readBoundary(instance), beside = runsBeside(batch, standing);
    need(beside || !standing?.periodic, betweenOpen(standing?.runId, smokeBatch(batch)));
    need(beside || !standing || stateOf(standing) !== 'review', `Batch ${plain(standing?.runId ?? '(unnamed)')} is in review: no batch opens until its review is over. Brief each reviewer with: rw-batch.mjs review-brief --reviewer <reviewer> --instance <instance-root>; or abort it with: rw-batch.mjs abort --instance <instance-root>`);
    // ADR 0010, amendment of 2026-11-18: a batch that ran is settled, or marked as not metered, before the next one opens.
    const archives = archivesOf(instance);
    // ADR 0012, decision 5: reviews an abort could not finalize are finalized here first; what is still owed holds only the tickets they cover.
    const owed = settleAborted(instance, archives.filter(id => !id.startsWith('.')));
    const disposal = archives.filter(id => !id.startsWith('.')).flatMap(id => disposeRun(instance, id, testOnlyBase));
    const unsettled = archives.filter(id => !id.startsWith('.') && exists(join(instance, ARCHIVE, id, 'after.json')) && !settles(readJSON(join(instance, ARCHIVE, id, 'settlement.json')), id)).sort();
    need(!unsettled.length, `The usage of ${unsettled.length === 1 ? 'batch' : 'batches'} ${unsettled.slice(0, 5).map(plain).join(', ')} was not settled. Settle it first: rw-batch.mjs settle METER.json --instance <instance-root> --run ${plain(unsettled[0])}; if it cannot be measured: rw-batch.mjs settle --not-metered "<reason>" --instance <instance-root> --run ${plain(unsettled[0])}`);
    // Each archive's batch record is read once here; one that cannot be read is kept, as null, for the commits made outside the kit.
    const archivedAll = recordsOf(instance, archives), archivedRecords = archivedAll.filter(({ record }) => record && typeof record === 'object');
    const pending = undelivered(instance, archivedAll);
    need(!pending, pending, 'PREVIOUS_BATCH_UNDELIVERED');
    const archived = ticketsOf(archivedRecords);
    const bundle = verifiedMethods(), choices = methodChoices(bundle);
    checkForm(batch, archived, choices);
    const plan = planChecksOf({ instance, tickets: batch.tickets, productRoot });
    if (plan.refusal?.code === PLAN_REFUSED) problems.push(new Refusal(plan.refusal.reason, plan.refusal.code)); else need(!plan.refusal, plan.refusal?.reason);
    const unindexed = unindexedLessons(instance, batch.tickets);
    need(!unindexed.length, `These lessons are not in the index ${LESSONS_FILE}: ${unindexed.join('; ')}. A ticket names only lessons the index holds: drop the id, or have the Coach add the lesson first. Nothing was started`);
    // Read again under the lock below; checked now as well, since it needs nothing from the product.
    problems.push(...gather(() => confirmedOnly(instance, batch, early))); setupConfirmation(instance, batch);
    withinOutput(batch, early);
    // Owner rule of 2026-11-20: an escalated ticket blocks only itself and the tickets related to it; the rest of the plan goes on.
    const unnamed = owed.find(entry => !entry.tickets.length);
    need(!unnamed, `Batch ${plain(unnamed?.id)} holds reviews an abort could not finalize (${unnamed?.reason}), and its archived records name no ticket: no batch opens until that cause is removed. Then run before again: it finalizes those reviews first`, 'REVIEW_NOT_FINALIZED');
    const waiting = blockedTickets({ instance, tickets: batch.tickets, archived, open: owed }), why = id => owed.find(entry => entry.id === id).reason;
    need(!waiting.length, `These tickets wait for reviews an abort could not finalize: ${waiting.slice(0, 10).map(entry => `${plain(entry.ticket)} (batch ${plain(entry.escalation)}: ${why(entry.escalation)})`).join(', ')}. Remove that cause, then run before again: it finalizes those reviews first, from the archived records. A batch without these tickets, or tickets that resume their saved work, opens`, 'REVIEW_NOT_FINALIZED');
    const blocked = blockedTickets({ instance, tickets: batch.tickets, archived });
    need(!blocked.length, `These tickets are blocked by an escalation the owner has not acknowledged: ${blocked.slice(0, 10).map(entry => `${plain(entry.ticket)} (${plain(entry.escalation)})`).join(', ')}. A ticket is blocked when it is the escalated ticket, its paths overlap that ticket's paths, it depends on a blocked ticket, or it resumes the saved work of one. Report the escalation to the owner and replan: a batch without these tickets opens. The owner lifts an escalation at an interactive terminal with: team-mode.mjs acknowledge <escalation id> --instance <instance-root>`, 'TICKET_ESCALATED');
    // Removals are judged against the archive, which a commit's record points to; a batch aborted before after is not archived.
    const lastFrozen = archivedRecords.map(({ record }) => record).filter(record => typeof record.openedAt === 'string').sort((a, b) => a.openedAt.localeCompare(b.openedAt)).at(-1)?.review;
    // ADR 0011, decision 10: the trigger list is frozen into the batch; a change since the last batch is logged once it opens.
    let review;
    try { review = loadReview({ instance }); } catch (error) { if (isReviewListError(error)) need(false, `${error.message}. Nothing was started`); throw error; }
    // Owner decision of 2026-11-20: every reviewer of the kit is staffed before a batch can need it.
    // A declared-sensitive ticket is flagged for Security by name (ADR 0011, decision 6).
    need(review.reviewers.includes('security'), 'The kit\'s review list names no security reviewer; a declared-sensitive ticket would go unreviewed. Nothing was started');
    const staffed = review.reviewers.map(reviewer => [reviewer, rosterWrapper(instance, reviewer)]), unstaffed = staffed.find(([, found]) => !found.name);
    need(!unstaffed, `The reviewer ${unstaffed?.[0]} is not staffed (${unstaffed?.[1].gap}); every reviewer (${review.reviewers.join(', ')}) is needed before a batch opens. A team installed before the kit had the code reviewer gets it with: node kit/scripts/install-code-reviewer.mjs <instance-root>. Any other is staffed in the Router/Worker team's governance, then switch again. Nothing was started`);
    const reviewWrappers = Object.fromEntries(staffed.map(([reviewer, found]) => [reviewer, found.name])), origin = originProblem({ instance, tickets: batch.tickets, archives: archivedAll });
    need(!origin, origin?.reason, origin?.code);
    const reviewedBefore = reviewHistory(instance, archivedAll.map(({ id }) => id));
    withinReview(batch, review, early.authorizationPerReviewerCall, reviewedBefore);
    let team;
    try { team = loadPackages({ instance, productRoot }); } catch (error) { if (isPackagesError(error)) need(false, `${error.message}. Nothing was started`); throw error; }
    const scoped = batch.tickets.map(ticket => { try { return packagedTicket(batch, team, ticket); } catch (error) { if (!(error instanceof Refusal)) throw error; problems.push(...each(error)); return ticket; } });
    needNone(problems);
    batch = { ...batch, tickets: scoped };
    const packages = batch.tickets.map(ticket => packageOf(team, ticket));
    // ADR 0011, decision 7: a due periodic review is recorded before the next batch; one not obtained counts as recorded.
    const periodic = periodicDue({ instance, reviewers: review.periodic });
    need(smokeBatch(batch) || !periodic.due.length, periodicDueReason(periodic), 'PERIODIC_REVIEW_DUE');
    checkProduct(productRoot, startAsIs === true);
    const held = readLease({ productRoot });
    // A command's lock is judged by acquireLease, which takes it over once its process is gone.
    need(!(held.status === 'held' && held.lease.teamRoot === instance && held.lease.commandPid === undefined), 'This team holds the lock on the product repository but has no open batch: another "before" is running, or an earlier one died half-way. If nothing is running, clear it with: rw-batch.mjs abort --instance <instance-root>');

    const taken = acquireLease({ teamRoot: instance, productRoot });
    need(!taken.errors, `The lock on the product repository could not be taken: ${taken.errors?.[0]?.reason}`);
    lease = taken.lease.digest;
    // With the lock held, no switch and no change of limits can run: what is read now is what the batch uses.
    const { profile, limits } = liveTeam(teamRoot, instanceRoot), product = checkProduct(productRoot, startAsIs === true), count = batch.tickets.length, rules = workerRules(instance), readings = readingsAtOpen(instance);
    const external = readSetting(instance);
    need(!external.refusal, `${external.refusal}. Nothing was started`, 'EXTERNAL_SETTING_REFUSED');
    // In a batch a worker's shell runs the commands the owner confirmed for the team, and no other, from the product root.
    need(quotable(productRoot), UNQUOTABLE);
    confirmedOnly(instance, batch, limits);
    withinOutput(batch, limits);
    const estimated = withinReview(batch, review, limits.authorizationPerReviewerCall, reviewedBefore, routedSetting(frozenSetting(external.setting, testOnlyPlatform))?.roles);
    const setup = setupConfirmation(instance, batch);
    // Decision 11: paths already changed are kept out of the tickets' commits, so none may lie where a ticket writes.
    const mixed = product.preexisting.filter(path => batch.tickets.some(ticket => ticket.paths.some(grant => covers(grant, path))));
    need(!mixed.length, `These paths are already changed and lie where a ticket of this batch writes (${mixed.slice(0, 5).map(plain).join(', ')}); they could not be kept out of its commit. Commit or discard them first`);
    const listings = productListings(productRoot);
    needNone(batch.tickets.flatMap(ticket => gather(() => { checkSpelling(listings, ticket); checkFilesInProduct(productRoot, ticket); })));
    const resumes = batch.tickets.map(ticket => ticket.resume === undefined ? null : resumePlan({ instance, productRoot, ticket }));
    for (const resume of resumes) need(!resume?.problem, resume?.problem);
    const plans = resumes.map(resume => resume?.plan ?? null), resumedPaths = plans.flatMap(plan => plan?.paths ?? []);
    const runsOf = earlierRuns(instance, archivedRecords), ran = batch.tickets.map((ticket, i) => runsOf(ticket, plans[i])), dropped = originDropped(batch.tickets, ran);
    need(!dropped, dropped?.reason, dropped?.code);
    checkRunsAgain(instance, batch.tickets, ran);
    const unseen = resumedPaths.length ? hiddenFromGit(productRoot, resumedPaths) : [];
    need(!unseen.length, `A resumed patch changes ${plain(unseen[0])}, which Git is told not to look at (assume-unchanged or skip-worktree): what the work tree holds there is not what Git reports. Clear it with: git update-index --no-assume-unchanged --no-skip-worktree -- <path>`);
    const gitCommands = batch.tickets.map(gitCommandsOf);
    const closed = readBoundary(instance);
    need(closed && closed.productRoot === productRoot, 'The write-boundary file is missing or was changed. Rebuild it with: node kit/scripts/team-mode.mjs boundary --instance <instance-root>', undefined, () => boundaryRebuild(instance));
    const besideReview = runsBeside(batch, closed) ? closed.runId : null;
    need(besideReview || stateOf(closed) === 'closed', 'The write boundary is open: an earlier batch was not closed. Clear it with: rw-batch.mjs abort --instance <instance-root>');
    const hooks = hooksOf(productRoot), hooked = batch.tickets.flatMap(ticket => ticket.paths.filter(path => hooks.guarded.some(guard => overlap(path, guard) || overlap(path, `${guard}/**`))));
    need(!hooked.length, `The repository's commit hooks live in ${hooks.guarded.join(', ')}; no ticket writes there (${hooked.slice(0, 5).join(', ')}): a hook runs as the PM at the next commit`);
    const scanned = batch.tickets.flatMap(ticket => ticket.paths.filter(path => (limits.pushGatePaths ?? []).some(guarded => guards(guarded, path))).map(path => `${ticket.id} ${plain(path)}`));
    need(!scanned.length, `These tickets could write a file the push-gate check reads (${scanned.slice(0, 5).join(', ')}; pushGatePaths: ${limits.pushGatePaths?.map(plain).join(', ')}): the check runs from the commits it judges, so a ticket could change what judges it. Nothing was started. Leave those paths out of the tickets; the scanner's files change through an owner-reviewed commit outside the batch`);
    const wrappers = Object.fromEntries(Object.entries(closed.wrappers).filter(([, entry]) => entry.duty !== 'review').map(([name, entry]) => [entry.duty, name]));
    const outside = outsideCommits(instance, archivedAll, productRoot, product.branch);

    // The default id is new at every "before": the same tickets prepared again are another run, and a run is told by its id.
    const counters = lifecycleCounters(instance), counter = counters[0] ?? null, first = batch.nextLifecycleNumber ?? counter;
    need(counters.length < 2, `${LIFECYCLE} has ${counters.length} "Next NNN to assign" lines: leave one, with the number of the next entry`);
    need(first !== null && (counter === null || first === counter), counter === null ? `${LIFECYCLE} has no "Next NNN to assign" line: give "nextLifecycleNumber" in the batch`
      : `The batch gives nextLifecycleNumber ${plain(first)} and ${LIFECYCLE} says the next entry is ${counter}: leave the field out and "before" takes the number the ledger holds`);
    const runId = batch.runId ?? `rw-${product.head.slice(0, 8)}-L${first}-${Date.now().toString(36)}`;
    need(typeof runId === 'string' && RUN_ID.test(runId) && !exists(join(instance, ARCHIVE, runId)), `The run id ${plain(runId)} is not a plain identifier, or a batch of that id was already closed; give another "runId"`);
    // The briefs of a run and of a review between batches lie under their ids, and some file systems ignore case.
    need(!besideReview || runId.toLowerCase() !== besideReview.toLowerCase(), `The run id ${plain(runId)} is the id of the open periodic review: this batch's briefs would replace that review's. Nothing was started; give another "runId", or leave it out`);
    // Decision 10: the ceiling is computed, never chosen. The engine stops dispatching at 80% of it.
    const ceiling = count * limits.outputAllowancePerTicket + limits.guardianOutputShare, allPaths = [...new Set(batch.tickets.flatMap(ticket => ticket.paths))].sort();
    const run = { rounds: count, date: batch.date ?? new Date().toISOString().slice(0, 10), nextLifecycleNumber: first, runId,
      budgetCeilingTokens: ceiling, estimatedOutputTokens: Math.floor(ceiling / 2), guardianEstimateTokens: limits.authorizationPerTicket, maxAttemptsPerTicket: limits.attemptsPerTicket };
    const inputs = batch.tickets.map((ticket, i) => inputOf(ticket, { batch, profile, wrappers, product, productRoot, searchScript: searchScriptOf(resolve(teamRoot)), limits, allPaths, gitCommands: gitCommands[i], resumedPaths: plans[i]?.paths,
      ranBefore: ran[i].count ? { runs: ran[i].runs, count: ran[i].count, replan: ticket.replan } : null, pkg: packages[i], bundle, choices, rules }));
    // A ticket's text as the batch seals it: what a later batch compares to tell the same ticket (batch-check-only.mjs).
    const sealed = batch.tickets.map((ticket, i) => ({ id: ticket.id, title: ticket.title, goal: ticket.goal, acceptance: ticket.acceptance, commitMessage: ticket.commitMessage ?? `${ticket.id}: ${ticket.title}`, paths: ticket.paths, expectedPaths: inputs[i].proposal.expectedPaths, dependsOn: ticket.dependsOn ?? [], ...(ticket.sharedPaths ? { sharedPaths: ticket.sharedPaths } : {}), moves: ticket.moves ?? [], deletes: ticket.deletes ?? [], declared: declaredOf(ticket, batch.sensitivePaths), ...(ticket.origin ? { origin: ticket.origin } : {}), ...(ticket.readFirst ? { readFirst: ticket.readFirst } : {}),
      // The receipt of each method injected into the frozen brief, or "none": what the PM chose, counted at settle.
      methods: Object.fromEntries(Object.entries(ticket.methods).map(([duty, id]) => [duty, id === 'none' ? 'none' : selectMethods(bundle, methodCatalog(bundle), [id], duty, [id])[0].receipt])), ...(ticket.verificationCommands ? { verificationCommands: ticket.verificationCommands } : {}), ...(ticket.setupCommands ? { setupCommands: ticket.setupCommands } : {}), ...(ticket.lessons ? { lessons: ticket.lessons } : {}),
      ...(packages[i] ? { package: { name: packages[i].name, dir: packages[i].dir, interfaces: packages[i].interfaces, ...(packages[i].conventions ? { conventions: { path: packages[i].conventions.path, digest: packages[i].conventions.digest } } : {}) } } : {}) }));
    const checks = batch.tickets.map((ticket, i) => (ticket.checkOnly ? checkOnlySource({ instance, head: product.head, ticket, plan: plans[i], sealed: sealed[i], commands: batch.verificationCommands, runs: ran[i].every }) : null));
    for (const check of checks) need(!check?.problem, check?.problem);
    // An owner's exec worker could rewrite a shared file after its follower's work passed, and a follower's patch holds its owner's edit of it.
    for (const ticket of batch.tickets) for (const path of ticket.sharedPaths ?? []) {
      const owner = batch.tickets.find(other => other !== ticket && other.paths.some(entry => overlap(entry, path)));
      need(Boolean(ticket.checkOnly) === Boolean(owner.checkOnly), `Tickets ${owner.id} and ${ticket.id} share ${path}: they run check-only together or not at all. Give checkOnly to both, or leave it out of both`);
    }
    // The engine skips the dependents of a ticket whose check failed: it gets the dependencies inside this batch, by each ticket's own id.
    const dependsOn = batch.tickets.map(ticket => (ticket.dependsOn ?? []).map(id => batch.tickets.find(other => other.id.toLowerCase() === id.toLowerCase())?.id).filter(Boolean));
    // A board past the bound of the arguments keeps its own code: the PM answers it by moving tickets, not by changing one.
    const freeze = async given => {
      const frozen = await freezeRun({ inputs, run: given, teamRoot: instance, methodBundle: bundle, standingBatch: true, dependsOn, checkOnly: checks.map(Boolean) }), [refused] = frozen.errors ?? [];
      need(!refused, `The batch cannot be frozen: ${refused?.field}: ${refused?.reason}`, refused?.code === 'ARGS_TOO_LARGE' ? 'ARGS_TOO_LARGE' : undefined);
      return frozen;
    };
    let frozen = await freeze(run);
    if (manifest) {
      const chained = await manifest(frozen.args, { teamRoot: instance, productRoot, allowDirty: startAsIs === true });
      need(!chained.errors, chained.errors?.[0]?.reason);
      frozen = await freeze({ ...run, launchManifestDigest: chained.digest });
    }
    // The PM launches the engine by this script's path: the frozen arguments are never retyped.
    const engine = readFileSync(join(instance, ENGINE)), script = launchScript(engine, frozen.args);
    need(bytesDigest(engine) === frozen.record.engineDigest && script !== null, `${ENGINE} changed while the batch was being frozen, or does not read its arguments in exactly one place; run pin-kit.sh again, then before`);
    const isolation = observeIsolation({ teamRoot: instance, productRoot, lease, dispatch: 'engine', standing: [...STANDING, ...(startAsIs === true ? ['PRODUCT_DIRTY'] : [])] });
    need(!isolation.errors && isolation.status === 'clear', `The team or the product is not in a state to run a batch: ${isolation.errors?.[0]?.reason ?? isolation.findings.filter(f => f.severity !== 'accepted').map(f => `${f.code} (${f.detail})`).join('; ')}`);
    // Last of the checks, as the slowest; under the lock, so no other team's batch writes the tree they judge.
    const base = checkBase({ instance, productRoot, head: product.head, preexisting: product.preexisting, commands: batch.verificationCommands, allowed: limits.allowedCommands, declared: limits.verificationEnv ?? {}, run: runner });
    need(!base, base, 'BASE_TREE_NOT_VERIFIED');
    // Nothing may have appeared in the product since it was read: what is there now is what the record says was there.
    const now = checkProduct(productRoot, startAsIs === true);
    need(now.head === product.head && now.branch === product.branch && digest(now.preexisting) === digest(product.preexisting), 'The product repository changed while the batch was being prepared; run the command again');
    need(readLease({ productRoot }).lease?.digest === lease, 'The lock on the product repository was released while the batch was being prepared; run the command again');

    // The write boundary opens last, once nothing can refuse the batch any more but the record itself.
    const boundary = openBoundary({ teamRoot: instance, productRoot, writePaths: allPaths, commands: batch.verificationCommands, execCommands: [...gitCommands.flat(), ...batch.tickets.flatMap(ticket => ticket.setupCommands ?? [])], besideReview });
    opened = true;
    for (const plan of plans.filter(Boolean)) { applyResume(productRoot, plan); applied.push(plan); }
    // With every patch in the tree, a check-only ticket's paths hold what the earlier close sealed as passed, as Git would record it.
    batch.tickets.forEach((ticket, i) => { if (!checks[i]) return;
      let entries = null; try { entries = entriesOf(productRoot, product.head, checks[i].paths); } catch { /* a path Git cannot stage is not the content that passed */ }
      need(entries && digest(entries) === digest(checks[i].entries), `Ticket ${ticket.id} cannot run check-only: its patch does not give the content that passed its check in batch ${checks[i].source.runId}; it was changed since it was saved. Leave checkOnly out and the exec worker takes up the resumed work`); });
    const at = new Date().toISOString(), runsAgain = batch.tickets.flatMap((ticket, i) => ran[i].count ? [{ ticket: ticket.id, count: ran[i].count, replan: ticket.replan }] : []);
    const body = { schemaVersion: 1, stage: 'batch-open', runId: frozen.args.runId, openedAt: at, productRoot, productHead: product.head, branch: product.branch,
      startedAsIs: startAsIs === true, preexisting: product.preexisting, preexistingContent: contentOf(productRoot, product.preexisting), hooks, lease, boundaryDigest: boundary.digest, hookLogsCommands: true, hookLogsExits: true, hookLogsSearches: true, runFaultJudged: true, isolationDigest: isolation.digest,
      limits, ceiling: { outputTokens: ceiling, stopLine: Math.floor(ceiling * 4 / 5) },
      tickets: batch.tickets.map((ticket, i) => ({ ...sealed[i], earlierRuns: { runs: ran[i].runs, count: ran[i].count }, ...(ticket.continues ? { continues: ticket.continues } : {}), ...(ticket.replan ? { replan: ticket.replan } : {}),
        ...(plans[i] ? { resume: { patch: plans[i].patch, digest: plans[i].digest, paths: plans[i].paths, content: contentOf(productRoot, plans[i].paths) } } : {}), ...(checks[i] ? { checkOnly: checks[i].source } : {}) })),
      ...(runsAgain.length ? { runsAgain } : {}), ...(team ? { packages: { file: PACKAGES, digest: team.digest, packages: team.packages.map(({ name, dir, interfaces }) => ({ name, dir, interfaces })) } } : {}), sensitivePaths: batch.sensitivePaths, verificationCommands: batch.verificationCommands, review, reviewWrappers, reviewEstimate: estimated, triggerChanges: triggerChanges(lastFrozen, review), outsideCommits: outside, ...(setup ? { setup } : {}), externalReviewer: frozenSetting(external.setting, testOnlyPlatform),
      // The files the sections of the arguments were rendered from; smoke-verify walks each section by these sizes and digests.
      workerRules: Object.fromEntries(Object.entries(rules).map(([name, { path, digest: sealed, text }]) => [name, { path, digest: sealed, bytes: Buffer.byteLength(text) }])),
      readings, planChecks: plan.checks, launchManifest: manifest ? 'chained' : 'absent', kit: { commit: pinnedKit(instance) }, runRecord: frozen.record, args: frozen.args, launch: { script: LAUNCH_FILE, digest: bytesDigest(script) } };
    const record = { ...body, digest: digest(body) };
    // The ledger lines come before the record: a before that dies between leaves lines of a batch that never opened, which
    // the next before writes again, and never an open batch the ledger does not name.
    // Decision 11: starting on a repository that is not clean is the PM's explicit choice, and it is logged.
    if (record.startedAsIs && product.preexisting.length)
      appendFileSync(join(instance, LEDGER), `${at.slice(0, 10)} BATCH ${record.runId} STARTED AS IS: ${product.preexisting.length} path(s) were already changed and are kept out of the tickets' commits (${product.preexisting.slice(0, 10).map(plain).join(', ')}${product.preexisting.length > 10 ? ', ...' : ''}).\n`);
    // The resumed work enters the batch as the ticket's: the ledger names the patch it came from.
    const resumed = record.tickets.filter(entry => entry.resume).map(entry => `${at.slice(0, 10)} BATCH ${record.runId} RESUMES ${entry.id} from ${plain(entry.resume.patch)} (${entry.resume.digest.slice(0, 19)}…, ${entry.resume.paths.length} path(s)), applied to the work tree by before.\n`).join('')
      + record.tickets.filter(entry => entry.checkOnly).map(entry => `${at.slice(0, 10)} BATCH ${record.runId} CHECKS ${entry.id} ONLY: its work passed its check in batch ${entry.checkOnly.runId} on this HEAD, with this text; no exec call.\n`).join('');
    const hand = outside.commits ?? [], made = hand.length ? `${at.slice(0, 10)} BATCH ${record.runId} COMMITS MADE OUTSIDE THE KIT (owner spot review): ${outside.count} commit(s) on ${plain(product.branch)} ${outside.reason ? `since batch ${plain(outside.since.runId)}: ${outside.reason}` : `since batch ${plain(outside.since.runId)} ended at ${outside.since.commit.slice(0, 8)}`} (${hand.slice(0, 10).map(sha => sha.slice(0, 8)).join(', ')}${outside.count > 10 ? ', ...' : ''}).\n`
      : outside.commits === null && outside.since ? `${at.slice(0, 10)} BATCH ${record.runId} COMMITS MADE OUTSIDE THE KIT CANNOT BE TOLD (owner spot review): on ${plain(product.branch)} since batch ${plain(outside.since.runId)}: ${outside.reason}.\n` : '';
    // ADR 0010, amendment of 2026-11-27: a ticket whose work ran before and was not committed is named for the owner, with its replan.
    const again = record.tickets.filter(entry => entry.earlierRuns.count).map(({ id, continues, earlierRuns: { runs, count }, replan }) => `${at.slice(0, 10)} BATCH ${record.runId} RUNS ${id} AGAIN${continues ? ` (continues ${continues})` : ''} (owner spot review): ${count} earlier run(s) by the engine that the kit did not commit: ${count > 10 ? '..., ' : ''}${runs.slice(-10).map(run => `${plain(run.runId)} as ${plain(run.ticket)} (${run.status})`).join(', ')}. Replanned by the PM: cause: ${replan.cause}; feasible: ${replan.feasible}; change: ${replan.change}.\n`).join('');
    // The setup line uses the owner's confirmation up: no later batch runs those commands on it.
    const setupRun = setup ? usedLine(at, record.runId, batch.tickets.filter(ticket => ticket.setupCommands), setup.proposal) : '';
    if (made || again || resumed || setupRun) appendFileSync(join(instance, LEDGER), made + again + resumed + setupRun);
    recordFrozen({ instance, review, changes: record.triggerChanges, runId: record.runId, at });
    // No batch is open: a record of an earlier one still in the root must not be read or archived as this one's.
    for (const file of [PROGRESS_FILE, RETURN_FILE, SETTLE_FILE, VERDICTS_FILE, ...review.reviewers.map(REVIEW_FILE)]) rmSync(join(instance, file), { force: true });
    writeFileSync(join(instance, LAUNCH_FILE), script);
    writeFileSync(join(instance, BATCH_FILE), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
    lease = null; opened = false; applied.length = 0;
    return disposal.length ? { ...record, disposal } : record;
  } catch (error) {
    const stuck = applied.reverse().filter(plan => !revertResume(productRoot, plan)).map(plan => plain(plan.patch));
    const note = stuck.length ? ` The patch ${stuck.join(', ')} was applied and could not be taken back out of the product work tree; discard what it changed before the next batch.` : '';
    if (error instanceof Refusal) {
      const all = [...new Set([...problems, ...each(error)])];
      return { errors: all.map((problem, i) => ({ code: problem.code, field: 'batch', reason: problem.message + (i ? '' : note) })), ...toldOwner(all.map(problem => problem.ownerStep)) };
    }
    return refuse((['BOUNDARY_REFUSED', 'RESUME_NOT_APPLIED'].includes(error?.code) ? error.message : `The batch could not be prepared: ${error?.code ?? error?.message}`) + note);
  } finally {
    if (opened) try { closeBoundary({ teamRoot: instance }); } catch { /* the next before names it and points to abort */ }
    if (lease) releaseLease({ productRoot, lease });
  }
}
