// The dashboard's first screen: five figures over a team's archived business runs, baseline against the last WINDOW runs.
// Synthetic records only: the ids, times and figures below are invented.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firstScreen } from '../src/dashboard/first-screen.mjs'
import { archived, ticketCalls } from './fixtures/router-worker/archive.mjs'

const opened = i => `2026-10-${String(i + 1).padStart(2, '0')}T09:00:00.000Z`
// n business runs, one ticket each; `shape(i)` overrides the arguments of run i.
const runs = (n, shape = () => ({})) => Array.from({ length: n }, (_, i) =>
  archived({ runId: `rw-${String(i).padStart(2, '0')}`, openedAt: opened(i), tickets: [`T-${i}`], calls: ticketCalls(`T-${i}`, 100, 50), ...shape(i) }))
const NONE = { items: [] }
const screen = (archive, { findings = NONE, todos = NONE } = {}) => firstScreen({ archive, findings, todos })
const figure = (result, id) => result.figures.find(entry => entry.id === id)
// Seven runs: rw-00 and rw-01 are the baseline, rw-02 to rw-06 the current window, which opens at opened(2).
const SEVEN = 7

test('the current period is the last five business runs and the baseline every earlier one', () => {
  const result = screen(runs(SEVEN))
  assert.deepEqual(result.periods, { baseline: { runs: 2 }, current: { runs: 5, from: 'rw-02', openedAt: opened(2) } })
  assert.deepEqual(result.figures.map(entry => entry.id), ['tokens', 'firstPass', 'systemShare', 'exceptions', 'todos'])
})

test('with no earlier run there is no baseline and no trend', () => {
  const result = screen(runs(3))
  assert.deepEqual(result.periods, { baseline: null, current: { runs: 3, from: 'rw-00', openedAt: opened(0) } })
  for (const entry of result.figures) {
    assert.equal(entry.baseline, null, entry.id)
    assert.equal(entry.trend, null, entry.id)
  }
  assert.equal(figure(result, 'tokens').current.value, 150)
})

test('an archive without a business run gives no period and no figure', () => {
  assert.deepEqual(screen([]), { periods: null, figures: [] })
})

test('delivery tokens per committed ticket carry their scale, and fewer is better', () => {
  const tokens = figure(screen(runs(SEVEN, i => (i >= 2 ? { calls: ticketCalls(`T-${i}`, 50, 25) } : {}))), 'tokens')
  assert.equal(tokens.baseline.value, 150)
  assert.equal(tokens.current.value, 75)
  assert.equal(tokens.current.scale.calls.value, 2)
  assert.equal(tokens.current.scale.output.value, 18, 'worker, verifier and Guardian output deltas over one ticket')
  assert.equal(tokens.current.scale.cacheRead.value, null)
  assert.match(tokens.current.scale.cacheRead.reason, /cache reads/)
  assert.equal(tokens.trend, 'better')
})

test('tokens are unknown with the measure\'s reason when no run of the period is metered, never zero', () => {
  const tokens = figure(screen(runs(SEVEN, i => (i >= 2 ? { settlement: 'not-metered' } : {}))), 'tokens')
  assert.equal(tokens.current.value, null)
  assert.equal(tokens.current.reason, 'no metered business run with a known commit')
  assert.equal(tokens.baseline.value, 150)
  assert.equal(tokens.trend, null)
})

test('the first-pass rate names the most frequent reasons a ticket did not pass first, and higher is better', () => {
  const second = ticket => ({ ticket, attempts: 2, workerStatus: 'succeeded', verificationStatus: 'passed', workerTokens: 10, verifierTokens: 5, priorAttempts: [] })
  const firstPass = figure(screen(runs(SEVEN, i => (i === 5 || i === 6 ? { results: [second(`T-${i}`)] } : {}))), 'firstPass')
  assert.equal(firstPass.baseline.value, 1)
  assert.equal(firstPass.current.value, 0.6)
  assert.deepEqual(firstPass.current.reasons, [{ reason: 'passed on attempt 2', tickets: 2 }])
  assert.equal(firstPass.trend, 'worse')
})

const finding = (id, foundBy, recordedAt, detection = foundBy === 'system' ? { signal: 'not-metered' } : null) => ({ id, foundBy, recordedAt, detection })

test('the system share splits findings at the time the current window opened, and counts owner findings without a detection', () => {
  const findings = { items: [finding('F-001', 'owner', opened(0)), finding('F-002', 'owner', opened(1), { undetectable: 'only the owner sees it' }),
    finding('F-003', 'system', opened(2)), finding('F-004', 'system', opened(4)), finding('F-005', 'owner', opened(5))] }
  const share = figure(screen(runs(SEVEN), { findings }), 'systemShare')
  assert.deepEqual(share.baseline, { value: 0, system: 0, total: 2 })
  assert.deepEqual(share.current, { value: 0.67, system: 2, total: 3 })
  assert.equal(share.pending, 2)
  assert.equal(share.trend, 'better')
})

test('a period with no finding has an unknown share, not a zero', () => {
  const share = figure(screen(runs(SEVEN), { findings: { items: [finding('F-001', 'owner', opened(0))] } }), 'systemShare')
  assert.equal(share.current.value, null)
  assert.equal(share.current.reason, 'no finding recorded in the period')
  assert.equal(share.trend, null)
})

test('a broken findings record makes only the system share unknown, with the problem as its reason', () => {
  const result = screen(runs(SEVEN), { findings: { problem: 'findings.json is not readable: items[0]: id must be F-<number>' } })
  const share = figure(result, 'systemShare')
  assert.equal(share.current.value, null)
  assert.equal(share.baseline.value, null)
  assert.match(share.current.reason, /findings\.json is not readable/)
  assert.equal(share.pending, null)
  assert.equal(figure(result, 'tokens').current.value, 150)
})

test('exceptions count unverified commits and runs not metered apart, and fewer per run is better', () => {
  const exceptions = figure(screen(runs(SEVEN, i => (i === 3 ? { committedTree: 'not-verified' } : i === 4 ? { settlement: 'not-metered' } : {}))), 'exceptions')
  assert.deepEqual(exceptions.baseline, { value: 0, runs: 2, unverified: { value: 0, of: 2 }, notMetered: { value: 0, of: 2 } })
  assert.deepEqual(exceptions.current, { value: 0.4, runs: 5, unverified: { value: 1, of: 5 }, notMetered: { value: 1, of: 5 } })
  assert.equal(exceptions.trend, 'worse')
})

test('an exception count no record can give is unknown with its reason', () => {
  const exceptions = figure(screen(runs(SEVEN, i => (i >= 2 ? { settlement: null } : {}))), 'exceptions')
  assert.equal(exceptions.current.notMetered.value, null)
  assert.equal(exceptions.current.notMetered.reason, 'no business run of the period has a settlement')
  assert.equal(exceptions.current.unverified.value, 0)
  assert.equal(exceptions.current.value, null)
  assert.equal(exceptions.trend, null)
})

test('an exception count is a share of the runs whose record is known, not of every run of the period', () => {
  const exceptions = figure(screen(runs(SEVEN, i => (i === 2 ? { committedTree: 'not-verified', settlement: 'not-metered' } : i > 2 ? { settlement: null } : {}))), 'exceptions')
  assert.deepEqual(exceptions.current.notMetered, { value: 1, of: 1 })
  assert.deepEqual(exceptions.current.unverified, { value: 1, of: 5 })
  assert.equal(exceptions.current.value, 1.2, 'one of five known commit outcomes, plus one of one known settlement')
})

const BEFORE_ANY_RUN = '2026-09-01T09:00:00.000Z'

test('what was raised or recorded before the first business run is in neither period', () => {
  const result = screen(runs(SEVEN), { todos: { items: [todo(1, BEFORE_ANY_RUN), todo(2, opened(0))] }, findings: { items: [finding('F-001', 'owner', BEFORE_ANY_RUN), finding('F-002', 'system', opened(1))] } })
  assert.deepEqual(figure(result, 'todos').baseline, { value: 0.5, raised: 1, runs: 2 })
  assert.deepEqual(figure(result, 'systemShare').baseline, { value: 1, system: 1, total: 1 })
})

const todo = (id, askedAt) => ({ id, askedAt, doneAt: null })

test('owner to-dos per business run count what was raised in each period, and fewer is better', () => {
  const todos = { items: [todo(1, opened(0)), todo(2, opened(1)), todo(3, opened(1)), todo(4, opened(3))] }
  const perRun = figure(screen(runs(SEVEN), { todos }), 'todos')
  assert.deepEqual(perRun.baseline, { value: 1.5, raised: 3, runs: 2 })
  assert.deepEqual(perRun.current, { value: 0.2, raised: 1, runs: 5 })
  assert.equal(perRun.trend, 'better')
})

test('a to-do without the time it was raised makes the figure unknown, no time is invented', () => {
  const perRun = figure(screen(runs(SEVEN), { todos: { items: [todo(1, opened(0)), { id: 2, doneAt: null }] } }), 'todos')
  assert.equal(perRun.current.value, null)
  assert.equal(perRun.current.reason, 'to-do 2 records no time it was raised')
  assert.equal(perRun.baseline.value, null)
  assert.equal(perRun.trend, null)
})

test('a to-do record that cannot be read makes the figure unknown with the problem', () => {
  const perRun = figure(screen(runs(SEVEN), { todos: { problem: 'owner-todo.json is not readable: no items list' } }), 'todos')
  assert.equal(perRun.current.reason, 'owner-todo.json is not readable: no items list')
  assert.equal(perRun.trend, null)
})

test('equal values on both sides are the same', () => {
  const result = screen(runs(SEVEN))
  assert.equal(figure(result, 'tokens').trend, 'same')
  assert.equal(figure(result, 'firstPass').trend, 'same')
  assert.equal(figure(result, 'exceptions').trend, 'same')
})
