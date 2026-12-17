import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { openBatch, Refusal } from './batch-close.mjs';
import { inReview, lockedIn } from './review-judge.mjs';
import { keptOf, firstOf, completeOpen } from './review-dialogue.mjs';
import { objectReview } from './review-objection.mjs';
import { finish, addedOf, acceptedOf } from './review-answer.mjs';
import { leased } from './review-route.mjs';
import { routedSetting } from './external-setting.mjs';
import { setupPaths, readPin } from './external-setup.mjs';
import { reviewPaths, claimsOf, callOf } from './external-call-state.mjs';
import { readSnapshot } from './external-snapshot.mjs';
import { objectionPayload } from './external-payload.mjs';
import { secondSchema, secondValidator } from './external-report.mjs';
import { continueCall } from './codex-calls.mjs';

// ADR 0012 decisions 8 to 10 and 22: the second answer of a review whose first answer came from the external reviewer.
// review --object continues the first call's thread once, under the command lease, with the kit's checked objection
// message, and settles the call; review with no transcript judges what was settled. Nothing else continues the thread,
// and no internal reviewer answers in its place. `testOnly` is for tests alone, as routeBrief takes it.
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const reasonOf = error => error instanceof Refusal ? error.message : `${error?.code ?? error?.message}`;
const JUDGE = reviewer => `rw-batch.mjs review --reviewer ${reviewer} --instance <instance-root>`;
// Decision 12's words for why a second answer is unavailable, by the continuation's failed condition.
const UNAVAILABLE = { call: 'not obtained', 'final-message': 'invalid' };
const NOT_LAUNCHED = 'not obtained: no continuation was launched for the objection; nothing was sent';

// The review's batch and key when its sealed first answer came from the external reviewer, otherwise null.
function externalOf({ teamRoot, instanceRoot, reviewer }) {
  try {
    const instance = instanceOf(resolve(teamRoot), instanceRoot), { batch } = openBatch(teamRoot, instanceRoot);
    const first = firstOf(keptOf(instance, batch.runId), reviewer);
    return first?.provider === 'codex' ? { instance, batch, ids: { runId: batch.runId, reviewer, attempt: first.briefAttempt } } : null;
  } catch { return null; }
}
export const externalReview = options => externalOf(options) !== null;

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
const streamOf = path => {
  try { const bytes = readFileSync(path); return { answerTranscript: { file: path, bytes: bytes.length, digest: bytesDigest(bytes) } }; } catch { return {}; }
};

// Decision 10 at once: the objected review finalized with every contested finding escalated, under the judging claim.
const unavailable = (instance, options, how) => lockedIn(instance, () => {
  const context = inReview(options), done = completeOpen({ ...context, reviewer: options.reviewer });
  return done ?? (need(context.state === 'objected', `${options.reviewer}'s review has no objection waiting for its second answer`), finish(context, options.reviewer, 'no-second-answer', how));
});

// The checked objection message sent on the first call's thread, or why nothing is sent.
async function continued({ instance, batch, ids, options, objection, objected, testOnly }) {
  const context = waiting(options), setting = settingOf(batch, testOnly), paths = reviewPaths({ instance, ...ids }), claim = claimsOf(instance, ids).at(-1);
  if (!setting) return { reason: 'the external reviewer\'s frozen setting is off' };
  if (claim?.route !== 'external' || !claim.manifest) return { reason: 'the review has no external claim with a sealed payload' };
  let snapshot;
  try { snapshot = readSnapshot({ dir: paths.snapshot, productRoot: batch.productRoot, teamRoot: instance }); } catch (error) { return { reason: `the snapshot cannot be read (${error.code ?? error.message})` }; }
  if (snapshot.digest !== claim.manifest.snapshot.digest) return { reason: 'the snapshot changed since the first answer' };
  const quotedPaths = objection.contested.flatMap(entry => entry.evidence.filter(piece => typeof piece.path === 'string').map(piece => piece.path));
  const payload = objectionPayload({ message: objected.message, quotedPaths, snapshot, productRoot: batch.productRoot, teamRoot: instance,
    env: context.brief.verificationEnv ?? {}, maxPromptBytes: setting.maxPromptBytes, scanner: null, scratch: paths.root });
  if (payload.route !== 'external') return { reason: payload.reasons.map(item => `${item.code}: ${item.detail}`).join('; ') };
  return { result: await continueCall({ instance, ...ids, home: setupPaths(instance, testOnly.base).home, pin: readPin(instance, testOnly.base).pin, payload, schema: secondSchema,
    validate: validatorOf(context, ids.reviewer), timeoutSeconds: setting.timeoutSeconds, testOnlyIdentify: testOnly.identify, testOnlyProcess: testOnly.process }) };
}

// review --object: objectReview's result alone unless the first answer was external; then the second call is settled, or
// the review is finalized at once when nothing can be sent.
export async function objectExternal({ teamRoot, instanceRoot, reviewer, objection, testOnly = {} }) {
  const objected = objectReview({ teamRoot, instanceRoot, reviewer, objection }), external = objected.errors ? null : externalOf({ teamRoot, instanceRoot, reviewer });
  if (!external) return objected;
  const { instance, batch, ids } = external, options = { teamRoot, instanceRoot, reviewer };
  const next = `The objection went to the external reviewer's thread; nothing is sent by hand. Judge its second answer with: ${JUDGE(reviewer)} [--accept <id> ...], where --accept takes a HIGH finding first raised in that answer`;
  try {
    return await leased({ instance, product: batch.productRoot }, async () => {
      const sent = await continued({ instance, batch, ids, options, objection, objected, testOnly });
      if (sent.result) return { ...objected, second: { outcome: sent.result.outcome, ...(sent.result.detail ? { detail: sent.result.detail } : {}) }, next };
      const verdict = unavailable(instance, options, { unavailable: `not obtained: ${sent.reason}` });
      return { ...objected, second: { outcome: 'not-obtained', detail: sent.reason }, verdict, next: verdict.next };
    });
  } catch (error) { return { ...objected, second: { outcome: 'not-launched', detail: reasonOf(error) }, next }; }
}

// review with no transcript: the settled continuation judged once. A recorded call never settled is settled as stopped by
// continueCall, which launches nothing for a recorded call; with no recorded call, none was launched.
export async function judgeExternalSecond({ teamRoot, instanceRoot, reviewer, accept = [] }) {
  const options = { teamRoot, instanceRoot, reviewer }, external = externalOf(options);
  try {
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
        return finish(now, reviewer, 'second-answer', { answers: result.message.answers, added, accept: accepted, ...streamOf(paths.second.stream) });
      });
    });
  } catch (error) { return { errors: [{ code: 'REVIEW_REFUSED', field: 'review', reason: error instanceof Refusal ? error.message : `The second answer could not be judged: ${reasonOf(error)}` }] }; }
}
