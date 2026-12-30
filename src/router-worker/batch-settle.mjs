import { readFileSync, writeFileSync, lstatSync, linkSync, rmSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve, basename, dirname } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest } from '../loop/contracts.mjs';
import { requireJudged } from './review-judge.mjs';
import { Refusal as RecordRefusal } from './batch-record.mjs';
import { instanceOf } from './roots.mjs';
import { settleEngineRun, Refusal as SettlementRefusal } from './launch-settle.mjs';
import { readBoundary, stateOf } from './write-boundary.mjs';
import { BATCH_FILE, AFTER_FILE, RETURN_FILE, SETTLE_FILE, VERDICTS_FILE, EXTERNAL_FILE, REVIEW_FILE, ARCHIVE, RUN_ID, oneLine, plain, given } from './batch-files.mjs';
import { proposedTokens } from './batch-limits.mjs';
import { recordedCalls, splitIn } from './external-call-state.mjs';
import { firstProblem, secondProblem } from './review-split.mjs';
import { routedSetting } from './external-setting.mjs';
import { UNAVAILABLE, NO_USAGE, USAGE_COUNTS, launchesOf } from './external-call-shapes.mjs';
import { upkeepOf } from './upkeep.mjs';
import { signalsTrigger } from './signals.mjs';
import { signalsAtSettle } from './settle-signals.mjs';
import { DELIVER_COMMAND, remotesOf } from './batch-deliver.mjs';
import { exitNotes } from './command-exit.mjs';
import { withSearches } from './search-count.mjs';
import { registerAtSettle } from './settle-findings.mjs';
import { resumeCaused } from './resume-evidence.mjs';

// ADR 0010, decision 12: usage settled per ticket. The agents the runtime metered are matched to the calls
// of the batch, each call's transcript is checked for its frozen brief, and each ticket's measured usage is
// set against its authorization. It judges cost, not work: a batch over its authorization is reported, and
// its commits are not undone.
const LEDGER = 'pm-decisions.md';
// Decided once, at settle: the next before waits for this batch's delivery when its product had a remote then. A settlement made
// before the kit recorded delivery blocks nothing.
const deliveryOf = instance => ({ remotes: remotesOf(readJSON(join(instance, 'profiles/team-mode.json'))?.spec?.project?.productRoot),
  next: `Once the batch's commits are on the remote, record each step (pushed, the pipeline's result, merged) with: ${DELIVER_COMMAND}. The next before is refused while a batch that committed is neither merged nor abandoned; a product that had no remote at settle needs none` });
class Refusal extends Error {}
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const intact = (value, stage) => { if (!value || typeof value !== 'object') return false; const { digest: recorded, ...body } = value; return recorded === digest(body) && value.stage === stage; };

// The batch to settle: the one that after closed and commit has not archived yet, or an archived one by its id.
// A batch whose archive exists is settled there: what is still in the root is a clearing that did not finish.
const ARCHIVED = { batch: 'batch.json', after: 'after.json', result: 'return.json', settlement: 'settlement.json', reviews: 'reviews.json', external: 'external.json' };
// Why resolve would refuse for a reviewer with no verdict, in its own words; null when each has one or the records cannot say.
const notJudged = (instance, batch, after) => { try { requireJudged(instance, batch, after); return null; } catch (error) { return error instanceof RecordRefusal ? error.message : null; } };
// The step that archives the batch of this id when it is still the open one of the team; '' when it is not, or when its records
// cannot be read: this sentence never replaces the refusal it is added to.
function stillOpen(instance, runId) { try { return openStep(instance, runId); } catch { return ''; } }
function openStep(instance, runId) {
  const batch = readJSON(join(instance, BATCH_FILE));
  if (typeof runId !== 'string' || batch?.runId !== runId) return '';
  const after = readJSON(join(instance, AFTER_FILE)), boundary = readBoundary(instance), command = name => `rw-batch.mjs ${name} --instance <instance-root>`;
  const inReview = Boolean(boundary) && stateOf(boundary) === 'review' && !boundary.periodic, waits = inReview ? notJudged(instance, batch, after) : null;
  const step = !exists(join(instance, AFTER_FILE)) || after?.stage === 'batch-closing' ? `after has not closed it: run ${command('after RESULT.json')}`
    : !(intact(after, 'batch-closed') && after.batchDigest === batch.digest) ? `${AFTER_FILE} was changed, or belongs to another batch: archive it with ${command('abort')}`
    : after.holdAll === true ? `Every commit of it is held: archive it with ${command('abort')}`
      : inReview ? `${waits ? `Its review is not over, and resolve refuses for now: ${waits}` : `Its review is not over: the next step is ${command('resolve')} (it says what it still needs), then ${command('commit')}`}`
        : `It is not committed: the next step is ${command('commit')} (it says what it still needs)`;
  return `: it is still open in this team. ${step}. Settle it by this id once it is archived`;
}
function recordsOf(instance, runId) {
  // The folder's own name, letter for letter: a file system that ignores case does not make two ids one.
  let folders; try { folders = readdirSync(join(instance, ARCHIVE)); } catch { folders = []; }
  const known = id => typeof id === 'string' && RUN_ID.test(id) && folders.includes(id), archived = id => ({ names: ARCHIVED, folder: join(instance, ARCHIVE, id), id });
  if (runId !== undefined) { need(known(runId), `No archived batch of that id${stillOpen(instance, runId)}`); return archived(runId); }
  need(exists(join(instance, AFTER_FILE)), 'No closed batch is waiting in this team; name an archived one with --run <run id>');
  const id = readJSON(join(instance, AFTER_FILE))?.runId;
  return known(id) ? archived(id) : { names: { batch: BATCH_FILE, after: AFTER_FILE, result: RETURN_FILE, settlement: SETTLE_FILE, reviews: VERDICTS_FILE, external: EXTERNAL_FILE }, folder: instance, id: typeof id === 'string' && RUN_ID.test(id) ? id : null };
}
const instanceRootOf = (teamRoot, instanceRoot) => {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  return instance;
};
// Whole or not at all, and never over an earlier record. A commit or an abort that archived the batch while it
// was being settled did not take the record: it follows the batch.
function keep({ instance, folder, target, record, runId }) {
  const place = (draft, to) => { try { linkSync(draft, to); return true; } catch (error) { if (error?.code === 'EEXIST') return false; throw error; } finally { rmSync(draft, { force: true }); } };
  const draft = `${target}.${process.pid}.tmp`;
  writeFileSync(draft, JSON.stringify(record, null, 2) + '\n');
  need(place(draft, target), 'This batch was already settled');
  const home = join(instance, ARCHIVE, runId);
  if (folder === instance && exists(home)) place(target, join(home, 'settlement.json'));
}
// Whether the ledger, or an archive a rotation moved its lines to, holds a verdict of the run.
// Where src/rotate/ archives the ledger; that code is outside the runtime boundary, so the names are repeated here.
const REVIEW_LINE = /^\d{4}-\d{2}-\d{2} REVIEW (\S+) /, LOG_ARCHIVE = 'agents/archive', DECISIONS_ARCHIVE = 'pm-decisions-archive-';
function judgedIn(instance, runId) {
  const names = line => REVIEW_LINE.exec(line)?.[1] === runId, linesOf = name => readFileSync(join(instance, name), 'utf8').split('\n');
  // The ledger first: a rotation that runs meanwhile has its archive written by the time the archives are listed.
  if (linesOf(LEDGER).some(names)) return true;
  const moved = exists(join(instance, LOG_ARCHIVE)) ? readdirSync(join(instance, LOG_ARCHIVE)).filter(name => name.startsWith(DECISIONS_ARCHIVE)) : [];
  return moved.some(name => linesOf(join(LOG_ARCHIVE, name)).some(names));
}
// abort cancels the reviews not yet judged, and a batch without a verdict has no record of verdicts. Where abort weighed a verdict,
// or the ledger names one, that record was lost, and it is still asked for. An abort before 2026-11-26 recorded no `held`.
// A ledger that cannot be read proves no abort before a verdict.
const noVerdictIn = (instance, runId) => { try { return !judgedIn(instance, runId); } catch { return false; } };
function reviewsCancelled({ instance, folder, names, after }) {
  if (folder === instance || exists(join(folder, names.reviews))) return false;
  const note = readJSON(join(folder, 'abandoned.json'));
  if (!intact(note, 'batch-archived-without-commit') || note.runId !== after.runId) return false;
  const unjudged = note.held?.filter(entry => entry.reason === 'not-reviewed').map(entry => entry.ticket);
  return (!unjudged || Object.values(after.reviews).every(review => review.tickets.every(ticket => unjudged.includes(ticket))))
    && noVerdictIn(instance, after.runId);
}
// The meter row of a judged reviewer call: the main-session agent of the reviewer's wrapper whose transcript is the one the verdict was judged from.
export function reviewRowOf({ batch, meter, reviewer, transcript }) {
  const real = file => { try { return realpathSync(file); } catch { return null; } };
  return (Array.isArray(meter?.subagents) ? meter.subagents : []).find(row => !row?.workflowRunId && typeof row.file === 'string' && Number.isSafeInteger(row.harnessEq)
    && row.agentType === batch.reviewWrappers?.[reviewer] && real(row.file) === transcript.file);
}
// ADR 0011, decision 23: each judged reviewer call is set against the authorization frozen with the batch. ADR 0012,
// decision 23: a call the external reviewer answered is no kit call; its usage is in `external`, in the provider's unit.
// An internal call whose brief fell back from the external reviewer names the reason, unless its role was not routed.
function reviewCalls({ batch, after, kept, cancelled, meter, claims = {} }) {
  const flagged = Object.keys(after.reviews ?? {}).length > 0;
  need(!flagged || kept || cancelled(), `The batch was reviewed, and its verdicts (${VERDICTS_FILE}) are missing; it cannot be settled`);
  const verdicts = kept?.entries ?? [];
  need(!kept || (kept.runId === batch.runId && Array.isArray(verdicts) && verdicts.every(entry => intact(entry, 'review-verdict') && entry.runId === batch.runId)), `${VERDICTS_FILE} was changed, or belongs to another batch`);
  // A finalization (ADR 0012, decision 5) is no reviewer call: it names the transcript of the call it finalizes.
  const judged = verdicts.filter(entry => entry.transcript && !entry.finalizes);
  if (!judged.length) return { reviews: [], findings: [] };
  const authorizedTokens = batch.limits?.authorizationPerReviewerCall;
  need(Number.isSafeInteger(authorizedTokens), 'The batch record carries no authorization per reviewer call');
  // A resumed reviewer keeps one transcript across attempts: its row is the whole of that agent's usage, counted once, on the last attempt.
  const lastOf = file => judged.findLastIndex(entry => entry.transcript.file === file);
  const fellBack = ({ reviewer, briefAttempt }) => { const claim = claims[`${reviewer}-${briefAttempt}`]?.at(-1);
    return claim?.route === 'internal' && typeof claim.reason?.code === 'string' && claim.reason.code !== 'role' ? { fallback: { code: claim.reason.code, row: claim.reason.row } } : {}; };
  const findings = [], reviews = judged.map(({ reviewer, attempt, briefAttempt, transcript, provider }, index) => {
    if (provider === 'codex') return { reviewer, attempt, transcript: transcript.file, provider, spentTokens: null, overrun: null };
    if (lastOf(transcript.file) !== index) return { reviewer, attempt, transcript: transcript.file, spentTokens: null, countedWith: judged[lastOf(transcript.file)].attempt, authorizedTokens, overrun: null, ...fellBack({ reviewer, briefAttempt }) };
    const row = reviewRowOf({ batch, meter, reviewer, transcript });
    if (!row) findings.push({ code: 'REVIEW_NOT_METERED', reviewer, attempt, transcript: transcript.file });
    return { reviewer, attempt, transcript: transcript.file, spentTokens: row?.harnessEq ?? null, authorizedTokens, overrun: row ? row.harnessEq > authorizedTokens : null, ...fellBack({ reviewer, briefAttempt }) };
  });
  return { reviews, findings };
}
// ADR 0012, decision 23: each external call of the batch with its own usage in the provider's unit, a count or unavailable;
// a call the kit stopped is listed as stopped, and a retried first call before its retry. Read only for a batch frozen with routing on, and absent when it recorded no
// claim; `problem` when the file cannot be read, or, with `incomplete`, when a verdict the external reviewer gave has no answered first call there, or
// when the saved answers of a split review no longer give its verdicts. `reviews`: the state of each review, as reviews.json keeps it.
export function externalOf(path, runId, routed, verdicts, reviews = {}) {
  const read = routed ? recordedCalls(path, runId) : { state: {}, calls: [] };
  if (read.problem) return { external: { problem: read.problem }, claims: {} };
  const briefOf = (reviewer, attempt) => { const entry = readJSON(join(dirname(path), basename(path) === EXTERNAL_FILE ? REVIEW_FILE(reviewer) : `review-${reviewer}.json`))?.entries?.[attempt - 1]; return intact(entry, 'review-brief') && entry.runId === runId ? entry : null; };
  const list = Array.isArray(verdicts) ? verdicts : [], given = entry => entry?.call && !entry.call.stopped && entry.call.result?.outcome === 'answered', nameOf = entry => `${entry.reviewer} brief attempt ${entry.briefAttempt}`;
  // What the records of one verdict lack: { none: true } with no answered first call, { cause } for a split review whose saved answers no longer give it.
  const lackOf = first => {
    const { reviewer, briefAttempt } = first, split = splitIn(read.state, { reviewer, attempt: briefAttempt });
    if (!split) return read.calls.some(entry => entry.kind === 'first' && entry.part === undefined && entry.reviewer === reviewer && entry.attempt === briefAttempt && given(entry)) ? null : { none: true };
    if (!split.calls.every(call => given({ call }))) return { none: true };
    const brief = briefOf(reviewer, briefAttempt), said = (answer, cause) => cause && { cause: `no longer gives the ${answer} answer of ${nameOf(first)}: ${cause}` };
    if (!brief) return said('first', 'its brief is missing or was changed');
    const final = list.find(entry => entry?.finalizes === 'second-answer' && entry.reviewer === reviewer && entry.briefAttempt === briefAttempt), record = reviews[reviewer];
    return said('first', firstProblem({ split, brief, first })) ?? (final ? said('second', record?.objection ? secondProblem({ split, brief, first, record, final }) : 'the state of its review is missing') : null);
  };
  const lacking = list.filter(entry => entry?.provider === 'codex' && entry.transcript && !entry.finalizes).map(entry => ({ entry, lack: lackOf(entry) })).filter(({ lack }) => lack);
  const missing = lacking.filter(({ lack }) => lack.none).map(({ entry }) => nameOf(entry)), causes = lacking.filter(({ lack }) => lack.cause).map(({ lack }) => lack.cause);
  if (lacking.length) return { external: { problem: `${basename(path)} ${[...(missing.length ? [`holds no answered first call of ${missing.join(', ')}, whose verdict the external reviewer gave`] : []), ...causes].join('; ')}`, incomplete: true }, claims: {} };
  if (!read.calls.length && !Object.keys(read.state.claims ?? {}).length) return { external: null, claims: {} };
  const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : UNAVAILABLE);
  return { claims: read.state.claims ?? {}, external: { failure: read.state.failure, calls: read.calls.flatMap(({ call, ...entry }) => launchesOf(call).map(launch => ({ ...entry, call: launch }))).map(({ reviewer, attempt, kind, part, call }) => {
    const stopped = call.stopped === true || !call.result, usage = stopped ? {} : call.result.usage ?? {};
    return { reviewer, attempt, call: kind, ...(part ? { part } : {}), outcome: stopped ? 'stopped' : call.result.outcome, usage: { unit: NO_USAGE.unit, ...Object.fromEntries(USAGE_COUNTS.map(name => [name, count(usage[name])])) } };
  }) } };
}
const sumOf = (calls, name) => (calls.some(call => call.usage[name] === UNAVAILABLE) ? UNAVAILABLE : calls.reduce((total, call) => total + call.usage[name], 0));
const externalSaid = external => (!external ? '' : external.problem ? `; external reviewer records ${external.incomplete ? 'incomplete' : 'not read'}: ${plain(external.problem)}`
  : `; external reviewer ${external.calls.length} call(s): ${sumOf(external.calls, 'input')} in, ${sumOf(external.calls, 'output')} out ${NO_USAGE.unit}`);
// `review` is the settlement's own status; no batch settles while its review is open.
function decisionSaid({ status, limits, findings, external }) {
  const proposed = limits.filter(entry => Object.keys(entry.proposal ?? {}).length).map(entry => `${entry.limit} ${entry.current} to ${entry.proposal[entry.limit]}`);
  return status === 'review' && proposed.length ? ` No review of the batch is open: "review" here says that the settlement proposes ${proposed.join(', ')}${findings.length || external?.problem ? ', beside the findings or the problem named above, which the PM reads first' : ''}. What waits is the owner's decision on the limit: the PM shows the owner the to-do that settle names for it; a value the owner declined before gets none. The next batch does not wait for that decision.` : '';
}
// The batch's own coaching triggers (agents/pm.md step 14). The settlement holds no estimate, so a limit reached stands for variance.
function coachingTriggers({ after, limits, findings, kept, result, calls }) {
  const all = [...new Set([...(after.findings ?? []), ...findings].map(finding => finding.code))], resumed = resumeCaused({ result, findings, calls });
  const codes = all.filter(code => !resumed.includes(code)), leftOut = all.filter(code => resumed.includes(code));
  const reviews = (kept?.entries ?? []).flatMap(entry => [...(entry.outcome === 'refused' ? [`${entry.reviewer} attempt ${entry.attempt} refused`] : []),
    ...(entry.provisional ? [] : entry.tickets ?? []).filter(item => item.verdict !== 'passed').map(item => `${item.id} ${item.verdict} by ${entry.reviewer}`)]);
  const triggers = [limits.length ? { code: 'LIMIT_REACHED', detail: limits.map(entry => entry.limit).join(', ') } : null,
    codes.length ? { code: 'BATCH_FINDINGS', detail: codes.join(', ') } : null,
    reviews.length ? { code: 'REVIEW_NOT_PASSED', detail: reviews.join('; ') } : null].filter(Boolean);
  return { triggers, ...(leftOut.length ? { leftOut: { codes: leftOut, reason: 'the run was resumed after a stop, and these findings have no other cause: they are no lesson for the team' } } : {}) };
}
const OPEN = ['new', 'worse', 'same'];
const signalsSaid = ({ signals, signalsProblem }, news) => signals ? `signals ${news} news of ${signals.filter(signal => OPEN.includes(signal.state)).length} open` : `signals not computed: ${plain(signalsProblem)}`;
const verdicts = effects => Object.entries(effects.reduce((counts, effect) => ({ ...counts, [effect.verdict]: (counts[effect.verdict] ?? 0) + 1 }), {})).map(([verdict, n]) => `${verdict} ${n}`).join(', ');
// When the signals failed, the effects carry the same problem: the line names it once.
const effectsSaid = ({ signals, effects, effectsProblem }) => effects ? (effects.length ? `; effects: ${verdicts(effects)}` : '') : signals ? `; effects not computed: ${plain(effectsProblem)}` : '';
const registerSaid = register => (register.added === null ? `; findings register not written (${register.found} found): ${register.problem}` : '');
const upkeepSaid = ({ upkeep: { coaching, hardening, ignored, ...rest }, news }) => `coaching ${coaching.due ? `due (${[...coaching.triggers.map(item => item.code), ...coaching.queued.map(item => `queued from ${item.runId}`)].join(', ')})` : 'not due'}; hardening ${hardening.committedTicketsSinceReset} of ${hardening.interval} committed ticket(s)${hardening.due ? ', due' : ''}${/^enabled\b/.test(hardening.workflow) ? '' : ` (WF-18 ${plain(hardening.workflow)})`}${ignored ? `; ignored ${ignored.join(', ')} in memory/pm.md` : ''}; ${signalsSaid(rest, news)}${effectsSaid(rest)}`;
// The upkeep of a settlement, with the signals and the effects as of its batch computed from `records` (signalsAtSettle). Neither ever
// costs a team its settlement: what cannot be computed has its problem recorded in its place.
function upkeepAt({ instance, runId, own: { triggers, leftOut }, records }) {
  let found;
  try { found = signalsAtSettle({ instance, runId, records }); } catch (error) { const problem = String(error?.message ?? error); found = { signals: null, news: [], problem, effects: { effects: null, problem } }; }
  const upkeep = upkeepOf({ instance, runId, triggers: [...triggers, signalsTrigger(found.news)].filter(Boolean) }), { effects } = found;
  return { upkeep: { ...upkeep, ...(leftOut ? { coaching: { ...upkeep.coaching, leftOut } } : {}), signals: found.signals, ...(found.problem ? { signalsProblem: found.problem } : {}), effects: effects.effects, ...(effects.problem ? { effectsProblem: effects.problem } : {}) }, news: found.news.length };
}
// A return whose digest cannot be computed (a number JSON reads as infinite) does not match.
const keptAsClosed = (result, after) => { try { return Boolean(result) && digest(result) === after.returnDigest; } catch { return false; } };
// A batch marked not metered still fires its coaching triggers from its records; only a limit reached needs the meter.
function unmeteredUpkeep({ instance, folder, names, id, draft }) {
  const batch = readJSON(join(folder, names.batch)), after = readJSON(join(folder, names.after)), kept = readJSON(join(folder, names.reviews)), result = readJSON(join(folder, names.result));
  const readable = intact(batch, 'batch-open') && intact(after, 'batch-closed') && after.batchDigest === batch.digest
    && (!kept || (kept.runId === batch.runId && Array.isArray(kept.entries) && kept.entries.every(entry => intact(entry, 'review-verdict') && entry.runId === batch.runId)));
  const notJudged = ['LIMIT_REACHED: the batch was not metered, so no usage was set against its authorizations',
    ...(readable ? [] : ['BATCH_FINDINGS and REVIEW_NOT_PASSED: the records of after or of the review were missing or changed'])];
  const { upkeep, news } = upkeepAt({ instance, runId: id, own: readable ? coachingTriggers({ after, limits: [], findings: [], kept, result: keptAsClosed(result, after) ? result : null }) : { triggers: [] },
    records: { batch, after, result, settlement: { ...draft, digest: digest(draft) } } });
  return { upkeep: { ...upkeep, coaching: { ...upkeep.coaching, notJudged } }, news, register: registerAtSettle({ instance, runId: id, batch: readable ? batch : null, after: readable ? after : null }) };
}
const refused = error => ({ errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: error instanceof Refusal || error instanceof SettlementRefusal ? error.message : `Settlement failed: ${error?.code ?? 'the return, the meter or a transcript could not be read'}` }] });

// The run of a closed batch, for `settle` and for the evidence `close` shows, so that both read one session alike.
export function engineRunSettled({ batch, after, result, meter, rules }) {
  // What the run left, named for the settlement: the commit it started from and every path it changed.
  const changedPaths = [...new Set([...after.tickets.flatMap(ticket => ticket.changedPaths), ...after.left])].sort();
  return settleEngineRun({ launch: { digest: batch.digest, productHead: batch.productHead, args: batch.args, runRecord: batch.runRecord },
    close: { digest: after.digest, account: after.account, productHead: batch.productHead, changedPaths }, result, meter, rules });
}

export function settleBatch({ teamRoot, instanceRoot, meter, rules, runId }) {
  try {
    const instance = instanceRootOf(teamRoot, instanceRoot), { names, folder } = recordsOf(instance, runId), at = name => join(folder, names[name]);
    const batch = readJSON(at('batch')), after = readJSON(at('after')), result = readJSON(at('result'));
    need(intact(batch, 'batch-open') && intact(after, 'batch-closed') && after.batchDigest === batch.digest, 'The batch has not been closed by after, or its records were changed');
    // The run id reaches the ledger and a path: it is checked again here, whatever the digests say. It is the id
    // the engine was given, the id the batch was closed under and the name of its archive.
    need(typeof batch.runId === 'string' && RUN_ID.test(batch.runId) && batch.args?.runId === batch.runId && after.runId === batch.runId && (folder === instance || folder === join(instance, ARCHIVE, batch.runId)),
      'The batch record does not hold the plain run id it was run, closed and archived under');
    need(result && digest(result) === after.returnDigest, 'The engine return kept for this batch is missing or was changed; it cannot be settled');
    need(!exists(at('settlement')), 'This batch was already settled');
    const boundary = folder === instance ? readBoundary(instance) : null;
    need(!(boundary && stateOf(boundary) === 'review' && !boundary.periodic), 'A batch of this team is in review; it is settled once its review is over: rw-batch.mjs resolve --instance <instance-root>');
    need(batch.runRecord.items.every(item => Number.isSafeInteger(item.authorizedTokens)), 'The batch record carries no ticket authorizations');
    const settled = engineRunSettled({ batch, after, result, meter, rules });
    const tickets = settled.ticketRecords.map(({ settlement }) => ({ ticket: settlement.ticketId, authorizedTokens: settlement.authorizedTokens, spentTokens: settlement.spentTokens, remainingTokens: settlement.remainingTokens, budgetGate: settlement.budgetGate }));
    // Reported for the owner, who decides: tickets over, or above 80% of, their authorization.
    // A call that did not finish (an API error, a host that slept) spent what the failure cost, not what its ticket needs.
    // A checker dispatched with no verdict back died, whatever the meter could read of its end.
    const cut = new Set([...settled.calls.filter(call => call.finished === false).map(call => call.ticket), ...result.results.filter(entry => ['null_result', 'error'].includes(entry.workerStatus) || (entry.verifierDispatched === true && entry.verificationStatus === 'missing')).map(entry => entry.ticket)]);
    const near = tickets.filter(entry => 5 * entry.spentTokens > 4 * entry.authorizedTokens);
    const entryOf = (list, rest) => { const most = Math.max(0, ...list.map(entry => entry.spentTokens));
      return list.length ? [{ limit: 'authorizationPerTicket', observed: most, current: list[0].authorizedTokens, ...rest(most), tickets: list.map(entry => entry.ticket) }] : []; };
    const unmeasured = entryOf(near.filter(entry => cut.has(entry.ticket)), () => ({ proposal: null, note: 'a call of the ticket did not finish or gave no result, so its spend does not measure the ticket; nothing is proposed from it' }));
    const limits = [...entryOf(near.filter(entry => !cut.has(entry.ticket)), most => ({ proposal: { authorizationPerTicket: proposedTokens(most) } })), ...unmeasured];
    // A worker call that used every turn its staffing allows stopped there; staffing is not a limit, so it is named here.
    const staffing = readJSON(join(instance, 'profiles/team-mode.json'))?.staffing ?? {}, turnsOf = call => (meter?.subagents ?? []).find(row => row?.agentId === call.agentId)?.uniqueMessages;
    for (const duty of ['exec', 'check', 'guard']) {
      const cap = staffing[duty]?.maxTurns, stopped = Number.isSafeInteger(cap) ? settled.calls.filter(call => call.duty === duty && Number.isSafeInteger(turnsOf(call)) && turnsOf(call) >= cap) : [];
      if (stopped.length) limits.push({ limit: `staffing.${duty}.maxTurns`, observed: Math.max(...stopped.map(turnsOf)), current: cap, proposal: null, tickets: [...new Set(stopped.map(call => call.ticket).filter(Boolean))],
        note: 'the call used every turn its staffing allows and stopped there; the staffing was set when the team was installed or switched, and no command changes it in a live team' });
    }
    // A reviewer call over its authorization is reported; the turn limit was its brake, and no ticket is held for it.
    const kept = readJSON(at('reviews')), { external, claims } = externalOf(at('external'), batch.runId, routedSetting(batch.externalReviewer), kept?.entries, kept?.reviews);
    const { reviews, findings: reviewFindings } = reviewCalls({ batch, after, kept, cancelled: () => reviewsCancelled({ instance, folder, names, after }), meter, claims }), over = reviews.filter(entry => entry.overrun);
    const reviewCost = reviews.reduce((total, entry) => total + (entry.spentTokens ?? 0), 0), findings = [...settled.findings, ...reviewFindings];
    if (over.length) { const observed = Math.max(...over.map(entry => entry.spentTokens)); limits.push({ limit: 'authorizationPerReviewerCall', observed, current: over[0].authorizedTokens, proposal: { authorizationPerReviewerCall: proposedTokens(observed) }, reviews: over.map(({ reviewer, attempt }) => ({ reviewer, attempt })) }); }
    // Information for the owner, outside the status: a ticket that passed while its checker last saw one of its commands exit other than 0.
    const exits = exitNotes({ batch, after, calls: settled.calls });
    const draft = { schemaVersion: 1, stage: 'batch-settled', runId: batch.runId, batchDigest: batch.digest, afterDigest: after.digest, settledAt: new Date().toISOString(), status: settled.status === 'clear' && !findings.length && !over.length && !external?.problem ? 'clear' : 'review',
      tickets, limits, calls: withSearches({ after, calls: settled.calls }), reviews, reviewCost, ...(external ? { external } : {}), mainSessionTokens: Number.isSafeInteger(meter?.session?.harnessEq) ? meter.session.harnessEq : null,
      findings, run: settled.run, ticketRecords: settled.ticketRecords, journalSource: 'reconstructed-after-run', ...(exits ? { exitNotes: exits } : {}) };
    const { upkeep, news } = upkeepAt({ instance, runId: batch.runId, own: coachingTriggers({ after, limits: limits.filter(entry => !unmeasured.includes(entry)), findings, kept, result, calls: settled.calls }),
      records: { batch, after, result, settlement: { ...draft, digest: digest(draft) } } });
    const register = registerAtSettle({ instance, runId: batch.runId, batch, after });
    const body = { ...draft, upkeep, register, delivery: deliveryOf(instance) };
    const record = { ...body, digest: digest(body) };
    keep({ instance, folder, target: at('settlement'), record, runId: batch.runId });
    // Tickets that never ran are not in the comparison: the authorization named is that of the tickets settled.
    const authorized = tickets.reduce((total, entry) => total + entry.authorizedTokens, 0), kit = reviews.filter(entry => !entry.provider);
    try { appendToLedger(join(instance, LEDGER), `${body.settledAt.slice(0, 10)} BATCH ${batch.runId} SETTLED (${record.status}): ${settled.run.ticketTokens} token(s) on ${tickets.length} ticket(s) of ${authorized} authorized, Guardian ${settled.run.guardianTokens ?? 'not metered'}; ${kit.length ? `review ${reviewCost} token(s) on ${kit.length} reviewer call(s) of ${kit[0].authorizedTokens} authorized each${over.length ? `, over: ${over.map(entry => `${entry.reviewer} attempt ${entry.attempt}`).join(', ')}` : ''}` : reviews.length ? 'no kit reviewer call' : 'no review'}${externalSaid(external)}; run gate ${settled.run.runGate}${findings.length ? `; findings: ${findings.map(finding => finding.code).join(', ')}` : ''}${registerSaid(register)}; ${upkeepSaid({ upkeep, news })}.${decisionSaid(record)}\n`); }
    catch { /* the record is written; the line is the PM's to add */ }
    return record;
  } catch (error) { return refused(error); }
}

// ADR 0010, amendment of 2026-11-18: the next batch does not open until the last one is settled. A batch whose
// usage cannot be measured (its transcripts are gone, its records are damaged) is marked so, with the reason, in
// the place of its settlement. Nothing of the batch's records is trusted for that except where it lies.
export function markNotMetered({ teamRoot, instanceRoot, reason, runId }) {
  try {
    const instance = instanceRootOf(teamRoot, instanceRoot), { names, folder, id } = recordsOf(instance, runId), target = join(folder, names.settlement);
    need(id, 'The closed batch in this team has no readable run id; abort it, then mark its archive with --run <run id>');
    // Without --run the id comes from the closed batch in the root: it must be the id of the batch record, and the
    // record of after in the root must be the archive's own when it names one.
    need(runId !== undefined || (readJSON(join(folder, names.batch))?.runId === id && (folder === instance || readJSON(join(folder, names.after))?.digest === readJSON(join(instance, AFTER_FILE))?.digest)),
      'The records of the closed batch do not agree on its run id; abort it, then mark its archive with --run <run id>');
    need(oneLine(reason), `A batch is marked as not metered with a reason: one line, at most 200 characters${given(reason)}`);
    need(!exists(target), 'This batch was already settled');
    const draft = { schemaVersion: 1, stage: 'batch-not-metered', runId: id, reason, markedAt: new Date().toISOString() };
    const { upkeep, news, register } = unmeteredUpkeep({ instance, folder, names, id, draft });
    const body = { ...draft, upkeep, register, delivery: deliveryOf(instance) }, record = { ...body, digest: digest(body) };
    // The ledger line goes first: a batch is never passed over without its line.
    appendToLedger(join(instance, LEDGER), `${body.markedAt.slice(0, 10)} BATCH ${id} NOT METERED by rw-batch.mjs settle --not-metered: ${plain(reason)}. Its usage was not set against its authorization${registerSaid(register)}; ${upkeepSaid({ upkeep, news })}.\n`);
    keep({ instance, folder, target, record, runId: id });
    return record;
  } catch (error) { return refused(error); }
}
