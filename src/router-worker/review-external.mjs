import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { plain, BATCH_FILE } from './batch-files.mjs';
import { openBatch, Refusal } from './batch-record.mjs';
import { causeOf } from './kit-error.mjs';
import { inReview, lockedIn, changedSince } from './review-judge.mjs';
import { keptOf, firstOf, completeOpen } from './review-dialogue.mjs';
import { objectReview } from './review-objection.mjs';
import { finish, addedOf, acceptedOf } from './review-answer.mjs';
import { leased } from './review-route.mjs';
import { SPLIT_ROLES, splitContest } from './review-split.mjs';
import { routedSetting, platformProblem } from './external-setting.mjs';
import { setupPaths, readPin } from './external-setup.mjs';
import { reviewPaths, claimsOf, currentClaim, callOf } from './external-call-state.mjs';
import { requiredNow } from './external-inputs.mjs';
import { readSnapshot } from './external-snapshot.mjs';
import { objectionPayload, sealedLeftOut, maskFor } from './external-payload.mjs';
import { secondSchema, secondValidator } from './external-report.mjs';
import { continueCall } from './codex-calls.mjs';

// ADR 0012 decisions 8 to 10 and 22: the second answer of a review whose first answer came from the external reviewer.
// review --object records the objection and continues the first call's thread once with the kit's checked message, under
// one command lease, and settles the call; review with no transcript judges what was settled. Nothing else continues the
// thread, and no internal reviewer answers in its place. `testOnly` is for tests alone, as routeBrief takes it.
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const JUDGE = reviewer => `rw-batch.mjs review --reviewer ${reviewer} --instance <instance-root>`;
// Decision 12's words for why a second answer is unavailable, by the continuation's failed condition.
const UNAVAILABLE = { call: 'not obtained', 'final-message': 'invalid' };
const NOT_LAUNCHED = 'not obtained: no continuation was launched for the objection; nothing was sent';

// The review's batch and key when its sealed first answer came from the external reviewer, null when it did not or no batch
// is open; a batch or review record that cannot be read or trusted throws.
function externalOf({ teamRoot, instanceRoot, reviewer }) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch { /* openBatch refuses the layout in its own words */ }
  if (instance && !existsSync(join(instance, BATCH_FILE))) return null;
  const { batch } = openBatch(teamRoot, instanceRoot), first = firstOf(keptOf(instance, batch.runId), reviewer);
  return first?.provider === 'codex' ? { instance, batch, ids: { runId: batch.runId, reviewer, attempt: first.briefAttempt } } : null;
}
const isSplit = ({ instance, ids }) => SPLIT_ROLES.includes(ids.reviewer) && claimsOf(instance, ids).at(-1)?.manifest?.parts !== undefined;
// A record that cannot be read is the external path's to report: judging names it.
export const externalReview = options => { try { return externalOf(options) !== null; } catch { return true; } };
const refused = (error, what) => ({ errors: [{ code: 'REVIEW_REFUSED', field: 'review', reason: error instanceof Refusal ? causeOf(error) : `${what}: ${causeOf(error)}` }] });

const settingOf = (batch, testOnly) => {
  if (!testOnly.setting) return routedSetting(batch.externalReviewer);
  return testOnly.setting.enabled === true && testOnly.setting.released === true ? testOnly.setting : null;
};
const waiting = options => {
  const context = inReview(options);
  need(context.state === 'objected' && !context.kept.reviews[options.reviewer].intent, `${options.reviewer}'s review has no objection waiting for its second answer`);
  return context;
};
const validatorOf = (context, reviewer) => {
  const { objection, seal } = context.kept.reviews[reviewer];
  return secondValidator({ reviewer, objection, seal, brief: context.brief });
};
// Decision 21 for the second answer, as for the first: the brief on disk is the one the claim and the recorded second call
// name, and every path of the sealed manifest still holds its frozen content; otherwise nothing is recorded.
function unchanged({ instance, batch, ids }, brief) {
  need(brief?.runId === batch.runId && brief.attempt === ids.attempt, `${ids.reviewer}'s brief on disk is not brief ${ids.attempt} of run ${batch.runId}, which the second call answers; nothing was recorded`);
  const claim = currentClaim(instance, ids, brief.briefDigest);
  need(callOf(instance, ids, 'second')?.briefDigest === brief.briefDigest, `the recorded second call names another brief digest than ${ids.reviewer}'s brief ${ids.attempt} (${brief.briefDigest}); nothing was recorded`);
  need(claim?.route === 'external' && claim.manifest, `${ids.reviewer}'s brief ${ids.attempt} has no external claim with a sealed manifest; nothing was recorded`);
  const now = requiredNow({ instance, product: batch.productRoot, batch }, claim.manifest.required);
  const moved = [...new Set([...changedSince(batch.productRoot, brief), ...claim.manifest.required.filter((entry, i) => now[i] !== entry.frozenDigest).map(entry => entry.path)])];
  const mask = maskFor({ productRoot: batch.productRoot, teamRoot: instance });
  need(!moved.length, `${moved.slice(0, 5).map(path => plain(mask(path))).join(', ')} changed since the brief; the second answer would not be judged on what was sent. Restore it, then judge again`);
}
// The stream bytes the adapter judged when it settled the call, which must still begin the file.
function judgedStream(reviewer, answer) {
  const { streamed } = answer, bytes = readFileSync(answer.files.stream);
  need(streamed && bytes.length >= streamed.bytes && bytesDigest(bytes.subarray(0, streamed.bytes)) === streamed.digest, `The event stream of ${reviewer}'s second call is not the one the kit judged when it settled the call; nothing was recorded`);
  return { answerTranscript: { file: answer.files.stream, bytes: streamed.bytes, digest: streamed.digest } };
}
const streamOf = path => {
  try { const bytes = readFileSync(path); return { answerTranscript: { file: path, bytes: bytes.length, digest: bytesDigest(bytes) } }; } catch { return {}; }
};

// Decision 10 at once: the objected review finalized with every contested finding escalated, under the judging claim.
const unavailable = (instance, options, how) => lockedIn(instance, () => {
  const context = inReview(options), done = completeOpen({ ...context, reviewer: options.reviewer });
  return done ?? (need(context.state === 'objected', `${options.reviewer}'s review has no objection waiting for its second answer`), finish(context, options.reviewer, 'no-second-answer', how));
});

// The objections whose continuation was entered; only continueCall launches.
const continuing = new WeakSet();
// The checked objection message sent on the first call's thread, or why nothing is sent.
async function continued({ instance, batch, ids, options, objection, objected, testOnly }) {
  const context = waiting(options), setting = settingOf(batch, testOnly), paths = reviewPaths({ instance, ...ids, base: testOnly.base }), claim = currentClaim(instance, ids, context.brief.briefDigest);
  if (!setting) return { reason: 'the external reviewer\'s frozen setting is off' };
  const off = platformProblem(testOnly.platform);
  if (off) return { reason: off };
  if (claim?.route !== 'external' || !claim.manifest) return { reason: 'the review has no external claim with a sealed payload' };
  const leftOut = sealedLeftOut(claim.manifest);
  if (!leftOut) return { reason: 'the sealed manifest does not match its seal, or its list of paths left out is missing or does not match its count' };
  const mask = maskFor({ productRoot: batch.productRoot, teamRoot: instance, scratch: paths.place });
  let snapshot;
  try { snapshot = readSnapshot({ dir: paths.snapshot, productRoot: batch.productRoot, teamRoot: instance, leftOut, unheld: claim.manifest.unheld ?? null }); } catch (error) { return { reason: `the snapshot cannot be read (${causeOf(error, mask)})` }; }
  if (snapshot.digest !== claim.manifest.snapshot.digest) return { reason: 'the snapshot changed since the first answer' };
  const quotedPaths = objection.contested.flatMap(entry => entry.evidence.filter(piece => typeof piece.path === 'string').map(piece => piece.path));
  const payload = objectionPayload({ message: objected.message, quotedPaths, snapshot, productRoot: batch.productRoot, teamRoot: instance,
    maxPromptBytes: setting.maxPromptBytes });
  if (payload.route !== 'external') return { reason: payload.reasons.map(item => `${item.code}: ${item.detail}`).join('; ') };
  continuing.add(objected);
  return { result: await continueCall({ instance, ...ids, base: testOnly.base, briefDigest: context.brief.briefDigest, home: setupPaths(instance, testOnly.base).home, pin: readPin(instance, testOnly.base).pin, payload, schema: secondSchema,
    validate: validatorOf(context, ids.reviewer), timeoutSeconds: setting.timeoutSeconds, testOnlyIdentify: testOnly.identify, testOnlyProcess: testOnly.process }) };
}

// review --object: objectReview's result alone unless the first answer was external; then the objection, the second call and
// its settlement, or the review finalized at once when nothing can be sent, all under one lease.
export async function objectExternal({ teamRoot, instanceRoot, reviewer, objection, testOnly = {} }) {
  const options = { teamRoot, instanceRoot, reviewer };
  let external, split;
  try { external = externalOf(options); split = external !== null && isSplit(external); } catch (error) { return refused(error, 'The objection could not be recorded'); }
  if (!external) return objectReview({ ...options, objection });
  if (split) return refused(new Refusal(splitContest(reviewer)));
  const { instance, batch, ids } = external;
  const next = `The objection went to the external reviewer's thread; nothing is sent by hand. Judge its second answer with: ${JUDGE(reviewer)} [--accept <id> ...], where --accept takes a HIGH finding first raised in that answer`;
  const notLaunched = `The objection is recorded and nothing was sent to the external reviewer. Judge with: ${JUDGE(reviewer)}, which escalates each contested finding as not obtained`;
  const unsettled = `The objection is recorded and may have reached the external reviewer, since the kit failed after it started the continuation. Judge with: ${JUDGE(reviewer)}`;
  const refusedBefore = `The objection is recorded and nothing was sent to the external reviewer, since the kit refused the continuation before it started it. Judge with: ${JUDGE(reviewer)}, which escalates each contested finding`;
  // continueCall records the launch with its start before the spawn; a refusal before it settles a call with no start.
  // Once it was entered, a recorded start, or a state that cannot be read, may have been sent.
  const launched = () => { try { return callOf(instance, ids, 'second')?.startedAt !== undefined; } catch { return true; } };
  try {
    return await leased({ instance, product: batch.productRoot }, async () => {
      const objected = objectReview({ ...options, objection, leaseHeld: true });
      if (objected.errors) return objected;
      try {
        const sent = await continued({ instance, batch, ids, options, objection, objected, testOnly });
        if (sent.result) return { ...objected, second: { outcome: sent.result.outcome, ...(sent.result.detail ? { detail: sent.result.detail } : {}) }, next: launched() ? next : refusedBefore };
        const verdict = unavailable(instance, options, { unavailable: `not obtained: ${sent.reason}` });
        return { ...objected, second: { outcome: 'not-obtained', detail: sent.reason }, verdict, next: verdict.next };
      } catch (error) {
        const reached = continuing.has(objected) && launched();
        return { ...objected, second: { outcome: reached ? 'unsettled' : 'not-launched', detail: causeOf(error) }, next: reached ? unsettled : notLaunched };
      }
    });
  } catch (error) { return refused(error, 'The objection could not be recorded'); }
}

// review with no transcript: the settled continuation judged once. A recorded call never settled is settled as stopped by
// continueCall, which launches nothing for a recorded call; with no recorded call, none was launched.
export async function judgeExternalSecond({ teamRoot, instanceRoot, reviewer, accept = [] }) {
  const options = { teamRoot, instanceRoot, reviewer };
  try {
    const external = externalOf(options);
    need(external, `${reviewer}'s review has no external second answer to judge; review takes --transcript, --agent or --no-answer`);
    const { instance, batch, ids } = external, paths = reviewPaths({ instance, ...ids });
    return await leased({ instance, product: batch.productRoot }, async () => {
      const context = inReview(options), open = context.state === 'objected' && !context.kept.reviews[reviewer].intent;
      const result = open && callOf(instance, ids, 'second')
        ? await continueCall({ instance, ...ids, home: setupPaths(instance).home, schema: secondSchema, validate: validatorOf(context, reviewer) }) : null;
      return lockedIn(instance, () => {
        const now = inReview(options), done = completeOpen({ ...now, reviewer });
        if (done) return done;
        need(now.state === 'objected', `${reviewer}'s review has no objection waiting for its second answer`);
        const added = result?.outcome === 'answered' ? addedOf(result.message, now.brief) : [], accepted = acceptedOf(accept, added);
        if (!result) return finish(now, reviewer, 'no-second-answer', { unavailable: NOT_LAUNCHED });
        if (result.outcome !== 'answered') return finish(now, reviewer, 'no-second-answer', { unavailable: `${UNAVAILABLE[result.condition] ?? 'continuation refused'}: ${result.detail}`, ...streamOf(paths.second.stream) });
        unchanged(external, now.brief);
        return finish(now, reviewer, 'second-answer', { answers: result.message.answers, added, accept: accepted, ...judgedStream(reviewer, result) });
      });
    });
  } catch (error) { return refused(error, 'The second answer could not be judged'); }
}
