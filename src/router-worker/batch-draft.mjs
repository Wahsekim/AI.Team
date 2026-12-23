import { join } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { limitsOf } from './switch.mjs';
import { quotable, searchScriptOf, UNQUOTABLE } from './write-boundary.mjs';
import { loadReview, isReviewListError } from './review-triggers.mjs';
import { loadPackages, isPackagesError, packagedTicket, packageOf } from './packages.mjs';
import { readSetting } from './external-setting.mjs';
import { unindexedLessons, LESSONS_FILE } from './lessons.mjs';
import { originFormProblem } from './scan-decisions.mjs';
import { compile } from './compile.mjs';
import { RULE_FILES } from './worker-rules.mjs';
import { Refusal, need, gather, needNone, each } from './refusals.mjs';
import { ARCHIVE, MODE_FILE, RUN_ID, exists, readJSON, plain } from './batch-files.mjs';
import { overlap, guards } from './path-grants.mjs';
import { methodChoices, gitCommandsOf, inputOf, verifiedMethods } from './batch-input.mjs';
import { setupConfirmable, confirmedOnly, withinOutput, checkForm } from './batch-admission.mjs';
import { archivesOf, recordsOf, ticketsOf } from './batch-archive.mjs';

// What before refuses from the draft, the team's profiles and the kit alone. before runs each check at its place in its order;
// plan-check runs them all, so a refusal that needs nothing else belongs here and not in batch.mjs.

const listed = load => { try { return load(); } catch (error) { if (isReviewListError(error) || isPackagesError(error)) need(false, `${error.message}. Nothing was started`); throw error; } };

// The first refusal of a freeze; a board past the bound of the arguments keeps its own code: the PM answers it by moving tickets, not by changing one.
export const compiled = errors => { const [refused] = errors ?? []; need(!refused, `The batch cannot be frozen: ${refused?.field}: ${refused?.reason}`, refused?.code === 'ARGS_TOO_LARGE' ? 'ARGS_TOO_LARGE' : undefined); };

export const DRAFT_CHECKS = {
  form: ({ batch, archived, choices }) => checkForm(batch, archived, choices),
  lessons: ({ instance, batch }) => {
    const unindexed = unindexedLessons(instance, batch.tickets);
    need(!unindexed.length, `These lessons are not in the index ${LESSONS_FILE}: ${unindexed.join('; ')}. A ticket names only lessons the index holds: drop the id, or have the Coach add the lesson first. Nothing was started`);
  },
  commands: ({ instance, batch, limits }) => confirmedOnly(instance, batch, limits),
  // In before, the part of setupConfirmation that needs no ledger.
  setup: ({ batch }) => setupConfirmable(batch),
  output: ({ batch, limits }) => withinOutput(batch, limits),
  // ADR 0011, decision 10: the trigger list is frozen into the batch; a change since the last batch is logged once it opens.
  reviewList: ({ instance }) => {
    const review = listed(() => loadReview({ instance }));
    // A declared-sensitive ticket is flagged for Security by name (ADR 0011, decision 6).
    need(review.reviewers.includes('security'), 'The kit\'s review list names no security reviewer; a declared-sensitive ticket would go unreviewed. Nothing was started');
    return review;
  },
  // In before, the first check of originProblem.
  origin: ({ batch }) => { const problem = originFormProblem(batch.tickets); need(!problem, problem?.reason, problem?.code); },
  packages: ({ instance, productRoot, batch }) => {
    const team = listed(() => loadPackages({ instance, productRoot })), problems = [];
    const tickets = batch.tickets.map(ticket => { try { return packagedTicket(batch, team, ticket); } catch (error) { if (!(error instanceof Refusal)) throw error; problems.push(...each(error)); return ticket; } });
    needNone(problems);
    return { team, tickets, packages: tickets.map(ticket => packageOf(team, ticket)) };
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
  runId: ({ instance, runId }) => need(typeof runId === 'string' && RUN_ID.test(runId) && !exists(join(instance, ARCHIVE, runId)), `The run id ${plain(runId)} is not a plain identifier, or a batch of that id was already closed; give another "runId"`),
  // An owner's exec worker could rewrite a shared file after its follower's work passed, and a follower's patch holds its owner's edit of it.
  checkOnlyPairs: ({ batch }) => {
    for (const ticket of batch.tickets) for (const path of ticket.sharedPaths ?? []) {
      const owner = batch.tickets.find(other => other !== ticket && other.paths.some(entry => overlap(entry, path)));
      need(Boolean(ticket.checkOnly) === Boolean(owner.checkOnly), `Tickets ${owner.id} and ${ticket.id} share ${path}: they run check-only together or not at all. Give checkOnly to both, or leave it out of both`);
    }
  },
  // In before, the compile inside freezeRun. What only before knows (the HEAD, the wrappers, the rules' text) is stood in for by a valid value.
  compiles: ({ instance, batch, profile, productRoot, limits, packages, bundle, choices }) => {
    const rules = Object.fromEntries(Object.entries(RULE_FILES).map(([name, path]) => [name, { path, digest: bytesDigest('-'), text: '-' }]));
    const given = { batch, profile, productRoot, limits, bundle, choices, rules, wrappers: { exec: 'exec', check: 'check', guard: 'guard' }, product: { head: '0'.repeat(40) },
      searchScript: searchScriptOf(join(instance, 'kit')), allPaths: [...new Set(batch.tickets.flatMap(ticket => ticket.paths))].sort() };
    needNone(batch.tickets.flatMap((ticket, i) => gather(() => compiled(compile(inputOf(ticket, { ...given, gitCommands: gitCommandsOf(ticket), pkg: packages[i] }), { methodBundle: bundle, standingBatch: true }).errors))));
  },
};

function teamOf(instance) {
  const profile = readJSON(join(instance, MODE_FILE)), productRoot = profile?.spec?.project?.productRoot;
  if (typeof productRoot !== 'string' || !['exec', 'check', 'guard'].every(duty => profile.staffing?.[duty])) return { problem: `${MODE_FILE} is not the profile of a Router/Worker team` };
  try { return { profile, productRoot, limits: limitsOf({ limits: profile.limits }) }; } catch (error) { return { problem: `the limits in ${MODE_FILE} are not valid (${error.message})` }; }
}

// For plan-check: `{ refusals }` of a draft, and `notChecked` when the team's profile leaves checks out. The checks after the form read a draft whose form holds.
export function draftRefusals(instance, batch) {
  let bundle, choices;
  const form = gather(() => { bundle = verifiedMethods(); choices = methodChoices(bundle); DRAFT_CHECKS.form({ batch, archived: ticketsOf(recordsOf(instance, archivesOf(instance))), choices }); });
  if (form.length) return { refusals: form };
  const { problem, ...team } = teamOf(instance);
  if (problem) return { refusals: [], notChecked: `Only the form and the plan checks ran: ${problem}. before also refuses what the team's limits, packages and other profiles do not allow` };
  const given = { instance, batch, bundle, choices, ...team, ...(batch.runId == null ? {} : { runId: batch.runId }) }, { form: done, compiles, ...rest } = DRAFT_CHECKS;
  let packaged;
  const refusals = gather(...Object.entries(rest).filter(([name]) => name !== 'runId' || Object.hasOwn(given, 'runId')).map(([name, check]) => () => { const found = check(given); if (name === 'packages') packaged = found; }),
    () => { if (packaged) compiles({ ...given, batch: { ...batch, tickets: packaged.tickets }, packages: packaged.packages }); });
  return { refusals: refusals.filter((refusal, i) => refusals.findIndex(other => other.message === refusal.message) === i) };
}
