import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import { bytesDigest, digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { openBatch, Refusal } from './batch-record.mjs';
import { causeOf } from './kit-error.mjs';
import { plain } from './batch-files.mjs';
import { acquireLease, releaseLease, HOLDER_WAIT_MS } from './lease.mjs';
import { readBoundary, stateOf } from './write-boundary.mjs';
import { reviewBrief, briefPrompt } from './review-brief.mjs';
import { recordedEstimate } from './review-estimate.mjs';
import { briefsOf, verdictsOf, briefFileOf, inReview, record, lockedIn, derive, changedSince } from './review-judge.mjs';
import { routedSetting, platformProblem } from './external-setting.mjs';
import { setupPaths, setupBase, readPin } from './external-setup.mjs';
import { loginPresent, placeProblem } from './codex-home.mjs';
import { reviewPaths, claimsOf, currentClaim, claimBrief, sealManifest, batchFailure, callOf, settleStopped, splitOf, unclaimedCalls, failBatch } from './external-call-state.mjs';
import { FAILURES } from './external-call-shapes.mjs';
import { CODES } from './external-evidence.mjs';
import { makeSnapshot, readSnapshot } from './external-snapshot.mjs';
import { payloadInput, requiredNow } from './external-inputs.mjs';
import { externalPayload, sealedLeftOut, maskFor } from './external-payload.mjs';
import { reportSchema, firstValidator, partValidator } from './external-report.mjs';
import { firstCall, dropRetry } from './codex-calls.mjs';
import { SPLIT_ROLES, splitPayloads, splitManifest, wholeOf, splitAnswer, retryDueIn } from './review-split.mjs';
import { writeExternalEntry, externalCommand } from './lifecycle-entry.mjs';
import { underLedger } from './ledger-lock.mjs';

// ADR 0012 decisions 17 and 18: review-brief routes a batch review. Each brief gets a dispatch claim before either provider
// is launched; a fallback is a claim that supersedes it and names its reason; a brief has one first call, also across a kill.
// The command lease of decision 5 is held from the reading of the claims to the last write, the brief and the call included,
// so that two commands never route at once. `testOnly` is for tests alone: `setting` replaces the frozen one, `base` is the setup base, `platform` the running one, and
// `identify` and `process` go to firstCall.
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const ROLE_ROW = 'Setting off or role not listed', EXPOSURE_ROW = 'Absolute path in the message (decision 20)';
const EVIDENCE_ROW = 'Evidence not deliverable (decision 21)';
// The one cause of decision 18's joint payload, context and evidence row, or the exposure row, by a reason's code; `context` is the provider's refusal.
const CAUSE_ROWS = Object.freeze({
  [CODES.PAYLOAD_OVER_LIMIT]: 'Payload over `maxPromptBytes` (decision 21)',
  [CODES.REQUIRED_EXCLUDED]: EVIDENCE_ROW, [CODES.REQUIRED_UNDELIVERABLE]: EVIDENCE_ROW, [CODES.CONTENT_CHANGED]: EVIDENCE_ROW, [CODES.FOREIGN_FINDINGS]: EVIDENCE_ROW,
  [CODES.UNCERTAIN]: 'Context incomplete or uncertain, nothing sent (decision 21)',
  context: 'Context refused (decision 21)',
  [CODES.EXPOSURE]: EXPOSURE_ROW,
});
const contextReason = (code, detail) => ({ row: CAUSE_ROWS[code] ?? FAILURES.context.row, code, detail });
const failureReason = (failure, detail) => ({ row: CAUSE_ROWS[failure] ?? FAILURES[failure].row, code: failure, detail });

const settingOf = (batch, testOnly) => {
  if (!testOnly.setting) return routedSetting(batch.externalReviewer);
  return testOnly.setting.enabled === true && testOnly.setting.released === true ? testOnly.setting : null;
};
const idsOf = (route, brief) => ({ runId: route.batch.runId, reviewer: route.reviewer, attempt: brief.attempt });

export async function leased(route, run) {
  const taken = acquireLease({ teamRoot: route.instance, productRoot: route.product, command: true, waitMs: HOLDER_WAIT_MS });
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
// the pin, the login and the review's place are checked before any snapshot: a refused place receives no copy.
function internalReason(route, brief, made) {
  const { instance, reviewer, setting, batch, testOnly } = route;
  if (!setting.roles.includes(reviewer)) return { row: ROLE_ROW, code: 'role', detail: `${reviewer} is not in roles of the frozen setting` };
  const off = platformProblem(testOnly.platform);
  if (off) return { row: ROLE_ROW, code: 'platform', detail: off };
  // Decision 18: a review switched to the internal reviewer keeps it for both internal attempts.
  const briefs = briefsOf(instance, reviewer, batch.runId);
  for (let attempt = brief.attempt - 1; attempt >= 1; attempt--) {
    const earlier = currentClaim(instance, { runId: batch.runId, reviewer, attempt }, briefs[attempt - 1]?.briefDigest);
    if (earlier?.route === 'internal') return earlier.reason;
  }
  const lost = unclaimedCalls(instance, idsOf(route, brief));
  if (lost.length) return { ...failureReason('timeout', `${reviewer}'s brief ${lost.join(', ')} already had an external call that no claim accounts for, so what it left is not judged and nothing more is sent`), failure: 'timeout' };
  const failed = batchFailure(instance, batch.runId);
  if (failed) return { row: FAILURES[failed.failure].row, code: 'batch-failure', detail: `${failed.reviewer}'s brief ${failed.attempt} failed as ${failed.failure}; later external calls of the batch are internal` };
  if (!made) return contextReason(CODES.REQUIRED_UNDELIVERABLE, 'the brief was made by an earlier command, whose verification output is not kept for an external review');
  const pin = readPin(instance, testOnly.base);
  if (pin.problem) return { ...failureReason('executable', pin.problem), failure: 'executable' };
  let login = false;
  try { login = loginPresent(setupPaths(instance, testOnly.base).home); } catch { /* an unreadable home holds no usable login */ }
  if (!login) return { ...failureReason('authentication', 'the kit-owned Codex home holds no login; no login is attempted'), failure: 'authentication' };
  const place = placeProblem(reviewPaths({ instance, ...idsOf(route, brief), base: testOnly.base }).place);
  return place ? { ...failureReason('executable', place), failure: 'executable' } : null;
}

// Why the snapshot no longer is the one the sealed manifest names, so that no retry reads it; null when it is.
function snapshotProblem(route, brief, manifest) {
  const paths = reviewPaths({ instance: route.instance, ...idsOf(route, brief), base: route.testOnly.base });
  const leftOut = sealedLeftOut(manifest);
  if (!leftOut) return 'the sealed manifest does not match its seal, so the snapshot cannot be checked';
  try { return readSnapshot({ dir: paths.snapshot, productRoot: route.product, teamRoot: route.instance, leftOut, unheld: manifest.unheld ?? null }).digest === manifest.snapshot.digest ? null : 'the snapshot changed since the first call'; }
  catch (error) { return `the snapshot cannot be read (${causeOf(error, maskFor({ productRoot: route.product, teamRoot: route.instance, scratch: paths.place }))})`; }
}
// `part`: one call of a split review, as its manifest names it, with its number; absent for a review made in one call.
// `payload` is absent for a call an earlier command recorded.
function callInput(route, brief, payload, part) {
  const { instance, batch, reviewer, setting, testOnly } = route;
  const manifest = currentClaim(instance, idsOf(route, brief), brief.briefDigest)?.manifest;
  return { instance, runId: batch.runId, reviewer, attempt: brief.attempt, base: testOnly.base, home: setupPaths(instance, testOnly.base).home, pin: readPin(instance, testOnly.base).pin,
    payload, schema: reportSchema, validate: part ? partValidator(brief, part, route.product) : firstValidator(brief, route.product, wholeOf(manifest)), timeoutSeconds: setting.timeoutSeconds, briefDigest: brief.briefDigest, part: part?.number,
    sealedPayload: (part ?? manifest)?.payload, retryProblem: () => platformProblem(testOnly.platform) ?? snapshotProblem(route, brief, manifest),
    testOnlyIdentify: testOnly.identify, testOnlyProcess: testOnly.process };
}

// The calls of a split review, one after another; none is launched after one that failed.
async function callParts(route, brief, parts, payloads) {
  for (const [i, part] of parts.entries()) if ((await firstCall(callInput(route, brief, payloads[i], { ...part, number: i + 1 }))).outcome !== 'answered') break;
  return splitAnswer({ ...splitOf(route.instance, idsOf(route, brief)), brief });
}

// Decision 21: the paths of the sealed manifest whose content is not the frozen one. That the report lists as read each path
// the payload holds whole is the call's validator's check, so an answer settled as answered never lacks one.
function changedEvidence(route, manifest) {
  const now = requiredNow({ instance: route.instance, product: route.product, batch: route.batch }, manifest.required);
  return manifest.required.filter((entry, i) => now[i] !== entry.frozenDigest).map(entry => entry.path);
}
function judgedStream(route, { files, streamed }) {
  const bytes = readFileSync(files.stream);
  need(streamed && bytes.length >= streamed.bytes && bytesDigest(bytes.subarray(0, streamed.bytes)) === streamed.digest, `The event stream of ${route.reviewer}'s call is not the one the kit judged when it settled the call; nothing was recorded`);
  return { file: files.stream, bytes: streamed.bytes, digest: streamed.digest };
}
// The transcript of a merged answer: one sealed file that names each call's tickets and judged stream.
export function partsTranscript(file, body) {
  const bytes = Buffer.from(JSON.stringify({ ...body, digest: digest(body) }, null, 2) + '\n');
  writeFileSync(`${file}.tmp`, bytes); renameSync(`${file}.tmp`, file);
  return { file, bytes: bytes.length, digest: bytesDigest(bytes) };
}
// The judged first answer, recorded as the brief's provisional verdict with the stream bytes the adapter judged as its
// transcript. The brief on disk must be the one claimed and called with.
function recordAnswer(route, brief, claim, answer) {
  return lockedIn(route.instance, () => {
    const context = inReview({ teamRoot: route.teamRoot, instanceRoot: route.instanceRoot, reviewer: route.reviewer });
    need(context.state === 'briefed' && context.brief?.attempt === brief.attempt, `${route.reviewer}'s brief ${brief.attempt} is no longer the one to judge; nothing was recorded`);
    const named = [['the claim', claim.briefDigest], ...(answer.parts ? [] : [['the recorded call', callOf(route.instance, idsOf(route, brief), 'first')?.briefDigest]])].filter(([, value]) => value !== context.brief.briefDigest);
    need(context.brief.runId === route.batch.runId && !named.length, `${named.map(([who]) => who).join(' and ')} name another brief digest than ${route.reviewer}'s brief ${brief.attempt} of run ${route.batch.runId} (${context.brief.briefDigest}); nothing was recorded`);
    need(claim.manifest, `${route.reviewer}'s brief ${brief.attempt} has no sealed manifest; nothing was recorded`);
    const moved = [...new Set([...changedSince(route.product, context.brief), ...changedEvidence(route, claim.manifest)])];
    const mask = maskFor({ productRoot: route.product, teamRoot: route.instance });
    need(!moved.length, `${moved.slice(0, 5).map(path => plain(mask(path))).join(', ')} changed since the brief; the review would not judge what is committed. Restore it, then run review-brief again`);
    const streams = (answer.parts ?? [answer]).map(part => judgedStream(route, part)), ids = idsOf(route, brief);
    const transcript = answer.parts ? partsTranscript(reviewPaths({ instance: route.instance, ...ids }).parts, { schemaVersion: 1, stage: 'external-parts', ...ids, briefDigest: brief.briefDigest,
      parts: streams.map((stream, i) => ({ part: i + 1, tickets: claim.manifest.parts[i].tickets, stream })) }) : streams[0];
    const derived = derive(answer.message, context.brief, route.reviewer, route.product, 2);
    return { verdict: record(context, route.reviewer, { refusals: derived.refusals, tickets: derived.tickets, provider: 'codex',
      transcript, reportDigest: digest(answer.message) }) };
  });
}
const afterCall = (route, brief, claim, result) => result.outcome === 'answered' ? recordAnswer(route, brief, claim, result)
  : fallBack(route, brief, claim, failureReason(result.failure, result.detail));

// What a claim left when the command that made it ended: nothing is launched again but a retry still due.
async function complete(route, brief, claim) {
  if (claim.route === 'internal') return internalBrief(route, brief, claim.reason);
  const split = splitOf(route.instance, idsOf(route, brief));
  if (split ? !split.calls.some(Boolean) : !callOf(route.instance, idsOf(route, brief), 'first'))
    return fallBack(route, brief, claim, contextReason(CODES.UNCERTAIN, 'the kit stopped after the claim and before the call was launched; nothing was sent'));
  if (!split) return afterCall(route, brief, claim, await firstCall(callInput(route, brief)));
  const due = retryDueIn(split, brief);
  if (due) await firstCall(callInput(route, brief, undefined, { ...split.parts[due.number - 1], number: due.number }));
  return afterCall(route, brief, claim, splitAnswer({ ...splitOf(route.instance, idsOf(route, brief)), brief }));
}
// Decision 18: a split review whose calls were launched and whose saved answers do not all stand is a failed external review: a kill
// between two calls is a timeout, as one during a call. Settled before any brief is routed, so that the next one, of whatever
// reviewer, is internal; no call is launched for it. A retry still due is left to its reviewer's route when it can complete the review.
function settleSplit(context) {
  const { instance, batch } = context;
  for (const reviewer of SPLIT_ROLES) for (const brief of briefsOf(instance, reviewer, batch.runId)) {
    const route = { ...context, reviewer }, ids = idsOf(route, brief), claim = currentClaim(instance, ids, brief.briefDigest), recorded = claim?.route === 'external' ? splitOf(instance, ids) : null;
    const judged = verdictsOf(instance, batch.runId).some(entry => entry.reviewer === reviewer && entry.briefAttempt === brief.attempt);
    const due = recorded && retryDueIn(recorded, brief);
    if (!recorded || !(judged || recorded.calls.some(Boolean)) || (due && !due.problem)) continue;
    if (due) dropRetry(instance, { ...ids, part: due.number }, due.problem);
    const answer = splitAnswer({ ...splitOf(instance, ids), brief });
    if (answer.outcome === 'answered') continue;
    const detail = judged ? `the review was judged, and its saved calls no longer give that answer: ${answer.cause}` : answer.detail;
    claimInternal(route, brief, failureReason(answer.failure, detail), { supersedes: claim.seq, failure: answer.later === 'internal' ? answer.failure : null });
  }
}

// Decision 18: a call of any reviewer that no claim accounts for is the batch's timeout, whichever reviewer is routed first.
function settleLost({ instance, batch }) {
  for (const reviewer of batch.review.reviewers) for (const attempt of unclaimedCalls(instance, { runId: batch.runId, reviewer })) failBatch(instance, { runId: batch.runId, reviewer, attempt }, 'timeout');
}

// The snapshot and the checked payload, or the reason the review stays internal; nothing is sent here.
function payloadOf(route, brief, made) {
  const paths = reviewPaths({ instance: route.instance, ...idsOf(route, brief), base: route.testOnly.base });
  const known = { productRoot: route.product, teamRoot: route.instance, scratch: paths.place };
  let snapshot, input;
  try { snapshot = makeSnapshot({ productRoot: route.product, teamRoot: route.instance, dir: paths.snapshot }); }
  catch (error) { return { reason: contextReason(CODES.UNCERTAIN, `the snapshot could not be made: ${causeOf(error, maskFor(known))}`) }; }
  const mask = maskFor({ ...known, snapshot });
  try { input = payloadInput(made, { instance: route.instance, snapshot, setting: route.setting }); }
  catch (error) { return { reason: contextReason(CODES.REQUIRED_UNDELIVERABLE, `the evidence could not be read: ${causeOf(error, mask)}`) }; }
  const changed = made.tickets.filter(ticket => ticket.resume && bytesDigest(Buffer.from(input.tickets.find(item => item.id === ticket.id).resume.patch, 'utf8')) !== ticket.resume.digest);
  if (changed.length) return { reason: contextReason(CODES.CONTENT_CHANGED, `the held patch of ${changed.map(ticket => mask(ticket.id)).join(', ')} changed since the batch froze it`) };
  const payload = externalPayload(input);
  if (payload.route === 'external') return { payload };
  const said = reasons => reasons.map(item => `${item.code}: ${item.detail}`).join('; '), overAlone = payload.reasons.every(item => item.code === CODES.PAYLOAD_OVER_LIMIT);
  if (!overAlone || !SPLIT_ROLES.includes(route.reviewer) || input.tickets.length < 2) return { reason: contextReason(payload.reasons[0].code, said(payload.reasons)) };
  const split = splitPayloads(input);
  return split.parts ? { payload: { manifest: splitManifest(split.parts), parts: split.parts.map(part => part.payload) } }
    : { reason: contextReason(split.reasons[0].code, `${said(payload.reasons)}; the review cannot be split by ticket, since ${mask(split.ticket)} alone cannot be sent: ${said(split.reasons)}`) };
}

// A brief not yet claimed: claimed internal with its reason, or claimed external and sent. `made`: reviewBrief's in-memory
// inputs, absent for a brief an earlier command made.
async function send(route, brief, made) {
  const reason = internalReason(route, brief, made);
  if (reason) { const { failure, ...said } = reason; return claimInternal(route, brief, said, { failure }); }
  const claim = { seq: 1, route: 'external', provider: 'codex', briefDigest: brief.briefDigest, claimedAt: now(), setupBase: setupBase(route.testOnly.base) };
  claimBrief(route.instance, idsOf(route, brief), claim);
  const { payload, reason: kept } = payloadOf(route, brief, made);
  if (kept) return fallBack(route, brief, claim, kept);
  sealManifest(route.instance, idsOf(route, brief), payload.manifest);
  const result = payload.parts ? await callParts(route, brief, payload.manifest.parts, payload.parts) : await firstCall(callInput(route, brief, payload));
  return afterCall(route, brief, { ...claim, manifest: payload.manifest }, result);
}

// The latest brief's claim completed, the latest brief routed for --dispatch, or null when a new brief is due.
async function openClaim(context, dispatch, tickets) {
  const { instance, batch, reviewer } = context, latest = briefsOf(instance, reviewer, batch.runId).at(-1);
  if (!latest) { need(!dispatch, `${reviewer} has no brief to dispatch`); return null; }
  const claim = currentClaim(instance, idsOf(context, latest), latest.briefDigest), judged = verdictsOf(instance, batch.runId).some(entry => entry.reviewer === reviewer && entry.briefAttempt === latest.attempt);
  const open = claim && !judged;
  if (!open && !dispatch) return null;
  need(open || (!claim && !judged), `${reviewer}'s brief ${latest.attempt} was already routed or judged; --dispatch sends only a brief kept unclaimed`);
  const absent = tickets.filter(id => !latest.tickets.some(item => item.id === id));
  need(!absent.length, `${reviewer}'s brief ${latest.attempt} has no verdict yet and does not hold ${absent.map(plain).join(', ')}; a kept brief takes no more tickets. Nothing was launched. Run the command again without ${absent.length > 1 ? 'them' : 'it'}`);
  return open ? complete(context, latest, claim) : send(context, latest, null);
}

const callName = (runId, reviewer, attempt) => `${runId} ${reviewer} attempt ${attempt}`;
// The verdict is recorded before this: whatever stops the entry is said, never thrown.
function externalEntry(instance, call) {
  let wrote;
  try { wrote = underLedger(instance, () => writeExternalEntry({ instanceRoot: instance, review: call })); }
  catch (error) { wrote = { errors: [{ reason: causeOf(error) }] }; }
  return wrote.errors ? `The lifecycle entry of ${call} was not written: ${wrote.errors[0].reason}. The verdict stands. Write the entry with: ${externalCommand(call)}`
    : `The kit wrote lifecycle entry [${wrote.entry}] of ${call}`;
}
// The answers of this reviewer recorded by a command that ended before it wrote their entries.
function finishEntries({ instance, batch, reviewer }) {
  for (const { attempt } of verdictsOf(instance, batch.runId).filter(entry => entry.reviewer === reviewer && entry.provider === 'codex' && !entry.finalizes)) externalEntry(instance, callName(batch.runId, reviewer, attempt));
}
// The entry agents/lifecycle.template.md (Review entries) asks for this call, by the attempt its verdict has or will get: written
// here for an external answer, the PM's to open for an internal one. A brief that launched nothing needs none.
function withEntry({ instance, batch, reviewer }, made) {
  if (made.verdict) return { ...made, entry: externalEntry(instance, callName(batch.runId, reviewer, made.verdict.attempt)) };
  if (!made.prompt) return made;
  const call = callName(batch.runId, reviewer, verdictsOf(instance, batch.runId).filter(entry => entry.reviewer === reviewer).length + 1);
  const { estimate, pointer } = recordedEstimate(batch, reviewer);
  const source = pointer ?? 'The estimate is the one before made for this review';
  return { ...made, entry: `This reviewer call needs a lifecycle entry of its own, with the line "- Review: ${call}"; the kit does not write it. ${source}. Once reconcile-run.mjs has written the entries of the batch, open it with: node kit/scripts/lifecycle-entry.mjs open --instance <instance-root> --role ${reviewer} --name "<display name>" --brief "<scope>" --method none --estimate ${estimate ?? '<tokens>'} --sub-decisions <n> --review "${call}"` };
}

export async function routeBrief({ teamRoot, instanceRoot, reviewer, tickets = [], dispatch = false, testOnly = {} }) {
  let instance = null, opened = null;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); opened = openBatch(teamRoot, instanceRoot); } catch { /* reviewBrief says why */ }
  const batch = opened?.batch ?? null;
  const setting = instance && batch ? settingOf(batch, testOnly) : null;
  if (!setting) return dispatch ? refuse(new Refusal('--dispatch sends a brief kept unclaimed by the external reviewer\'s routing, which is off for this batch: review-brief prints every brief to dispatch')) : reviewBrief({ teamRoot, instanceRoot, reviewer, tickets, opened });
  const context = { teamRoot, instanceRoot, instance, batch, reviewer, setting, testOnly, product: batch.productRoot };
  try {
    return withEntry(context, await leased(context, async () => {
      const boundary = readBoundary(instance);
      need(boundary?.runId === batch.runId && stateOf(boundary) === 'review', 'No batch is in review in this team');
      // Decision 18: no call runs while the lease is held, so a recorded call with no result was stopped. Settled first, its
      // failure decides every route below.
      settleStopped(instance, batch.runId);
      settleLost(context);
      settleSplit(context);
      finishEntries(context);
      const open = await openClaim(context, dispatch, tickets);
      if (open) return open;
      const made = reviewBrief({ teamRoot, instanceRoot, reviewer, tickets, routed: true, pathDiffs: true, leaseHeld: true, opened });
      if (made.errors) return made;
      if (made.notice) return { notice: made.notice, unclaimed: `Nothing launched: ${reviewer}'s brief ${made.record.attempt} is kept unclaimed. Brief again with: rw-batch.mjs review-brief --reviewer ${reviewer} --instance <instance-root>, or send it as it stands with: rw-batch.mjs review-brief --reviewer ${reviewer} --instance <instance-root> --dispatch` };
      return send(context, made.record, made.made);
    }));
  } catch (error) { return refuse(error); }
}
const refuse = error => ({ errors: [{ code: 'REVIEW_REFUSED', field: 'review', reason: error instanceof Refusal ? causeOf(error) : `The review could not be routed: ${causeOf(error)}` }] });
