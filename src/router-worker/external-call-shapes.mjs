// ADR 0012 decisions 18, 22 and 23: what one external call gives its caller. A first call is `answered` or `internal`; a
// continuation is `answered` or `unaccepted`, and decision 10, its consequence, is the caller's.

// One class per row of the decision 18 table a call can reach, with that row's "later external calls in the batch".
export const FAILURES = Object.freeze({
  executable: Object.freeze({ row: 'Executable missing or unusable', later: 'internal' }),
  authentication: Object.freeze({ row: 'Authentication missing, expired or refused', later: 'internal' }),
  provider: Object.freeze({ row: 'Usage limit or provider error', later: 'internal' }),
  timeout: Object.freeze({ row: 'Timeout reached or process stalls', later: 'internal' }),
  'final-message': Object.freeze({ row: 'Final message missing, malformed, incomplete or refused under ADR 0011 decision 13', later: 'internal' }),
});

// The acceptance conditions of decision 22 a second answer can fail. Whether its final message passes decision 8 is the
// caller's judgment; `final-message` here means there is none to judge.
export const CONDITIONS = Object.freeze({
  claim: 'the claim file in the configuration home was already held',
  store: 'the session store changed after the first call',
  thread: 'the second stream does not name the first call\'s thread',
  turns: 'the second stream does not hold exactly one turn',
  'final-message': 'the second final message is missing or is not JSON',
  call: 'the second call failed',
});

// Decision 23: usage per call in the provider's own unit, each count a number or UNAVAILABLE, never zero for unknown.
export const UNAVAILABLE = 'unavailable';
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : UNAVAILABLE);
export const usageOf = raw => Object.freeze({ unit: 'codex-tokens', input: count(raw?.input_tokens), cachedInput: count(raw?.cached_input_tokens), output: count(raw?.output_tokens) });
export const NO_USAGE = usageOf(null);

export const answered = ({ session, usage, message, files }) => Object.freeze({ outcome: 'answered', session, usage, message, files });
export const internal = (failure, detail, usage = NO_USAGE) => Object.freeze({ outcome: 'internal', failure, later: FAILURES[failure].later, detail, usage });
export const unaccepted = (condition, detail, { failure, usage = NO_USAGE } = {}) =>
  Object.freeze({ outcome: 'unaccepted', condition, ...(failure ? { failure } : {}), detail: `${CONDITIONS[condition]}: ${detail}`, usage });
