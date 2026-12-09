// What an open engine batch has done so far, before return.json exists.
// The engine runs the plan in order, one worker then its checker per round,
// so a worker call after a checker call (or the first one) starts a round. A
// check-only ticket's round has its checker alone: its first checker call
// starts it. Once a checker has run, a checker call before the next worker call
// may be either checker's, so a call that would start a check-only ticket's
// round and is not its first checker call stops the rounds, marked unsure.

const LOG_SOURCE = '.claude/rw-write-boundary.log.jsonl (approx. from tool activity)'

export function roundsFromLog(log, plan, window) {
  const role = new Map(plan.flatMap(p => [[p.agentType, 'exec'], [p.verifierAgentType, 'check']]).filter(([type]) => type))
  const calls = log.filter(l => role.has(l.agentType) && l.at >= window.from && l.at <= window.to).sort((a, b) => a.at.localeCompare(b.at))
  const rounds = []
  for (const call of calls) {
    const duty = role.get(call.agentType), cur = rounds.at(-1), checkOnly = plan[rounds.length]?.checkOnly === true
    if (checkOnly && (cur ? cur.check : duty === 'exec')) { if (cur) cur.unsure = true; else rounds.push({ exec: null, check: null, unsure: true }); break }
    if (duty === 'exec' && (!cur || cur.check)) rounds.push({ exec: { from: call.at, to: call.at }, check: null })
    else if (duty === 'check' && checkOnly && !cur) rounds.push({ exec: null, check: { from: call.at, to: call.at } })
    else if (cur) cur[duty] = { from: cur[duty]?.from ?? call.at, to: call.at }
  }
  return rounds
}

// Round i is plan[i] only when no ticket can be attempted twice; with retries a
// worker run may be a second attempt, so no ticket is named.
export function liveProgress(rounds, plan, maxAttempts) {
  if (maxAttempts !== 1 || !rounds.length || rounds.at(-1).unsure) return null
  const n = Math.min(rounds.length, plan.length), cur = rounds[n - 1]
  return {
    activeId: plan[n - 1].ticket,
    step: cur.check ? 'check' : 'exec',
    windows: new Map(plan.slice(0, n).map((p, i) => [p.ticket, rounds[i]])),
    source: LOG_SOURCE,
  }
}

// Agents of this batch, read from the engine's labels: "<ticket> · <title> ·
// Build|Verify" and "guardian · <runId> · Audit". Labels and wrappers repeat
// across batches and a not-metered settlement lists no agent, so only an agent
// started inside the batch's window is its own.
const DUTY = { Build: 'exec', Verify: 'check', Audit: 'guard' }

export function runningTokens(split, batch, window) {
  if (!split?.rows) return null
  const plan = batch.args?.plan ?? []
  const wrappers = new Set([...plan.flatMap(p => [p.agentType, p.verifierAgentType]), batch.args?.guardianAgentType].filter(Boolean))
  const ids = new Set(batch.tickets.map(t => t.id))
  const from = Date.parse(window.from), to = Date.parse(window.to)
  const byTicket = new Map()
  let total = 0, agents = 0
  for (const row of split.rows.values()) {
    const started = Date.parse(row.startedAt)
    if (!wrappers.has(row.agentType) || !(started >= from && started <= to)) continue
    const parts = String(row.description ?? '').split(' · '), duty = DUTY[parts.at(-1)]
    const ticket = duty === 'guard' ? null : parts[0]
    if (!duty || (duty === 'guard' ? parts[1] !== batch.runId : !ids.has(ticket))) continue
    total += row.harnessEq
    agents += 1
    if (!ticket) continue
    const prev = byTicket.get(ticket) ?? {}
    byTicket.set(ticket, { ...prev, [duty]: (prev[duty] ?? 0) + row.harnessEq })
  }
  return { total, agents, byTicket }
}
