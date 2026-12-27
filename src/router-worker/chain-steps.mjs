import { join } from 'node:path';
import { ARCHIVE, RETURN_FILE } from './batch-files.mjs';
import { FINAL, afterOf } from './batch-deliver.mjs';
import { KitError } from './kit-error.mjs';
import { digest as digestOf } from '../loop/contracts.mjs';
import { declinedIn } from './owner-step.mjs';
import { decidedIn } from './output-sizes.mjs';
import { HELD_FOR_OWNER } from './held-reasons.mjs';
import { short } from './chain-summary.mjs';
import { wordsConflict } from '../loop/monitoring-attestation.mjs';

// The steps of a batch after the engine, in the order of the runbook ("The order of a batch"), judged on a state of chain-state.mjs.
// { name, command: 'close' | 'finish', runbook: the row of that order, applies(s), argv(s, o): the script and its arguments,
//   refuse(s, o): why the step may not run although it is not done, or null; conflict(s, o): why what `o` gives cannot stand beside what is on
//   record, done or not, or null; reviewer: whose step it is,
//   done(s, o), soft(s, exit): an exit other than 0 the records explain, stop(s, o): { why, digest, show } | null, show: paths into s,
//   answered(s): { why, digest, said } | null: the stop `limit` as far as the owner declined what the record proposes, with a sentence for each such value,
//   ended(s, o): whether a record that follows from the PM's answer, or what `o` gives now, ends that stop without --past. A settlement of an open batch answers none,
//   only(s): whether the table holds the step for this batch, unexplained(s): why it failed when its command said nothing on standard error,
//   asked(o): whether the PM asked for the step, idle(s): what the summary says of a step that does not apply }
// `o`: what the PM gives: root, past (each `<step>:<digest8>` whose stop the PM passed), passAmber, result, attestation, observer, coverage, q3, q4, notes, agents (id by reviewer), notVerified, session, meter,
//   pushed (<remote>/<branch>), pipeline ('passed' | 'failed'), merged (true or a ref), note,
//   tip(): the commit `pushed` names now, or null when Git cannot say. Asked only after a failed pipeline.
// `digest` in a stop: of the record the stop was read from, with `why` where an answer uncovers another stop of that record. A part of the state that is unknown is never done and still applies.

// The one stop no record holds: measure-spawn.mjs names an agent that has not finished on standard error only.
export const FROM_OUTPUT = 'output';

const always = () => true, never = () => false, none = () => null;
const read = part => part.state === 'read';
const batch = (command, o, ...rest) => ['rw-batch.mjs', command, '--instance', o.root, ...rest];
const given = (flag, value) => value === undefined ? [] : [flag, value];
const proposing = limits => (limits ?? []).filter(entry => Object.keys(entry.proposal ?? {}).length);
const step = fields => Object.freeze({ applies: always, refuse: none, conflict: none, soft: never, stop: none, answered: none, ended: never, only: always, unexplained: none, asked: always, idle: () => 'does not apply', show: [], ...fields });
// review-brief, review, resolve and commit take no --run. For an archived batch they would act on another one, and `resolve` would end its review.
const elsewhere = s => s.inRoot === false ? `This step names no run: it would act on the batch the team's root holds (${s.rootRun ?? 'none'}), and a record of ${s.runId}, which is archived, is missing or cannot be read. Nothing was run` : null;
// settle takes the run of an archived batch, and only abort archives one whose commits are all held.
const unarchived = s => s.open && read(s.after) && s.after.record.holdAll ? `Every commit of ${s.runId} is held, and it is not archived. Run abort, then finish again` : null;
const archived = s => !s.inRoot && (read(s.commit) || read(s.settlement));
// Every commit is held after the reviews: the batch is archived by abort, which runs left.
const noneLeft = s => s.resolution !== undefined && read(s.resolution) && s.resolution.record.removed.length > 0 && !s.resolution.record.commits.length;
const resolved = s => read(s.resolution) || archived(s);
const rootStep = ({ argv, ...fields }) => step({ ...fields, refuse: elsewhere, argv: (s, o) => { if (elsewhere(s)) throw new KitError(elsewhere(s)); return argv(s, o); } });

const sayingOf = (s, limit, value) => s.answers ? declinedIn(s.answers, { limit, value }) : null;
// The entries of `limits` with a proposed value the owner has not declined.
const undecided = (s, limits) => limits.filter(entry => decidedIn(entry.proposal).some(([limit, value]) => !sayingOf(s, limit, value)));
const answeredIn = part => s => {
  if (!read(s[part])) return null;
  const { digest, limits } = s[part].record, values = proposing(limits).flatMap(entry => decidedIn(entry.proposal));
  const said = values.map(([limit, value]) => [`no stop for ${limit} ${value}`, sayingOf(s, limit, value)]).filter(([, saying]) => saying).map(words => words.join(': '));
  return said.length ? { why: 'limit', digest, said } : null;
};

// The owner to-dos `after` records are those of a boundary not restored, which is a finding, and of a proposed limit.
function afterStop(s) {
  const { after } = s;
  if (!read(after)) return null;
  const { digest, holdAll, findings } = after.record, limits = proposing(after.record.limits), open = undecided(s, limits), stuck = (after.record.setAside ?? []).filter(entry => entry.state === 'in-tree');
  const why = holdAll ? 'all-held' : findings.length ? 'finding' : open.length ? 'limit' : stuck.length ? 'stuck' : null;
  // `stuck` beside a proposal stands only once the owner declined it: the line printed for `limit`, which names the record alone, must not pass it.
  return why && { why, digest: why === 'stuck' && limits.length ? digestOf({ digest, why }) : digest, show: { findings, limits: ['limit', 'stuck'].includes(why) ? open : limits, stuck } };
}

const judged = ({ brief, verdict }) => verdict !== null && (verdict.outcome !== 'refused' || !brief || verdict.briefAttempt === brief.attempt);
// A refused report needs another brief; one not judged yet is not made again.
const briefed = review => read(review) && (judged(review) ? review.verdict.outcome !== 'refused' : review.route === 'internal');
const briefStop = review => read(review) && review.failedRuns.length ? { why: 'verification-failed', digest: review.brief.digest, show: { failedRuns: review.failedRuns } } : null;
// What stops a judged review before its AMBER tickets do, or null.
function stopBeforeAmber({ verdict, dialogue }) {
  if (dialogue.state === 'objected') return 'objected';
  if (verdict.outcome !== 'accepted') return verdict.outcome;
  return verdict.provisional && verdict.tickets.some(item => item.verdict === 'rejected') ? 'high-finding' : null;
}
// `resolve` finalizes what the PM let pass; a second answer leaves an AMBER beside it undecided.
const ambersOf = review => review.verdict.finalizes === 'resolve' ? [] : review.verdict.tickets.filter(item => item.item === 'AMBER');
const passes = (item, o) => Boolean(o.passAmber && item.finding?.trim()) && !item.notChecked?.length;
function reviewStop(review, o = {}) {
  if (!read(review) || !judged(review)) return null;
  const { verdict, dialogue, failedRuns } = review, { tickets, refusals } = verdict, first = stopBeforeAmber(review), held = first ? [] : ambersOf(review).filter(item => !passes(item, o));
  if (!first && !held.length) return briefStop(review);
  const unchecked = o.passAmber && held.length ? { unchecked: held.map(({ id, notChecked }) => ({ id, notChecked })) } : {};
  return { why: first ?? 'amber', digest: first === 'objected' ? dialogue.digest : verdict.digest, show: { ...unchecked, tickets, refusals, failedRuns } };
}
// Whether nothing but an AMBER is left to decide: a HIGH holds back the AMBER beside it until --past passes that stop.
const downToAmber = (reviewer, review, o) => { const first = stopBeforeAmber(review); return !first || (first === 'high-finding' && o.past.includes(`review-${reviewer}:${short(review.verdict.digest)}`)); };
// The AMBER tickets --pass-amber lets pass now: none once the reviews are resolved, since the PM may have passed those by hand.
export const passedAmbers = (s, o) => !o.passAmber || !reviewing(s) || resolved(s) ? [] : Object.entries(s.reviews).filter(([reviewer, review]) => read(review) && judged(review) && downToAmber(reviewer, review, o))
  .flatMap(([reviewer, review]) => ambersOf(review).filter(item => passes(item, o)).map(({ id, finding }) => ({ reviewer, ticket: id, finding })));

function settleStop(s) {
  const { settlement } = s;
  if (!read(settlement)) return null;
  const { digest, status, findings } = settlement.record, limits = proposing(settlement.record.limits), open = undecided(s, limits);
  const why = status === 'review' ? 'review' : open.length ? 'limit' : null;
  return why && { why, digest, show: { findings, limits: why === 'limit' ? open : limits } };
}

const reviewing = s => !s.aborted;
const delivering = s => s.committed !== 0;
// A ticket that is waited on and has no commit of its own is in no list of the resolution: the verdict that held it, by its id.
const ownersOf = ({ waitsOn = [] }, { removed }, reviews) => Object.fromEntries(waitsOn.filter(id => !removed.some(entry => entry.ticket === id)).flatMap(id => {
  const found = Object.values(reviews).flatMap(review => review.verdict?.tickets ?? []).find(item => item.id === id && [HELD_FOR_OWNER, 'rejected'].includes(item.verdict));
  return found ? [[id, found.verdict]] : [];
}));
const lastIn = (s, states) => read(s.delivery) && states.includes(s.delivery.record.state);
const deliver = (s, o, state, ...rest) => batch('deliver', o, '--run', s.runId, '--state', state, ...rest, '--after', afterOf(read(s.delivery) ? s.delivery.record : null));
const pushesAgain = (s, o) => o.pushed !== undefined && lastIn(s, ['pipeline-failed']);
const nothingMade = () => 'does not apply: nothing was committed';

const STEPS = Object.freeze([
  step({ name: 'after', command: 'close', runbook: 3, argv: (s, o) => ['rw-batch.mjs', 'after', o.result, '--instance', o.root, '--receipt'],
    done: s => read(s.after), soft: (s, exit) => exit === 2 && read(s.after), stop: afterStop, answered: answeredIn('after'), ended: s => s.reconciled || resolved(s), show: ['after.record.tickets', 'after.record.commits', 'after.record.account.blockers', 'after.record.next'] }),
  step({ name: 'attest', command: 'close', runbook: 4, done: s => s.reconciled,
    conflict: (s, { observer, coverage, q3: q3Events, q4: q4Events, notes }) => s.attestations.length ? wordsConflict(s.attestations, { observer, coverage, q3Events, q4Events, notes }, s.runId) : null,
    argv: (s, o) => ['rw-batch.mjs', 'attest', o.attestation, '--instance', o.root, '--observer', o.observer, '--coverage', o.coverage, ...(o.q3 ?? []).flatMap(event => ['--q3', event]), ...(o.q4 ?? []).flatMap(event => ['--q4', event]),
      ...given('--notes', o.notes), ...(s.open ? [] : ['--run', s.runId])] }),
  step({ name: 'reconcile', command: 'close', runbook: 4, done: s => s.reconciled,
    argv: (s, o) => ['reconcile-run.mjs', s.open ? join(o.root, RETURN_FILE) : join(o.root, ARCHIVE, s.runId, 'return.json'), o.root, '--monitoring', o.attestation] }),
  // A brief kept unclaimed after a failed command is sent as it stands only with --dispatch.
  reviewer => rootStep({ name: `brief-${reviewer}`, reviewer, command: 'close', runbook: 5, applies: reviewing,
    argv: (s, o) => batch('review-brief', o, '--reviewer', reviewer, ...(o.past?.some(past => past.startsWith(`brief-${reviewer}:`)) && s.reviews[reviewer].route === 'unclaimed' ? ['--dispatch'] : [])),
    done: s => briefed(s.reviews[reviewer]), stop: s => read(s.reviews[reviewer]) && judged(s.reviews[reviewer]) ? null : briefStop(s.reviews[reviewer]), ended: resolved, show: [`reviews.${reviewer}.brief.attempt`, `reviews.${reviewer}.route`] }),
  reviewer => rootStep({ name: `review-${reviewer}`, reviewer, command: 'finish', runbook: 5, applies: reviewing, argv: (s, o) => batch('review', o, '--reviewer', reviewer, '--agent', o.agents[reviewer]),
    done: s => read(s.reviews[reviewer]) && judged(s.reviews[reviewer]), stop: (s, o) => reviewStop(s.reviews[reviewer], o), ended: resolved, show: [`reviews.${reviewer}.verdict.attempt`, `reviews.${reviewer}.verdict.tickets`] }),
  rootStep({ name: 'resolve', command: 'finish', runbook: 5, applies: s => reviewing(s) && s.flagged !== false, argv: (s, o) => batch('resolve', o, '--read', s.verdictsRead ?? 'unreadable'), done: s => read(s.resolution),
    stop: ({ resolution, escalations, reviews }) => read(resolution) && resolution.record.removed.length
      ? { why: resolution.record.commits.length ? 'held' : 'none-left', digest: resolution.record.digest, show: { held: resolution.record.removed.map(entry => ({ ...entry, owners: ownersOf(entry, resolution.record, reviews), escalations: escalations.filter(({ ticket }) => ticket === entry.ticket).map(({ id }) => id) })), commits: resolution.record.commits } } : null, ended: archived,
    show: ['resolution.record.removed', 'resolution.record.commits', 'resolution.record.failedAtBrief'] }),
  // `inRoot` once aborted: an abort that died while it cleared the team's root.
  rootStep({ name: 'abort', command: 'finish', runbook: 6, only: s => s.aborted ? s.inRoot || noneLeft(s) : noneLeft(s) && !read(s.commit), argv: (s, o) => batch('abort', o), done: s => s.aborted && !s.inRoot }),
  // Only for an abort that ended before left saved everything. `unsaved` is null when the product cannot be read, and left then says why.
  step({ name: 'left', command: 'finish', runbook: 8, only: s => s.unsaved === null || s.unsaved?.length > 0, argv: (s, o) => batch('left', o, '--run', s.runId), done: s => s.unsaved?.length === 0,
    unexplained: s => s.unsaved?.length ? `${s.unsaved.join(', ')}: work of ${s.unsaved.length} ticket(s) is still in the product work tree. The output of left says why for each, and what to do` : null }),
  rootStep({ name: 'commit', command: 'finish', runbook: 6, applies: s => reviewing(s) && !(read(s.after) && s.after.record.holdAll), argv: (s, o) => batch('commit', o, ...given('--not-verified', o.notVerified)),
    done: s => read(s.commit) && !s.inRoot, show: ['commit.record.commits', 'commit.record.branch', 'commit.record.verification.committedTree', 'commit.record.left'] }),
  step({ name: 'measure', command: 'finish', runbook: 7, refuse: unarchived, argv: (s, o) => ['measure-spawn.mjs', o.session, '--json'], done: s => read(s.settlement), stop: FROM_OUTPUT }),
  step({ name: 'settle', command: 'finish', runbook: 7, argv: (s, o) => ['rw-batch.mjs', 'settle', o.meter, '--instance', o.root, '--run', s.runId, '--receipt'], done: s => read(s.settlement), stop: settleStop, answered: answeredIn('settlement'),
    show: ['settlement.record.status', 'settlement.record.tickets', 'settlement.record.upkeep'] }),
  step({ name: 'pushed', command: 'finish', runbook: 10, applies: delivering, asked: o => o.pushed !== undefined, idle: nothingMade, argv: (s, o) => deliver(s, o, 'pushed', '--ref', o.pushed),
    refuse: (s, o = {}) => pushesAgain(s, o) && o.tip() === null ? `${o.pushed} cannot be resolved to a commit, so nothing shows a new push after the pipeline that failed. Push, then git fetch, then finish again. Nothing was recorded` : null,
    // After a pipeline that failed, the commit that failed is no new push, whatever branch names it.
    done: (s, o = {}) => lastIn(s, ['pushed', 'pipeline-passed', ...FINAL]) || (pushesAgain(s, o) && o.tip() !== null && o.tip() === s.delivery.pushedTip), show: ['delivery.record.state', 'delivery.record.ref'] }),
  // Before a push there is no pipeline to record; after one that failed, only the other result, or the same after a new push.
  step({ name: 'pipeline', command: 'finish', runbook: 10, applies: s => delivering(s) && s.delivery.state !== 'absent', asked: o => o.pipeline !== undefined,
    idle: s => delivering(s) ? 'not recorded: no push is on record' : nothingMade(), argv: (s, o) => deliver(s, o, `pipeline-${o.pipeline}`),
    conflict: (s, o) => o.pipeline === 'failed' && lastIn(s, ['pipeline-passed']) ? `pipeline-passed is on record for ${s.runId}, and --pipeline says failed. If the pipeline failed since, record that by hand with deliver` : null,
    done: (s, o = {}) => lastIn(s, ['pipeline-passed', `pipeline-${o.pipeline ?? 'failed'}`, ...FINAL]), show: ['delivery.record.state'],
    stop: s => lastIn(s, ['pipeline-failed']) ? { why: 'pipeline-failed', digest: s.delivery.record.digest, show: {} } : null,
    ended: (s, o = {}) => read(s.delivery) && (!lastIn(s, ['pipeline-failed']) || o.pipeline === 'passed') }),
  step({ name: 'merged', command: 'finish', runbook: 10, applies: delivering, asked: o => o.merged !== undefined, idle: nothingMade, argv: (s, o) => deliver(s, o, 'merged', ...given('--ref', typeof o.merged === 'string' ? o.merged : undefined), ...given('--note', o.note)),
    // Another command can record the failure once this chain is past the pipeline.
    refuse: s => lastIn(s, ['pipeline-failed']) ? `The last delivery record of ${s.runId} is a failed pipeline, so no merge was recorded` : null,
    done: s => lastIn(s, FINAL), show: ['delivery.record.state', 'delivery.record.evidence.verified'] }),
]);

// The table for one batch: a step per reviewer stands once for each reviewer the state names, and one with `only` where that holds.
export const stepsOf = s => STEPS.flatMap(entry => typeof entry === 'function' ? s.reviewers.map(entry) : entry.only(s) ? [entry] : []);
