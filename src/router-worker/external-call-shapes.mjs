// ADR 0012 decisions 18, 22 and 23: what one external call gives its caller. A first call is `answered` or `internal`; a
// continuation is `answered` or `unaccepted`, and decision 10, its consequence, is the caller's.

// One class per row of the decision 18 table a call can reach, with that row's "later external calls in the batch".
export const FAILURES = Object.freeze({
  executable: Object.freeze({ row: 'Executable missing or unusable', later: 'internal' }),
  authentication: Object.freeze({ row: 'Authentication missing, expired or refused', later: 'internal' }),
  provider: Object.freeze({ row: 'Usage limit or provider error', later: 'internal' }),
  timeout: Object.freeze({ row: 'Timeout reached or process stalls', later: 'internal' }),
  'final-message': Object.freeze({ row: 'Final message missing, malformed, incomplete or refused under ADR 0011 decision 13', later: 'internal' }),
  'not-checked': Object.freeze({ row: 'Report complete and well formed, every rule of a ticket not checked (ADR 0011 decision 13)', later: 'unchanged' }),
  context: Object.freeze({ row: 'Payload over `maxPromptBytes`, context refused, evidence not deliverable (decision 21)', later: 'unchanged' }),
});

// The acceptance conditions of decision 22 a second answer can fail. Whether its final message passes decision 8 is the
// caller's judgment; `final-message` here means there is none to judge.
export const CONDITIONS = Object.freeze({
  claim: 'the claim file in the configuration home was already held',
  store: 'the thread\'s rollout is not the one sealed after the first call, or did not grow from its sealed bytes',
  permissions: 'the thread\'s rollout records other permissions than the kit set, or not all of them',
  thread: 'the second stream does not name the first call\'s thread',
  turns: 'the second stream does not hold exactly one turn',
  'final-message': 'the second final message is missing, is not JSON, or fails the caller\'s validation',
  call: 'the second call failed',
});

// Decision 23: usage per call in the provider's own unit, each count a number or UNAVAILABLE, never zero for unknown.
// `turn.completed` reports the thread's totals: a continuation's own usage is the difference from the first call's.
export const UNAVAILABLE = 'unavailable';
const FIELDS = Object.freeze({ input: 'input_tokens', cachedInput: 'cached_input_tokens', cacheWriteInput: 'cache_write_input_tokens', output: 'output_tokens', reasoningOutput: 'reasoning_output_tokens' });
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : UNAVAILABLE);
const since = (total, before) => (total === UNAVAILABLE || before === UNAVAILABLE || total < before ? UNAVAILABLE : total - before);
// The CLI reports zeros when it got no usage notification: a zero input total is no measurement. The raw totals stay.
const unmeasured = totals => totals?.input === 0;
export function usageOf(raw, baseline = null) {
  const cumulative = Object.fromEntries(Object.entries(FIELDS).map(([name, field]) => [name, raw ? count(raw[field]) : UNAVAILABLE]));
  const unknown = unmeasured(cumulative) || unmeasured(baseline);
  const own = Object.fromEntries(Object.keys(FIELDS).map(name => [name, unknown ? UNAVAILABLE : baseline ? since(cumulative[name], baseline[name] ?? UNAVAILABLE) : cumulative[name]]));
  return Object.freeze({ unit: 'codex-tokens', ...own, cumulative: Object.freeze(cumulative) });
}
export const NO_USAGE = usageOf(null);
export const USAGE_COUNTS = Object.freeze(Object.keys(FIELDS));
// The usage of a call the kit refused before launching it: known to be zero, unlike one whose usage was not read.
export const NOTHING_SPENT = Object.freeze({ ...NO_USAGE, ...Object.fromEntries(USAGE_COUNTS.map(name => [name, 0])) });
// The usage of a review made in several calls: a count is unavailable when it is in any of them.
export const summedUsage = usages => Object.freeze({ unit: NO_USAGE.unit, ...Object.fromEntries(USAGE_COUNTS.map(name => [name, usages.some(usage => count(usage?.[name]) === UNAVAILABLE) ? UNAVAILABLE : usages.reduce((total, usage) => total + usage[name], 0)])) });

// `streamed`: the length and digest of the stream bytes the adapter judged, for the verdict's transcript.
export const answered = ({ session, usage, message, files, streamed }) => Object.freeze({ outcome: 'answered', session, usage, message, files, ...(streamed ? { streamed } : {}) });
export const internal = (failure, detail, usage = NO_USAGE) => Object.freeze({ outcome: 'internal', failure, later: FAILURES[failure].later, detail, usage });
// What a caller's validator said of a final message: null when it passes, else the words for the refusal.
export const refusalOf = valid => valid === true ? null : typeof valid === 'string' ? valid : 'the final message does not pass the caller\'s validation';
// A first call's validator may also name the failure class itself.
export function refusedFirst(valid, usage) {
  if (valid?.failure) return internal(valid.failure, valid.detail, usage);
  const refusal = refusalOf(valid);
  return refusal === null ? null : internal('final-message', refusal, usage);
}
// Note of 2026-12-30 on decision 18: a retry that fails, for any class, leaves the first call's failure, with both reasons.
export const retriedInVain = (first, retry) => internal(first.failure, `${first.detail}; its one retry failed too (${retry.failure}): ${retry.detail}`, retry.usage);
// Each launch a recorded first call stands for, in order: the failed one its retry replaced, then itself.
export const launchesOf = call => call?.retryOf ? [call.retryOf, call] : [call];
export const unaccepted = (condition, detail, { failure, usage = NO_USAGE } = {}) =>
  Object.freeze({ outcome: 'unaccepted', condition, ...(failure ? { failure } : {}), detail: `${CONDITIONS[condition]}: ${detail}`, usage });
// Decision 12's words for why a continuation gives no second answer, by its failed condition.
const NOT_OBTAINED = { call: 'not obtained', 'final-message': 'invalid' };
export const unobtained = ({ condition, detail }) => `${NOT_OBTAINED[condition] ?? 'continuation refused'}: ${detail}`;
// What a recorded call the kit stopped before settling it gives, by kind; only a stopped first call is the batch's failure.
export const STOPPED = Object.freeze({
  first: Object.freeze({ result: internal('timeout', 'the kit stopped before the call was settled; its output is not judged'), failure: 'timeout' }),
  second: Object.freeze({ result: unaccepted('call', 'the kit stopped before the call was settled; its answer is not obtained', { failure: 'timeout' }), failure: null }),
});
