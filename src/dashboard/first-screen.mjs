// The dashboard's first screen: five figures over a team's archived business runs, each with a baseline, a current value and
// a trend. Pure: the caller reads the archive, the findings record and the to-dos. Contract: docs/dashboard.md, "First screen".
import { measuresOf } from '../router-worker/measures.mjs'
import { WINDOW, historyOf } from '../router-worker/signals.mjs'

const REASONS_SHOWN = 3
const round = value => Math.round(value * 100) / 100
const known = value => ({ value })
const unknown = reason => ({ value: null, reason })
const fromMeasure = measure => (measure.value === null ? unknown(measure.reason) : known(measure.value))

// One period: its business runs, their measures, and the times that bound it, from when its first run opened (`until` null for the current one).
function period(archive, history, since, until) {
  const ids = new Set(history.map(run => run.runId))
  return { runs: history.length, since, until, measures: measuresOf(archive.filter(run => ids.has(run.runId))).measures }
}
const within = ({ since, until }, time) => time >= since && (until === null || time < until)

const tokens = ({ measures }) => {
  const delivery = fromMeasure(measures.deliveryTokensPerCommittedTicket)
  const scale = { calls: fromMeasure(measures.callsPerCommittedTicket), output: fromMeasure(measures.outputTokensPerCommittedTicket), cacheRead: fromMeasure(measures.cacheReadTokensPerCommittedTicket) }
  return { ...delivery, scale }
}

const firstPass = ({ measures }) => {
  const rate = fromMeasure(measures.firstPassRate)
  const reasons = Object.entries(measures.notFirstPassReasons.value).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, REASONS_SHOWN).map(([reason, tickets]) => ({ reason, tickets }))
  return rate.value === null ? rate : { ...rate, reasons }
}

const systemShare = (side, { findings }) => {
  if (findings.problem) return unknown(findings.problem)
  const items = findings.items.filter(item => within(side, item.recordedAt)), system = items.filter(item => item.foundBy === 'system').length
  return items.length ? { value: round(system / items.length), system, total: items.length } : unknown('no finding recorded in the period')
}

const exceptions = ({ measures, runs }) => {
  const { withException, withoutException } = measures.unverifiedCommitRuns
  const counted = (value, of, reason) => (of ? { value, of } : unknown(reason))
  const unverified = counted(withException.value + withoutException.value, withException.denominator, 'no business run of the period has a commit record')
  const notMetered = counted(measures.notMeteredRuns.value, measures.notMeteredRuns.denominator, 'no business run of the period has a settlement')
  // Each count over the runs whose record is known: a run with a damaged record is not a run without an exception.
  const value = unverified.value === null || notMetered.value === null ? null : round(unverified.value / unverified.of + notMetered.value / notMetered.of)
  return { value, runs, unverified, notMetered }
}

const todos = (side, { todos: record }) => {
  if (record.problem) return unknown(record.problem)
  const untimed = record.items.find(item => typeof item.askedAt !== 'string' || Number.isNaN(Date.parse(item.askedAt)))
  if (untimed) return unknown(`to-do ${untimed.id} records no time it was raised`)
  const raised = record.items.filter(item => within(side, item.askedAt)).length
  return { value: round(raised / side.runs), raised, runs: side.runs }
}

// Which direction is better is fixed per figure.
const FIGURES = [
  { id: 'tokens', better: 'lower', side: tokens },
  { id: 'firstPass', better: 'higher', side: firstPass },
  { id: 'systemShare', better: 'higher', side: systemShare },
  { id: 'exceptions', better: 'lower', side: exceptions },
  { id: 'todos', better: 'lower', side: todos },
]

function trendOf(better, baseline, current) {
  if (baseline?.value == null || current.value === null) return null
  if (baseline.value === current.value) return 'same'
  return (current.value < baseline.value) === (better === 'lower') ? 'better' : 'worse'
}

// `findings`, `todos`: { items } as read, or { problem } when the record cannot be read.
export function firstScreen({ archive, findings, todos: todoRecord }) {
  const history = historyOf(archive)
  if (!history.length) return { periods: null, figures: [] }
  const window = history.slice(-WINDOW), earlier = history.slice(0, -WINDOW), boundary = window[0].batch.openedAt
  const current = period(archive, window, boundary, null), baseline = earlier.length ? period(archive, earlier, earlier[0].batch.openedAt, boundary) : null
  const inputs = { findings, todos: todoRecord }
  const figures = FIGURES.map(({ id, better, side }) => {
    const now = side(current, inputs), before = baseline && side(baseline, inputs)
    return { id, better, baseline: before, current: now, trend: trendOf(better, before, now), ...(id === 'systemShare' ? { pending: pendingOf(findings) } : {}) }
  })
  return { periods: { baseline: baseline && { runs: baseline.runs }, current: { runs: current.runs, from: window[0].runId, openedAt: boundary } }, figures }
}

const pendingOf = findings => (findings.problem ? null : findings.items.filter(item => item.foundBy === 'owner' && item.detection === null).length)
