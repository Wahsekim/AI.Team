import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { bytesDigest, digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { openBatch, Refusal } from './batch-close.mjs';
import { plain } from './batch.mjs';
import { acquireLease, releaseLease } from './lease.mjs';
import { reviewBrief, briefPrompt } from './review-brief.mjs';
import { briefsOf, verdictsOf, briefFileOf, inReview, record, lockedIn, derive, changedSince } from './review-judge.mjs';
import { routedSetting } from './external-setting.mjs';
import { setupPaths, readPin } from './external-setup.mjs';
import { loginPresent } from './codex-home.mjs';
import { reviewPaths, claimsOf, claimBrief, sealManifest, batchFailure, callOf } from './external-call-state.mjs';
import { FAILURES } from './external-call-shapes.mjs';
import { CODES } from './external-evidence.mjs';
import { makeSnapshot } from './external-snapshot.mjs';
import { payloadInput } from './external-inputs.mjs';
import { externalPayload } from './external-payload.mjs';
import { reportSchema, firstValidator } from './external-report.mjs';
import { firstCall } from './codex-calls.mjs';

// ADR 0012 decisions 17 and 18: review-brief routes a batch review. Each brief gets a dispatch claim before either provider
// is launched; a fallback is a claim that supersedes it and names its reason; a brief has one first call, also across a kill.
// The command lease of decision 5 is held from the reading of the claims to the last write, except while reviewBrief runs,
// which takes it itself. `testOnly` is for tests alone: `setting` replaces the frozen one, `base` is the setup base, and
// `identify` and `process` go to firstCall.
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const ROLE_ROW = 'Setting off or role not listed', DISCLOSURE_ROW = 'Disclosure check finds something or cannot run (decision 20)';
const DISCLOSURE = [CODES.DISCLOSURE_FINDING, CODES.DISCLOSURE_ERROR, CODES.SNAPSHOT_FINDING, CODES.EXPOSURE];
const contextReason = (code, detail) => ({ row: DISCLOSURE.includes(code) ? DISCLOSURE_ROW : FAILURES.context.row, code, detail });
const failureReason = (failure, detail) => ({ row: FAILURES[failure].row, code: failure, detail });

const settingOf = (batch, testOnly) => {
  if (!testOnly.setting) return routedSetting(batch.externalReviewer);
  return testOnly.setting.enabled === true && testOnly.setting.released === true ? testOnly.setting : null;
};
const idsOf = (route, brief) => ({ runId: route.batch.runId, reviewer: route.reviewer, attempt: brief.attempt });

export async function leased(route, run) {
  const taken = acquireLease({ teamRoot: route.instance, productRoot: route.product, command: true });
  need(!taken.errors, `The lock on the product repository could not be taken: ${taken.errors?.[0]?.reason}. Nothing was launched`);
  try { return await run(); } finally { releaseLease({ productRoot: route.product, lease: taken.lease.digest }); }
}

// The internal brief as kept, printed after the line naming why it goes to the internal reviewer.
function internalBrief(route, brief, reason) {
  const file = briefFileOf(route.instance, route.batch.runId, route.reviewer, brief.attempt), text = readFileSync(file, 'utf8');
  return { brief: text, file, prompt: briefPrompt(file, text, brief.briefDigest), record: brief,
    fallback: `${route.reviewer}'s brief ${brief.attempt} goes to the internal reviewer: ${reason.row} (${reason.code}): ${plain(reason.detail)}` };
}
const now = () => new Date().toISOString();
function claimInternal(route, brief, reason, { supersedes = null, failure = null } = {}) {
  const seq = claimsOf(route.instance, idsOf(route, brief)).length + 1;
  claimBrief(route.instance, idsOf(route, brief), { seq, route: 'internal', provider: 'internal', briefDigest: brief.briefDigest, claimedAt: now(), ...(supersedes ? { supersedes } : {}), reason }, failure);
  return internalBrief(route, brief, reason);
}
const fallBack = (route, brief, claim, reason) => claimInternal(route, brief, reason, { supersedes: claim.seq });

// Why a brief that is not yet claimed goes to the internal reviewer, or null when it is claimed external. The batch's failure,
// the pin and the login are checked before any snapshot: a team that never ran setup copies nothing.
function internalReason(route, brief, made) {
  const { instance, reviewer, setting, batch, testOnly } = route;
  if (!setting.roles.includes(reviewer)) return { row: ROLE_ROW, code: 'role', detail: `${reviewer} is not in roles of the frozen setting` };
  // Decision 18: a review switched to the internal reviewer keeps it for both internal attempts.
  for (let attempt = brief.attempt - 1; attempt >= 1; attempt--) {
    const earlier = claimsOf(instance, { runId: batch.runId, reviewer, attempt }).at(-1);
    if (earlier?.route === 'internal') return earlier.reason;
  }
  const failed = batchFailure(instance, batch.runId);
  if (failed) return { row: FAILURES[failed.failure].row, code: 'batch-failure', detail: `${failed.reviewer}'s brief ${failed.attempt} failed as ${failed.failure}; later external calls of the batch are internal` };
  if (!made) return contextReason(CODES.REQUIRED_UNDELIVERABLE, 'the brief was made by an earlier command, whose verification output is not kept for an external review');
  const pin = readPin(instance, testOnly.base);
  if (pin.problem) return { ...failureReason('executable', pin.problem), failure: 'executable' };
  let login = false;
  try { login = loginPresent(setupPaths(instance, testOnly.base).home); } catch { /* an unreadable home holds no usable login */ }
  if (!login) return { ...failureReason('authentication', 'the kit-owned Codex home holds no login; no login is attempted'), failure: 'authentication' };
  return null;
}

function callInput(route, brief, payload) {
  const { instance, batch, reviewer, setting, testOnly } = route;
  return { instance, runId: batch.runId, reviewer, attempt: brief.attempt, home: setupPaths(instance, testOnly.base).home, pin: readPin(instance, testOnly.base).pin,
    payload, schema: reportSchema, validate: firstValidator(brief, route.product), timeoutSeconds: setting.timeoutSeconds, briefDigest: brief.briefDigest,
    testOnlyIdentify: testOnly.identify, testOnlyProcess: testOnly.process };
}

// The judged first answer, recorded as the brief's provisional verdict with the call's stream as its transcript.
function recordAnswer(route, brief, answer) {
  return lockedIn(route.instance, () => {
    const context = inReview({ teamRoot: route.teamRoot, instanceRoot: route.instanceRoot, reviewer: route.reviewer });
    need(context.state === 'briefed' && context.brief?.attempt === brief.attempt, `${route.reviewer}'s brief ${brief.attempt} is no longer the one to judge; nothing was recorded`);
    const moved = changedSince(route.product, context.brief);
    need(!moved.length, `${moved.slice(0, 5).map(plain).join(', ')} changed since the brief; the review would not judge what is committed. Restore it, then run review-brief again`);
    const derived = derive(answer.message, context.brief, route.reviewer, route.product, 2), bytes = readFileSync(answer.files.stream);
    return { verdict: record(context, route.reviewer, { refusals: derived.refusals, tickets: derived.tickets, provider: 'codex',
      transcript: { file: answer.files.stream, bytes: bytes.length, digest: bytesDigest(bytes) }, reportDigest: digest(answer.message) }) };
  });
}
const afterCall = (route, brief, claim, result) => result.outcome === 'answered' ? recordAnswer(route, brief, result)
  : fallBack(route, brief, claim, failureReason(result.failure, result.detail));

// What a claim left when the command that made it ended: nothing is launched again.
async function complete(route, brief, claim) {
  if (claim.route === 'internal') return internalBrief(route, brief, claim.reason);
  if (!callOf(route.instance, idsOf(route, brief), 'first'))
    return fallBack(route, brief, claim, contextReason(CODES.UNCERTAIN, 'the kit stopped after the claim and before the call was launched; nothing was sent'));
  return afterCall(route, brief, claim, await firstCall(callInput(route, brief)));
}

// The snapshot and the checked payload, or the reason the review stays internal; nothing is sent here.
function payloadOf(route, brief, made) {
  const paths = reviewPaths({ instance: route.instance, ...idsOf(route, brief) });
  let snapshot, input;
  try { snapshot = makeSnapshot({ productRoot: route.product, teamRoot: route.instance, dir: paths.snapshot }); }
  catch (error) { return { reason: contextReason(CODES.UNCERTAIN, `the snapshot could not be made: ${error.message}`) }; }
  try { input = payloadInput(made, { instance: route.instance, snapshot, setting: route.setting, scratch: paths.root }); }
  catch (error) { return { reason: contextReason(CODES.REQUIRED_UNDELIVERABLE, `the evidence could not be read: ${error.code ?? error.message}`) }; }
  const changed = made.tickets.filter(ticket => ticket.resume && bytesDigest(Buffer.from(input.tickets.find(item => item.id === ticket.id).resume.patch, 'utf8')) !== ticket.resume.digest);
  if (changed.length) return { reason: contextReason(CODES.CONTENT_CHANGED, `the held patch of ${changed.map(ticket => ticket.id).join(', ')} changed since the batch froze it`) };
  const payload = externalPayload(input);
  return payload.route === 'external' ? { payload } : { reason: contextReason(payload.reasons[0].code, payload.reasons.map(item => `${item.code}: ${item.detail}`).join('; ')) };
}

// A brief not yet claimed: claimed internal with its reason, or claimed external and sent. `made`: reviewBrief's in-memory
// inputs, absent for a brief an earlier command made.
async function send(route, brief, made) {
  const reason = internalReason(route, brief, made);
  if (reason) { const { failure, ...said } = reason; return claimInternal(route, brief, said, { failure }); }
  const claim = { seq: 1, route: 'external', provider: 'codex', briefDigest: brief.briefDigest, claimedAt: now() };
  claimBrief(route.instance, idsOf(route, brief), claim);
  const { payload, reason: kept } = payloadOf(route, brief, made);
  if (kept) return fallBack(route, brief, claim, kept);
  sealManifest(route.instance, idsOf(route, brief), payload.manifest);
  return afterCall(route, brief, claim, await firstCall(callInput(route, brief, payload)));
}

// The latest brief's claim completed, the latest brief routed for --dispatch, or null when a new brief is due.
async function openClaim(context, dispatch) {
  const { instance, batch, reviewer } = context, latest = briefsOf(instance, reviewer, batch.runId).at(-1);
  if (!latest) { need(!dispatch, `${reviewer} has no brief to dispatch`); return null; }
  const claims = claimsOf(instance, idsOf(context, latest)), judged = verdictsOf(instance, batch.runId).some(entry => entry.reviewer === reviewer && entry.briefAttempt === latest.attempt);
  if (claims.length && !judged) return complete(context, latest, claims.at(-1));
  if (!dispatch) return null;
  need(!claims.length && !judged, `${reviewer}'s brief ${latest.attempt} was already routed or judged; --dispatch sends only a brief kept unclaimed`);
  return send(context, latest, null);
}

export async function routeBrief({ teamRoot, instanceRoot, reviewer, tickets = [], dispatch = false, testOnly = {} }) {
  let instance = null, batch = null;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); ({ batch } = openBatch(teamRoot, instanceRoot)); } catch { /* reviewBrief says why */ }
  const setting = instance && batch ? settingOf(batch, testOnly) : null;
  if (!setting) return dispatch ? refuse(new Refusal('--dispatch sends a brief kept unclaimed by the external reviewer\'s routing, which is off for this batch: review-brief prints every brief to dispatch')) : reviewBrief({ teamRoot, instanceRoot, reviewer, tickets });
  const context = { teamRoot, instanceRoot, instance, batch, reviewer, setting, testOnly, product: batch.productRoot };
  try {
    const open = await leased(context, () => openClaim(context, dispatch));
    if (open) return open;
    const made = reviewBrief({ teamRoot, instanceRoot, reviewer, tickets, routed: true, pathDiffs: true });
    if (made.errors) return made;
    if (made.notice) return { notice: made.notice, unclaimed: `Nothing launched: ${reviewer}'s brief ${made.record.attempt} is kept unclaimed. Brief again with: rw-batch.mjs review-brief --reviewer ${reviewer} --instance <instance-root>, or send it as it stands with: rw-batch.mjs review-brief --reviewer ${reviewer} --instance <instance-root> --dispatch` };
    return await leased(context, () => {
      const latest = briefsOf(instance, reviewer, batch.runId).at(-1);
      need(latest?.attempt === made.record.attempt && !claimsOf(instance, idsOf(context, latest)).length, `${reviewer}'s brief ${made.record.attempt} is no longer the latest unclaimed one; nothing launched. Run review-brief again`);
      return send(context, latest, made.made);
    });
  } catch (error) { return refuse(error); }
}
const refuse = error => ({ errors: [{ code: 'REVIEW_REFUSED', field: 'review', reason: error instanceof Refusal ? error.message : `The review could not be routed: ${error?.code ?? error?.message}` }] });
