// How often the workers of a batch used the kit's search, from the hook's log lines of its approved calls (write-boundary.md,
// "The call log"). It is recorded and reported, never judged: nothing is held on it.

// One entry per duty and agent that searched; `agentId` is null where the runtime named none.
export function searchesOf(workerCalls, dutyOf) {
  const counts = workerCalls.filter(call => call.decision === 'approve' && typeof call.search === 'string').reduce((seen, call) => {
    const duty = dutyOf(call.agentType), agentId = typeof call.agentId === 'string' ? call.agentId : null, key = JSON.stringify([duty, agentId]);
    return seen.set(key, { duty, agentId, count: (seen.get(key)?.count ?? 0) + 1 });
  }, new Map());
  return [...counts.values()];
}

// For the settlement: each worker call with the searches of its agent. null is not recorded: the close record has no searches,
// or the call has none of its own while a search of its duty names no agent of a settled call and may be this call's.
export function withSearches({ after, calls }) {
  const recorded = Array.isArray(after.hook?.searches) ? after.hook.searches : null;
  const settled = duty => calls.filter(call => call.duty === duty).map(call => call.agentId);
  const stray = duty => recorded.some(entry => entry.duty === duty && !settled(duty).includes(entry.agentId));
  const of = ({ duty, agentId }) => !recorded ? null
    : recorded.find(entry => entry.duty === duty && entry.agentId === agentId)?.count ?? (stray(duty) ? null : 0);
  return calls.map(call => ['exec', 'check'].includes(call.duty) ? { ...call, searches: of(call) } : call);
}
