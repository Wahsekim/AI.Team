// What each reviewer spent per upheld finding: the kit's sealed review records -> one ReviewCall per reviewer call -> one
// YieldRow per reviewer and kind of review (shapes in model.mjs). Pure: the caller reads. Contract: docs/dashboard.md, "Reviewer table".
import { UNAVAILABLE } from '../router-worker/external-call-shapes.mjs'
import { decisionOf } from '../router-worker/scan-decisions.mjs'
import { PLANNED, leftOf } from '../router-worker/review-periodic-parts.mjs'

const KINDS = ['batch', 'periodic', 'outside', 'scan']
const KIND_OF_LINE = { 'periodic-review': 'periodic', 'outside-review': 'outside', 'scan-review': 'scan' }
// No record says what became of a finding of these reviews, whatever its colour.
const UNTRACKED = ['periodic', 'outside']
const FATE = { 'accepted-by-author': 'upheld', withdrawn: 'cleared', lowered: 'cleared', escalated: 'pending' }
const FATE_OF_CANDIDATE = { queued: 'upheld', rejected: 'cleared', shelved: 'cleared' }

const sum = (list, of) => list.reduce((total, entry) => total + of(entry), 0)
const how = (findings, fate) => findings.filter(entry => entry === fate).length

function batchFindings(entry) {
  const tickets = entry?.tickets ?? []
  return {
    findings: tickets.flatMap(item => (item.findings ? item.findings.map(finding => FATE[finding.result] ?? 'pending') : item.verdict === 'rejected' ? ['upheld'] : [])),
    // The kit adds each lowered finding to the ticket's low count; here it stays the finding it was raised as.
    low: sum(tickets, item => (item.findings ? item.low - item.findings.filter(finding => finding.result === 'lowered').length : Number(item.item === 'AMBER'))),
  }
}

function externalTokens(calls) {
  const counts = calls.flatMap(call => [call.usage?.input ?? UNAVAILABLE, call.usage?.output ?? UNAVAILABLE])
  return counts.length && counts.every(Number.isSafeInteger) ? sum(counts, count => count) : null
}

// A call counted with a later attempt has no tokens of its own, as long as that attempt was measured.
function settledTokens(reviews, row) {
  if (row?.countedWith === undefined) return row?.spentTokens ?? null
  const last = reviews.find(review => review.reviewer === row.reviewer && review.attempt === row.countedWith)
  return Number.isSafeInteger(last?.spentTokens) ? 0 : null
}

function batchCalls({ entries, settlement }) {
  const outside = Array.isArray(settlement?.external?.calls) ? settlement.external.calls : []
  const ownOf = (reviewer, attempt) => outside.filter(call => call?.reviewer === reviewer && call.attempt === attempt)
  const judged = entries.filter(entry => !entry.finalizes)
  const calls = judged.map(entry => {
    const external = entry.provider === 'codex', row = settlement?.reviews?.find(review => review.reviewer === entry.reviewer && review.attempt === entry.attempt)
    const final = entries.find(other => other.finalizes && other.reviewer === entry.reviewer && other.attempt === entry.attempt)
    return {
      reviewer: entry.reviewer, kind: 'batch', external, outcome: entry.outcome,
      tokens: external ? externalTokens(ownOf(entry.reviewer, entry.briefAttempt)) : settledTokens(settlement?.reviews, row),
      ...batchFindings(final ?? entry),
    }
  })
  const answered = call => judged.some(entry => entry.provider === 'codex' && entry.reviewer === call.reviewer && entry.briefAttempt === call.attempt)
  // The calls of one split review are one review.
  const failed = outside.filter(call => call?.call === 'first' && !answered(call)), reviewOf = call => `${call.reviewer} ${call.attempt}`
  const unanswered = [...Map.groupBy(failed, reviewOf).values()].map(([call]) => (
    { reviewer: call.reviewer, kind: 'batch', external: true, outcome: 'not-obtained', tokens: externalTokens(ownOf(call.reviewer, call.attempt)), findings: [], low: 0 }))
  return [...calls, ...unanswered]
}

const rowKey = ({ reviewer, kind, external }) => `${KINDS.indexOf(kind)} ${reviewer} ${Number(external)}`

// `calls`: those of one transcript in time order, where `tokens` is the whole usage of the transcript so far -> the tokens each call added.
function addedTokens(calls) {
  const added = []
  let counted = 0, open = []
  for (const call of calls) {
    open.push(call)
    // A transcript only grows, so a reading below an earlier one is no measurement.
    if (!Number.isSafeInteger(call.tokens) || call.tokens < counted) continue
    // A reading holds every call since the last one, and no record splits it between rows.
    const oneRow = open.every(other => rowKey(other) === rowKey(call)), spent = call.tokens - counted
    added.push(...open.map(other => (oneRow ? (other === call ? spent : 0) : null)))
    counted = call.tokens
    open = []
  }
  return [...added, ...open.map(() => null)]
}

function lineCall(line, decided) {
  const kind = KIND_OF_LINE[line.stage]
  const findings = kind === 'scan'
    ? (line.candidates ?? []).map(({ id }) => (decided ? FATE_OF_CANDIDATE[decisionOf(decided, line.id, id)?.outcome] ?? 'pending' : 'not-recorded'))
    : line.findings.filter(finding => finding.verdict !== 'AMBER').map(() => 'not-recorded')
  return { reviewer: line.reviewer, kind, external: false, outcome: line.outcome, tokens: line.tokens, plan: line.part?.plan, findings, low: line.findings.filter(finding => finding.verdict === 'AMBER').length }
}

function rowOf(calls) {
  const { reviewer, kind, external } = calls[0], measured = calls.filter(call => call.tokens !== null), findings = calls.flatMap(call => call.findings)
  const tokens = measured.length ? sum(measured, call => call.tokens) : null, upheld = findings.includes('not-recorded') || (UNTRACKED.includes(kind) && calls.some(call => call.low)) ? null : how(findings, 'upheld')
  return {
    reviewer, kind, external, calls: calls.length, notObtained: calls.filter(call => call.outcome === 'not-obtained').length,
    tokens, unmeasured: calls.length - measured.length, raised: findings.length, low: sum(calls, call => call.low), upheld, pending: how(findings, 'pending'),
    perUpheld: tokens !== null && upheld ? Math.round(tokens / upheld) : null,
  }
}

function betweenCalls(lines, decided) {
  // A line with no brief (nothing to review, not triggered) dispatched no reviewer.
  const dispatched = lines.filter(line => line.briefAttempt !== null)
  // One transcript can be in several ledgers, so file order is not time order; lines with the same or no `at` keep it.
  const inTime = dispatched.toSorted((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))
  // A line with no transcript shares its reading with no other line.
  return [...Map.groupBy(inTime, line => line.transcript?.file ?? line).values()].flatMap(shared => {
    const read = shared.map(line => lineCall(line, decided)), added = addedTokens(read)
    return read.map((call, i) => ({ ...call, tokens: added[i] }))
  })
}

// `runs`: { entries, settlement } of each business run; `lines`: those of the reviews between batches; `decided`: the PM's
// decisions on scan candidates (decisionsOf), or null when they cannot be read.
export function yieldRows({ runs, lines, decided }) {
  const groups = Map.groupBy([...runs.flatMap(batchCalls), ...betweenCalls(lines, decided)], rowKey)
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => rowOf(group))
}

// The total of each periodic review made in parts, whose calls the rows above count one by one.
export function reviewsInParts(lines) {
  const calls = betweenCalls(lines, null)
  return lines.filter(line => line.outcome === PLANNED).map(plan => {
    const own = calls.filter(call => call.plan === plan.digest), measured = own.filter(call => call.tokens !== null)
    return { id: plan.id, reviewer: plan.reviewer, parts: plan.parts.length, left: leftOf(lines, plan).length, calls: own.length, failed: own.filter(call => call.outcome !== 'accepted').length,
      tokens: measured.length ? sum(measured, call => call.tokens) : null, unmeasured: own.length - measured.length }
  })
}
