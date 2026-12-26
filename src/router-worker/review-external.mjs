import { readFileSync, existsSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { plain, BATCH_FILE } from './batch-files.mjs';
import { openBatch, Refusal } from './batch-record.mjs';
import { causeOf } from './kit-error.mjs';
import { inReview, lockedIn, changedSince } from './review-judge.mjs';
import { ACCEPTS, keptOf, keepUnsent, firstOf, completeOpen } from './review-dialogue.mjs';
import { objectReview } from './review-objection.mjs';
import { finish, addedOf, acceptedOf, openIn, shownAnswers } from './review-answer.mjs';
import { leased, partsTranscript } from './review-route.mjs';
import { firstProblem, splitSecond } from './review-split.mjs';
import { routedSetting, platformProblem } from './external-setting.mjs';
import { setupPaths, readPin } from './external-setup.mjs';
import { reviewPaths, currentClaim, callOf, settleCall, earlierResult, splitOf } from './external-call-state.mjs';
import { unaccepted, unobtained, NOTHING_SPENT } from './external-call-shapes.mjs';
import { requiredNow } from './external-inputs.mjs';
import { readSnapshot } from './external-snapshot.mjs';
import { objectionPayload, sealedLeftOut, maskFor } from './external-payload.mjs';
import { secondSchema, secondValidator, partSecondValidator } from './external-report.mjs';
import { continueCall } from './codex-calls.mjs';

// ADR 0012 decisions 8 to 10 and 22: the second answer of a review whose first answer came from the external reviewer.
// review --object records the objection and continues the first call's thread once with the kit's checked message, under
// one command lease, and settles the call; review with no transcript judges what was settled. Nothing else continues the
// thread, and no internal reviewer answers in its place. A split review is the same per call: each thread with a contested
// finding is continued once with its own findings, and the answers are judged as one. `testOnly` is for tests alone, as routeBrief takes it.
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const JUDGE = reviewer => `rw-batch.mjs review --reviewer ${reviewer} --instance <instance-root>`;
const NOT_LAUNCHED = 'not obtained: no continuation was launched for the objection; nothing was sent';
const LOST = 'the claim that names the calls of the split review is lost or superseded, so what they left is not judged and nothing more is sent';
const SHARED = 'another call of the split review names the same session as this one, so neither thread is continued';
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// The review's batch and key when its sealed first answer came from the external reviewer, null when it did not or no batch
// is open; a batch or review record that cannot be read or trusted throws.
function externalOf({ teamRoot, instanceRoot, reviewer }) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch { /* openBatch refuses the layout in its own words */ }
  if (instance && !existsSync(join(instance, BATCH_FILE))) return null;
  const { batch } = openBatch(teamRoot, instanceRoot), first = firstOf(keptOf(instance, batch.runId), reviewer);
  return first?.provider === 'codex' ? { instance, batch, first, ids: { runId: batch.runId, reviewer, attempt: first.briefAttempt } } : null;
}
// Told by the verdict's own transcript, which stays when the claim that holds the manifest is lost.
const isSplit = ({ instance, ids, first }) => basename(first.transcript.file) === basename(reviewPaths({ instance, ...ids }).parts);
// The parts and recorded calls of a split review, or null when its external claim is no longer the current one.
function splitNow({ instance, ids, first }) {
  const claim = currentClaim(instance, ids, first.briefDigest);
  return claim?.route === 'external' && claim.manifest ? splitOf(instance, ids) : null;
}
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
function unchanged({ instance, batch, ids }, brief, calls) {
  need(brief?.runId === batch.runId && brief.attempt === ids.attempt, `${ids.reviewer}'s brief on disk is not brief ${ids.attempt} of run ${batch.runId}, which the second call answers; nothing was recorded`);
  const claim = currentClaim(instance, ids, brief.briefDigest);
  need(calls.every(call => call?.briefDigest === brief.briefDigest), `the recorded second call names another brief digest than ${ids.reviewer}'s brief ${ids.attempt} (${brief.briefDigest}); nothing was recorded`);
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

// The settled second answer as finalTickets takes it, for the PM to read before it judges.
function heard(external, options, { reason, missing, results }) {
  if (reason) return { unavailable: `not obtained: ${reason}`, ...(missing ? { missing } : {}) };
  const { kept, brief } = inReview(options), split = isSplit(external) ? splitNow(external) : null;
  if (split) return splitSecond({ split, brief, first: external.first, record: kept.reviews[options.reviewer] });
  if (isSplit(external)) return { unavailable: `not obtained: ${LOST}` };
  const [{ result }] = results;
  return result.outcome === 'answered' ? { answers: result.message.answers, added: addedOf(result.message, brief) } : { unavailable: unobtained(result) };
}

// The objections whose continuation was entered; only continueCall launches.
const continuing = new WeakSet();
// Each checked objection message sent on its first call's thread, or why nothing is sent. `messages`: { part, contested, message }
// for each thread, with no part for a review made in one call; `split`: splitNow's, for a split review.
async function continued({ external, split, options, objection, objected, messages, testOnly }) {
  const { instance, batch, ids, first } = external, context = waiting(options), setting = settingOf(batch, testOnly), paths = reviewPaths({ instance, ...ids, base: testOnly.base });
  if (!setting) return { reason: 'the external reviewer\'s frozen setting is off' };
  const off = platformProblem(testOnly.platform);
  if (off) return { reason: off };
  if (isSplit(external) && !split) return { reason: LOST };
  const claim = currentClaim(instance, ids, context.brief.briefDigest);
  if (claim?.route !== 'external' || !claim.manifest) return { reason: 'the review has no external claim with a sealed payload' };
  const stale = split && firstProblem({ split, brief: context.brief, first });
  if (stale) return { reason: `the first answer no longer stands: ${stale}` };
  const leftOut = sealedLeftOut(claim.manifest);
  if (!leftOut) return { reason: 'the sealed manifest does not match its seal, or its list of paths left out is missing or does not match its count' };
  const mask = maskFor({ productRoot: batch.productRoot, teamRoot: instance, scratch: paths.place });
  let snapshot;
  try { snapshot = readSnapshot({ dir: paths.snapshot, productRoot: batch.productRoot, teamRoot: instance, leftOut, unheld: claim.manifest.unheld ?? null }); } catch (error) { return { reason: `the snapshot cannot be read (${causeOf(error, mask)})` }; }
  if (snapshot.digest !== claim.manifest.snapshot.digest) return { reason: 'the snapshot changed since the first answer' };
  const payloadOf = ({ message, contested }) => {
    const quotedPaths = objection.contested.filter(entry => contested.some(id => same(id, entry.id))).flatMap(entry => entry.evidence.filter(piece => typeof piece.path === 'string').map(piece => piece.path));
    const payload = objectionPayload({ message, quotedPaths, snapshot, productRoot: batch.productRoot, teamRoot: instance, maxPromptBytes: setting.maxPromptBytes });
    return payload.route === 'external' ? { payload } : { refusal: payload.reasons.map(item => `${item.code}: ${item.detail}`).join('; ') };
  };
  const threads = messages.map(item => ({ ...item, ...payloadOf(item) }));
  if (threads.every(item => item.refusal)) return { reason: [...new Set(threads.map(item => item.refusal))].join('; '), missing: Object.fromEntries(threads.flatMap(item => item.contested.map(id => [id, `not obtained: ${item.refusal}`]))) };
  const sessionOf = part => split.calls[part - 1].result.session, shared = part => split?.calls.some((_, i) => i + 1 !== part && same(sessionOf(i + 1), sessionOf(part)));
  // Recorded before any launch, so that a kill during another call leaves the reason.
  const notSent = new Map([...threads.filter(item => shared(item.part)).map(item => [item.part, unaccepted('store', SHARED, { usage: NOTHING_SPENT })]), ...threads.filter(item => item.refusal).map(item => [item.part, unaccepted('call', item.refusal, { usage: NOTHING_SPENT })])]);
  for (const [part, result] of notSent) settleCall(instance, { ...ids, part }, 'second', { result });
  continuing.add(objected);
  const results = [];
  for (const { part, payload, ...item } of threads) {
    const validate = split ? partSecondValidator(item, { ...context.kept.reviews[ids.reviewer], brief: context.brief }) : validatorOf(context, ids.reviewer);
    results.push({ part, result: notSent.get(part) ?? await continueCall({ instance, ...ids, part, base: testOnly.base, briefDigest: context.brief.briefDigest, home: setupPaths(instance, testOnly.base).home, pin: readPin(instance, testOnly.base).pin, payload, schema: secondSchema,
      validate, timeoutSeconds: setting.timeoutSeconds, testOnlyIdentify: testOnly.identify, testOnlyProcess: testOnly.process }) });
  }
  return { results };
}
// What review --object says of the settled continuations.
function secondSaid(results, split) {
  const answered = results.filter(({ result }) => result.outcome === 'answered').length;
  const detail = results.filter(({ result }) => result.detail).map(({ part, result }) => split ? `call ${part} of ${split.parts.length}: ${result.detail}` : result.detail).join('; ');
  return { outcome: answered && answered < results.length ? 'partly-answered' : results[0].result.outcome, ...(detail ? { detail } : {}) };
}

// review --object: objectReview's result alone unless the first answer was external; then the objection, the second call and
// its settlement, or the reason nothing could be sent kept with the review, all under one lease. Judging is left to the PM.
export async function objectExternal({ teamRoot, instanceRoot, reviewer, objection, testOnly = {} }) {
  const options = { teamRoot, instanceRoot, reviewer };
  let external, split = null;
  try { external = externalOf(options); } catch (error) { return refused(error, 'The objection could not be recorded'); }
  if (!external) return objectReview({ ...options, objection });
  const { instance, batch, ids } = external;
  const next = `The objection went to the external reviewer's thread; nothing is sent by hand. Judge its second answer with: ${JUDGE(reviewer)}. A HIGH finding of it you do not accept goes to the owner`;
  const notLaunched = `The objection is recorded and nothing was sent to the external reviewer. Judge with: ${JUDGE(reviewer)} [--accept <id> ...], which escalates each contested finding you do not accept as not obtained`;
  const unsettled = `The objection is recorded and may have reached the external reviewer, since the kit failed after it started the continuation. Judge with: ${JUDGE(reviewer)} [--accept <id> ...]${ACCEPTS}`;
  const refusedBefore = `The objection is recorded and nothing was sent to the external reviewer, since the kit refused the continuation before it started it. Judge with: ${JUDGE(reviewer)}, which escalates each contested finding you do not accept`;
  // continueCall records the launch with its start before the spawn; a refusal before it settles a call with no start.
  // Once it was entered, a recorded start, or a state that cannot be read, may have been sent.
  const launched = () => { try { return (split ? splitOf(instance, ids).seconds : [callOf(instance, ids, 'second')]).some(call => call?.startedAt !== undefined); } catch { return true; } };
  try {
    return await leased({ instance, product: batch.productRoot }, async () => {
      split = isSplit(external) ? splitNow(external) : null;
      const { parts, ...objected } = objectReview({ ...options, objection, leaseHeld: true, parts: split?.parts });
      if (objected.errors) return objected;
      try {
        const sent = await continued({ external, split, options, objection, objected, messages: parts ?? [{ contested: objected.contested, message: objected.message }], testOnly });
        const how = heard(external, options, sent), answers = shownAnswers(objected.contested, how), open = [...openIn(objected.contested, how), ...(how.added ?? []).map(finding => finding.id)];
        const accepting = open.length ? `. To accept a finding, which rejects its ticket, name it: ${JUDGE(reviewer)} ${open.map(id => `--accept ${id}`).join(' ')}` : '';
        if (sent.results) return { ...objected, second: { ...secondSaid(sent.results, split), answers }, next: (launched() ? next : refusedBefore) + accepting };
        lockedIn(instance, () => keepUnsent(instance, waiting(options).kept, reviewer, how));
        return { ...objected, second: { outcome: 'not-obtained', detail: sent.reason, answers }, next: refusedBefore + accepting };
      } catch (error) {
        const reached = continuing.has(objected) && launched();
        return { ...objected, second: { outcome: reached ? 'unsettled' : 'not-launched', detail: causeOf(error) }, next: reached ? unsettled : notLaunched };
      }
    });
  } catch (error) { return refused(error, 'The objection could not be recorded'); }
}

// The settled continuations of a split review, judged once as one second answer. One stopped by a kill is settled as stopped, one
// never launched stays so, and nothing is launched.
const judgeSplit = (external, options, accept) => lockedIn(external.instance, () => {
  const { instance, batch, ids, first } = external, { reviewer } = options, now = inReview(options), done = completeOpen({ ...now, reviewer });
  if (done) return done;
  need(now.state === 'objected', `${reviewer}'s review has no objection waiting for its second answer`);
  const { unsent } = now.kept.reviews[reviewer], split = unsent ? null : splitNow(external);
  if (!split) return finish(now, reviewer, 'no-second-answer', { ...(unsent ?? { unavailable: `not obtained: ${LOST}` }), accept });
  split.seconds.forEach((earlier, i) => { if (earlier) earlierResult({ instance, ids: { ...ids, part: i + 1 }, kind: 'second', earlier }); });
  const { parts, answers, added, missing } = splitSecond({ split, brief: now.brief, first, record: now.kept.reviews[reviewer] });
  acceptedOf(accept, now.kept.reviews[reviewer].objection.contested, { answers, added, missing });
  const answered = parts.filter(item => !item.why);
  if (answered.length) unchanged(external, now.brief, answered.map(item => split.seconds[item.part - 1]));
  const index = parts.map(({ part, tickets, contested, why, result }) => {
    const { answerTranscript: stream } = why ? streamOf(reviewPaths({ instance, ...ids, part }).second.stream) : judgedStream(reviewer, result);
    return { part, tickets, findings: contested, ...(stream ? { stream } : {}) };
  });
  const answerTranscript = index.some(item => item.stream) ? partsTranscript(reviewPaths({ instance, ...ids }).secondParts, { schemaVersion: 1, stage: 'external-second-parts', ...ids, briefDigest: now.brief.briefDigest, parts: index }) : undefined;
  return finish(now, reviewer, answered.length ? 'second-answer' : 'no-second-answer', { answers, added, accept, missing, ...(answerTranscript ? { answerTranscript } : {}) });
});

// review with no transcript: the settled continuation judged once. A recorded call never settled is settled as stopped by
// continueCall, which launches nothing for a recorded call; with no recorded call, none was launched.
export async function judgeExternalSecond({ teamRoot, instanceRoot, reviewer, accept = [] }) {
  const options = { teamRoot, instanceRoot, reviewer };
  try {
    const external = externalOf(options);
    need(external, `${reviewer}'s review has no external second answer to judge; review takes --transcript, --agent or --no-answer`);
    const { instance, batch, ids } = external, paths = reviewPaths({ instance, ...ids });
    return await leased({ instance, product: batch.productRoot }, async () => {
      if (isSplit(external)) return judgeSplit(external, options, accept);
      const context = inReview(options), open = context.state === 'objected' && !context.kept.reviews[reviewer].intent;
      const result = open && callOf(instance, ids, 'second')
        ? await continueCall({ instance, ...ids, home: setupPaths(instance).home, schema: secondSchema, validate: validatorOf(context, reviewer) }) : null;
      return lockedIn(instance, () => {
        const now = inReview(options), done = completeOpen({ ...now, reviewer });
        if (done) return done;
        need(now.state === 'objected', `${reviewer}'s review has no objection waiting for its second answer`);
        if (!result) return finish(now, reviewer, 'no-second-answer', { unavailable: NOT_LAUNCHED, ...now.kept.reviews[reviewer].unsent, accept });
        if (result.outcome !== 'answered') return finish(now, reviewer, 'no-second-answer', { unavailable: unobtained(result), accept, ...streamOf(paths.second.stream) });
        unchanged(external, now.brief, [callOf(instance, ids, 'second')]);
        return finish(now, reviewer, 'second-answer', { answers: result.message.answers, added: addedOf(result.message, now.brief), accept, ...judgedStream(reviewer, result) });
      });
    });
  } catch (error) { return refused(error, 'The second answer could not be judged'); }
}
