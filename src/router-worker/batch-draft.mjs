import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { quotable, searchScriptOf, UNQUOTABLE } from './write-boundary.mjs';
import { loadReview, isReviewListError } from './review-triggers.mjs';
import { loadPackages, isPackagesError, packagedTicket, packageOf } from './packages.mjs';
import { readSetting, frozenSetting, routedSetting } from './external-setting.mjs';
import { reviewHistory, estimateReport } from './review-estimate.mjs';
import { payloadWarnings } from './payload-estimate.mjs';
import { unindexedLessons, LESSONS_FILE } from './lessons.mjs';
import { originFormProblem, scanTicketsProblem } from './scan-decisions.mjs';
import { checkOnlyResumeProblem } from './batch-check-only.mjs';
import { compile, BRIEF_LIMIT_EXCEEDED } from './compile.mjs';
import { runsAgain, briefLengths } from './brief-lengths.mjs';
import { draftRun, planOf } from './run-args.mjs';
import { RULE_FILES } from './worker-rules.mjs';
import { Refusal, need, gather, needNone, each } from './refusals.mjs';
import { ARCHIVE, MODE_FILE, RUN_ID, exists, readJSON, plain, given } from './batch-files.mjs';
import { overlap, guards } from './path-grants.mjs';
import { blockedTickets } from './escalations.mjs';
import { linesByKind } from './review-periodic.mjs';
import { owedByAborts } from './review-resolve.mjs';
import { gitCommandsOf, inputOf } from './batch-input.mjs';
import { withoutMethods } from './batch-form.mjs';
import { teamLimits, setupConfirmable, confirmedOnly, withinOutput, checkForm, reviewOf, withinReview } from './batch-admission.mjs';
import { archivesOf, recordsOf, ticketsOf } from './batch-archive.mjs';
import { ceilingOf } from './output-sizes.mjs';

// What before refuses from the draft, the team's profiles and records, and the kit alone. before runs each check at its place in its order;
// plan-check runs them all, so a refusal that needs nothing else belongs here and not in batch.mjs.

const listed = load => { try { return load(); } catch (error) { if (isReviewListError(error) || isPackagesError(error)) need(false, `${error.message}. Nothing was started`); throw error; } };

// The first refusal of a freeze; a board past the bound of the arguments keeps its own code: the PM answers it by moving tickets, not by changing one.
export const compiled = errors => { const [refused] = errors ?? []; need(!refused, `The batch cannot be frozen: ${refused?.field}: ${refused?.reason}`, refused?.code === 'ARGS_TOO_LARGE' ? 'ARGS_TOO_LARGE' : undefined); };

// The run's own fields, as before freezes them.
export const runOf = ({ batch, limits, first, runId }) => {
  const rounds = batch.tickets.length, ceiling = ceilingOf(limits, batch.tickets);
  return { rounds, date: batch.date ?? new Date().toISOString().slice(0, 10), nextLifecycleNumber: first, runId,
    budgetCeilingTokens: ceiling, estimatedOutputTokens: Math.floor(ceiling / 2), guardianEstimateTokens: limits.authorizationPerTicket, maxAttemptsPerTicket: limits.attemptsPerTicket };
};

// Each ticket as it runs with its package, or null for one its package refuses.
function packagedOf({ instance, productRoot, batch }) {
  const team = listed(() => loadPackages({ instance, productRoot })), problems = [];
  const entries = batch.tickets.map(given => { try { const ticket = packagedTicket(batch, team, given); return { ticket, pkg: packageOf(team, ticket) }; } catch (error) { if (!(error instanceof Refusal)) throw error; problems.push(...each(error)); return null; } });
  return { team, entries, problems };
}

// What only before knows (the HEAD, the wrappers, the rules' text), stood in for by the shortest valid value: a size reported from them is never more than the real one.
const WRAPPERS = { exec: 'e', check: 'c', guard: 'g' };
const RULES = Object.fromEntries(Object.entries(RULE_FILES).map(([name, path]) => [name, { path, digest: bytesDigest('-'), text: '-' }]));
const previewsOf = ({ instance, batch, entries, records, ...given }) => {
  const shared = { ...given, batch, rules: RULES, wrappers: WRAPPERS, product: { head: '0'.repeat(40) }, searchScript: searchScriptOf(join(instance, 'kit')), allPaths: [...new Set(batch.tickets.flatMap(ticket => ticket.paths))].sort() }, againOf = runsAgain({ instance, productRoot: given.productRoot, records });
  return entries.filter(Boolean).map(({ ticket, pkg }) => {
    const again = againOf(ticket), input = inputOf(ticket, { ...shared, gitCommands: gitCommandsOf(ticket), resumedPaths: again.resumedPaths, heldFindings: again.heldFindings, ranBefore: again.ranBefore, pkg });
    return { ticket, again, limit: input.policy.maxBriefChars, preview: compile(input, { standingBatch: true }) };
  });
};
export const dependsOnOf = (tickets, ticket) => (ticket.dependsOn ?? []).map(id => tickets.find(other => other.id.toLowerCase() === id.toLowerCase())?.id).filter(Boolean);
// Compiled for no ticket: the item the engine judges the run's fields with when no brief compiles.
const NO_ITEM = { ticket: '-', agentType: WRAPPERS.exec, brief: '-', isCodeShipping: false };
// The compiler reads these from the batch and the team, so a refusal of one is the same for every ticket.
const SHARED_FIELD = /^(policy|baseline)\b/;

export const DRAFT_CHECKS = {
  form: ({ batch, archived }) => checkForm(batch, archived),
  lessons: ({ instance, batch }) => {
    const unindexed = unindexedLessons(instance, batch.tickets);
    need(!unindexed.length, `These lessons are not in the index ${LESSONS_FILE}: ${unindexed.join('; ')}. A ticket names only lessons the index holds: drop the id, or have the Coach add the lesson first. Nothing was started`);
  },
  commands: ({ instance, batch, limits }) => confirmedOnly(instance, batch, limits),
  // In before, the part of setupConfirmation that needs no ledger.
  setup: ({ batch }) => setupConfirmable(batch),
  output: ({ batch, limits }) => withinOutput(batch, limits),
  waiting: ({ instance, batch, archived, owed }) => {
    if (!owed.length) return;
    const waiting = blockedTickets({ instance, tickets: batch.tickets, archived, open: owed }), why = id => owed.find(entry => entry.id === id).reason;
    need(!waiting.length, `These tickets wait for reviews an abort could not finalize: ${waiting.slice(0, 10).map(entry => `${plain(entry.ticket)} (batch ${plain(entry.escalation)}: ${why(entry.escalation)})`).join(', ')}. Remove that cause, then run before again: it finalizes those reviews first, from the archived records. A batch without these tickets, or tickets that resume their saved work, opens`, 'REVIEW_NOT_FINALIZED');
  },
  escalated: ({ instance, batch, archived, records }) => {
    const blocked = blockedTickets({ instance, tickets: batch.tickets, archived, records });
    need(!blocked.length, `These tickets are blocked by an escalation the owner has not acknowledged: ${blocked.slice(0, 10).map(entry => `${plain(entry.ticket)} (${plain(entry.escalation)})`).join(', ')}. A ticket is blocked when it is the escalated ticket, its paths overlap that ticket's paths, it depends on a blocked ticket, it resumes the saved work of one, or it continues the work of a ticket whose runs or tokens are spent. Report the escalation to the owner and replan: a batch without these tickets opens. The owner lifts an escalation at an interactive terminal with: team-mode.mjs acknowledge <escalation id> --instance <instance-root>`, 'TICKET_ESCALATED');
  },
  // ADR 0011, decision 10: the trigger list is frozen into the batch; a change since the last batch is logged once it opens.
  reviewList: ({ instance }) => {
    const review = listed(() => loadReview({ instance }));
    // A declared-sensitive ticket is flagged for Security by name (ADR 0011, decision 6).
    need(review.reviewers.includes('security'), 'The kit\'s review list names no security reviewer; a declared-sensitive ticket would go unreviewed. Nothing was started');
    return review;
  },
  // In before, the first check of originProblem.
  origin: ({ batch }) => { const problem = originFormProblem(batch.tickets); need(!problem, problem?.reason, problem?.code); },
  // In before, the last check of originProblem, which counts the archived tickets too.
  scanTickets: ({ batch }) => { const problem = scanTicketsProblem(batch.tickets); need(!problem, problem?.reason, problem?.code); },
  // Reads the settled batches: one settled between plan-check and before can change its answer.
  reviewCalls: ({ batch, review, limits, history, routed }) => withinReview(batch, review, limits.authorizationPerReviewerCall, history, routed),
  packages: given => {
    const { team, entries, problems } = packagedOf(given);
    needNone(problems);
    return { team, tickets: entries.map(entry => entry.ticket), packages: entries.map(entry => entry.pkg) };
  },
  externalSetting: ({ instance }) => {
    const external = readSetting(instance);
    need(!external.refusal, `${external.refusal}. Nothing was started`, 'EXTERNAL_SETTING_REFUSED');
    return external;
  },
  productRoot: ({ productRoot }) => need(quotable(productRoot), UNQUOTABLE),
  pushGate: ({ batch, limits }) => {
    const scanned = batch.tickets.flatMap(ticket => ticket.paths.filter(path => (limits.pushGatePaths ?? []).some(guarded => guards(guarded, path))).map(path => `${ticket.id} ${plain(path)}`));
    need(!scanned.length, `These tickets could write a file the push-gate check reads (${scanned.slice(0, 5).join(', ')}; pushGatePaths: ${limits.pushGatePaths?.map(plain).join(', ')}): the check runs from the commits it judges, so a ticket could change what judges it. Nothing was started. Leave those paths out of the tickets; the scanner's files change through an owner-reviewed commit outside the batch`);
  },
  runId: ({ instance, runId }) => {
    need(typeof runId === 'string' && RUN_ID.test(runId) && !exists(join(instance, ARCHIVE, runId)), `The run id ${plain(runId)} is not a plain identifier of at most 64 characters${given(runId, 64)}, or a batch of that id was already closed; give another "runId"`);
    // A review keeps its briefs by its id alone, so a batch of that id would write over them. A ledger that cannot be parsed
    // is searched as text: damage in the scan's, which holds no batch otherwise, must not stop them all.
    // One that cannot be read at all names none here: the periodic count refuses for its own ledger and the outside one.
    const textOf = file => { try { return readFileSync(join(instance, file), 'utf8'); } catch { return ''; } };
    const id = runId.toLowerCase(), named = ({ file, lines }) => lines ? lines.some(line => String(line.id).toLowerCase() === id) : textOf(file).toLowerCase().includes(`"${id}"`), review = linesByKind(instance).find(named);
    need(!review && !exists(join(instance, 'reviews', 'briefs', runId)), `The run id ${runId} is the id of a review${review ? ` recorded in ${review.file}` : ` whose briefs are in reviews/briefs/${runId}`}: the briefs of this batch would replace the ones that review keeps. Nothing was started; give another "runId"`);
  },
  // In before, the first check of checkOnlySource.
  checkOnlyResume: ({ batch }) => needNone(batch.tickets.flatMap(ticket => gather(() => { const problem = checkOnlyResumeProblem(ticket); need(!problem, problem); }))),
  // An owner's exec worker could rewrite a shared file after its follower's work passed, and a follower's patch holds its owner's edit of it.
  checkOnlyPairs: ({ batch }) => {
    for (const ticket of batch.tickets) for (const path of ticket.sharedPaths ?? []) {
      const owner = batch.tickets.find(other => other !== ticket && other.paths.some(entry => overlap(entry, path)));
      need(Boolean(ticket.checkOnly) === Boolean(owner.checkOnly), `Tickets ${owner.id} and ${ticket.id} share ${path}: they run check-only together or not at all. Give checkOnly to both, or leave it out of both`);
    }
  },
  // In before, the compile inside freezeRun, which stops at the first ticket; only the compiler's sentence on a brief's length names the ticket.
  compiles: ({ batch, previews }) => {
    const found = previews.flatMap(({ ticket, preview }) => gather(() => compiled(preview.errors)).map(({ message, code }) => SHARED_FIELD.test(preview.errors[0].field) || preview.errors[0].code === BRIEF_LIMIT_EXCEEDED || batch.tickets.length === 1 ? { message, code } : { message: `${message} (ticket ${ticket.id})`, code }));
    needNone(found.filter(({ message }, i) => found.findIndex(other => other.message === message) === i).map(({ message, code }) => new Refusal(message, code)));
  },
  // In before, the checks of freezeRun after the compile. A run id that is not plain is refused by its own check.
  run: async ({ instance, batch, limits, runId, previews }) => {
    const held = previews.filter(({ preview }) => !preview.errors), ids = held.map(({ ticket }) => ticket.id);
    // A dependency on a ticket that did not compile is left out, as its item is: the size is never more than the real one.
    const plan = planOf(held.map(({ preview }) => preview.enginePlanItem), held.map(({ ticket }) => dependsOnOf(batch.tickets, ticket).filter(id => ids.includes(id))), held.map(({ ticket }) => Boolean(ticket.checkOnly)));
    compiled((await draftRun({ run: runOf({ batch, limits, first: batch.nextLifecycleNumber ?? 1, runId: typeof runId === 'string' && RUN_ID.test(runId) ? runId : 'r' }),
      count: batch.tickets.length, plan: plan.length ? plan : [NO_ITEM], workerRules: RULES, wrappers: WRAPPERS, teamRoot: instance })).errors);
  },
};

// A file the system cannot read ends before with this sentence alone, from its own catch. Here it is one refusal beside the others.
const readable = check => () => { try { check(); } catch (error) { need(typeof error?.syscall !== 'string', `The batch could not be prepared: ${error.code}`); throw error; } };
const once = refusals => refusals.filter(({ message, code }, i) => refusals.findIndex(other => other.message === message && other.code === code) === i);

function teamOf(instance) {
  const profile = readJSON(join(instance, MODE_FILE)), productRoot = profile?.spec?.project?.productRoot;
  if (typeof productRoot !== 'string' || typeof profile.spec.project.slug !== 'string' || !(profile.confirmedProposal ?? profile.specDigest) || !Array.isArray(profile.staffing?.exec?.tools) || !['exec', 'check', 'guard'].every(duty => profile.staffing?.[duty])) return { problem: `${MODE_FILE} is not the profile of a Router/Worker team` };
  try { return { profile, productRoot, limits: teamLimits(instance, profile) }; } catch (error) { if (!(error instanceof Refusal)) throw error; return { problem: error.message }; }
}

// For plan-check: `{ refusals }` of a draft, `briefs` with the length of each ticket's briefs, `review` with the estimate of each reviewer it flags, and `notChecked` when the team's profile leaves checks out. The checks after the form read a draft whose form holds.
export async function draftRefusals(instance, batch, { testOnlyPlatform } = {}) {
  batch = withoutMethods(batch);
  let records, archived;
  const form = gather(() => { records = recordsOf(instance, archivesOf(instance)); archived = ticketsOf(records); DRAFT_CHECKS.form({ batch, archived }); });
  if (form.length) return { refusals: form };
  const { problem, ...team } = teamOf(instance);
  if (problem) return { refusals: [], notChecked: `Only the form and the plan checks ran: ${problem}. before also refuses what the team's limits, packages and other profiles do not allow` };
  // A review list or a setting that cannot be read is reported by its own check below.
  let review, routed;
  gather(() => { review = DRAFT_CHECKS.reviewList({ instance }); }, () => { routed = routedSetting(frozenSetting(DRAFT_CHECKS.externalSetting({ instance }).setting, testOnlyPlatform)); });
  const ids = records.map(({ id }) => id), history = reviewHistory(instance, ids);
  // `routed` stays out of the checks: before refuses first without it, in a sentence that names no external reviewer.
  const given = { instance, batch, archived, records, owed: owedByAborts(instance, ids), ...team, ...(review ? { review, history } : {}), ...(batch.runId == null ? {} : { runId: batch.runId }) }, NEEDS = { runId: 'runId', reviewCalls: 'review' }, { form: done, compiles, run, ...rest } = DRAFT_CHECKS;
  const refusals = once(gather(...Object.entries(rest).filter(([name]) => !NEEDS[name] || Object.hasOwn(given, NEEDS[name])).map(([, check]) => readable(() => check(given)))));
  // The tickets whose package holds are compiled whatever the others lack; the packages check has reported those.
  let entries = [];
  gather(() => { entries = packagedOf(given).entries; });
  const frozen = { ...given, previews: previewsOf({ ...given, entries, records }) };
  refusals.push(...gather(() => compiles(frozen)));
  try { await run(frozen); } catch (error) { if (!(error instanceof Refusal)) throw error; refusals.push(...each(error)); }
  const briefs = briefLengths(frozen.previews);
  if (!review) return { refusals, briefs };
  const report = estimateReport(reviewOf(batch, review, team.limits.authorizationPerReviewerCall, history, routed?.roles));
  return { refusals, briefs, review: { ...report, warnings: [...report.warnings, ...payloadWarnings({ instance, productRoot: team.productRoot, batch, review, setting: routed })] } };
}
