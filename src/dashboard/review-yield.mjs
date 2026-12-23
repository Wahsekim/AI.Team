// What each reviewer spent per upheld finding: the kit's sealed review records -> one ReviewCall per reviewer call -> one
// YieldRow per reviewer and kind of review (shapes in model.mjs). Pure: the caller reads. Contract: docs/dashboard.md, "Reviewer table".
import { UNAVAILABLE } from '../router-worker/external-call-shapes.mjs'
import { decisionOf } from '../router-worker/scan-decisions.mjs'

const KINDS = ['batch', 'periodic', 'outside', 'scan']
const KIND_OF_LINE = { 'periodic-review': 'periodic', 'outside-review': 'outside', 'scan-review': 'scan' }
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

function batchCalls({ entries, settlement }) {
  const outside = Array.isArray(settlement?.external?.calls) ? settlement.external.calls : []
  const ownOf = (reviewer, attempt) => outside.filter(call => call?.reviewer === reviewer && call.attempt === attempt)
  const judged = entries.filter(entry => !entry.finalizes)
  const calls = judged.map(entry => {
    const external = entry.provider === 'codex', row = settlement?.reviews?.find(review => review.reviewer === entry.reviewer && review.attempt === entry.attempt)
    const final = entries.find(other => other.finalizes && other.reviewer === entry.reviewer && other.attempt === entry.attempt)
    return {
      reviewer: entry.reviewer, kind: 'batch', external, outcome: entry.outcome,
      tokens: external ? externalTokens(ownOf(entry.reviewer, entry.briefAttempt)) : row?.countedWith !== undefined ? 0 : row?.spentTokens ?? null,
      ...batchFindings(final ?? entry),
    }
  })
  const answered = call => judged.some(entry => entry.provider === 'codex' && entry.reviewer === call.reviewer && entry.briefAttempt === call.attempt)
  const unanswered = outside.filter(call => call?.call === 'first' && !answered(call)).map(call => (
    { reviewer: call.reviewer, kind: 'batch', external: true, outcome: 'not-obtained', tokens: externalTokens(ownOf(call.reviewer, call.attempt)), findings: [], low: 0 }))
  return [...calls, ...unanswered]
}

function lineCall(line, decided) {
  const kind = KIND_OF_LINE[line.stage]
  const findings = kind === 'scan'
    ? (line.candidates ?? []).map(({ id }) => (decided ? FATE_OF_CANDIDATE[decisionOf(decided, line.id, id)?.outcome] ?? 'pending' : 'not-recorded'))
    : line.findings.filter(finding => finding.verdict !== 'AMBER').map(() => 'not-recorded')
  return { reviewer: line.reviewer, kind, external: false, outcome: line.outcome, tokens: line.tokens ?? null, findings, low: line.findings.filter(finding => finding.verdict === 'AMBER').length }
}

function rowOf(calls) {
  const { reviewer, kind, external } = calls[0], measured = calls.filter(call => call.tokens !== null), findings = calls.flatMap(call => call.findings)
  const tokens = measured.length ? sum(measured, call => call.tokens) : null, upheld = findings.includes('not-recorded') ? null : how(findings, 'upheld')
  return {
    reviewer, kind, external, calls: calls.length, notObtained: calls.filter(call => call.outcome === 'not-obtained').length,
    tokens, unmeasured: calls.length - measured.length, raised: findings.length, low: sum(calls, call => call.low), upheld, pending: how(findings, 'pending'),
    perUpheld: tokens !== null && upheld ? Math.round(tokens / upheld) : null,
  }
}

// `runs`: { entries, settlement } of each business run; `lines`: those of the reviews between batches; `decided`: the PM's
// decisions on scan candidates (decisionsOf), or null when they cannot be read.
export function yieldRows({ runs, lines, decided }) {
  // A line with no brief (nothing to review, not triggered) dispatched no reviewer.
  const calls = [...runs.flatMap(batchCalls), ...lines.filter(line => line.briefAttempt !== null).map(line => lineCall(line, decided))]
  const groups = Map.groupBy(calls, call => `${KINDS.indexOf(call.kind)} ${call.reviewer} ${Number(call.external)}`)
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => rowOf(group))
}
