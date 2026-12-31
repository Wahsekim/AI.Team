// The dashboard's reviewer table: what each reviewer and kind of review spent per upheld finding.
// Synthetic records only: the ids, times and figures below are invented.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { appendFileSync, cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { collect } from '../src/dashboard/collect.mjs'
import { render } from '../src/dashboard/render.mjs'
import { archived, seal, ticketCalls, writeArchive } from './fixtures/router-worker/archive.mjs'

const FIXTURE = fileURLToPath(new URL('./fixtures/dashboard/rw-instance', import.meta.url))
const OPTS = { now: new Date('2026-11-24T18:00:00Z'), timezone: 'UTC' }

function instance() {
  const dir = mkdtempSync(join(tmpdir(), 'dashboard-yield-'))
  cpSync(FIXTURE, dir, { recursive: true })
  return dir
}
const file = reviewer => `/transcripts/agent-${reviewer}.jsonl`
const verdict = (reviewer, attempt, outcome, more = {}) => ({ schemaVersion: 1, stage: 'review-verdict', reviewer, attempt, briefAttempt: attempt, outcome,
  transcript: { file: file(`${reviewer}-${attempt}`) }, tickets: [], judgedAt: '2026-10-01T10:00:00.000Z', ...more })
const item = (id, results = [], low = 0) => ({ id, verdict: 'passed', item: 'GREEN', fails: [], low, findings: results.map((result, i) => ({ id: `X-${id}-${i + 1}`, ticket: id, ...(result ? { result } : {}) })) })
// A first answer and the entry that finalizes it, as the kit appends them.
const reviewed = (reviewer, attempt, tickets, more = {}) => [
  verdict(reviewer, attempt, 'accepted', { provisional: true, ...more, tickets: tickets.map(entry => ({ ...entry, findings: entry.findings.map(({ result, ...finding }) => finding) })) }),
  verdict(reviewer, attempt, 'accepted', { finalizes: 'resolve', tickets }),
]
const metered = (reviewer, attempt, spentTokens, more = {}) => ({ reviewer, attempt, transcript: file(`${reviewer}-${attempt}`), spentTokens, ...more })

let day = 0
function addRun(inst, runId, { entries, reviewCalls = [], external, tickets = ['T-1'], ...shape }) {
  const run = archived({ runId, openedAt: `2026-10-${String(++day).padStart(2, '0')}T09:00:00.000Z`, tickets, calls: ticketCalls(tickets[0], 100, 50), reviewCalls, ...shape })
  if (external) { const { digest, ...body } = run.records.settlement.value; run.records.settlement.value = seal({ ...body, external }) }
  writeArchive(inst, [run])
  if (entries) writeFileSync(join(inst, 'batches', runId, 'reviews.json'), JSON.stringify({ schemaVersion: 1, runId, entries: entries.map(entry => seal({ ...entry, runId })) }))
}
function addLine(inst, name, stage, line) {
  mkdirSync(join(inst, 'reviews'), { recursive: true })
  appendFileSync(join(inst, 'reviews', `${name}.jsonl`), `${JSON.stringify(seal({ schemaVersion: 1, stage, id: `${name}-1`, attempt: 1, briefAttempt: 1, at: '2026-10-20T09:00:00.000Z', counted: [], findings: [], tokens: null, ...line }))}\n`)
}
const rowsOf = inst => collect(inst, OPTS).reviewYield.rows
const row = (reviewer, kind, figures) => ({ reviewer, kind, external: false, calls: 1, notObtained: 0, tokens: null, unmeasured: 0, raised: 0, low: 0, upheld: 0, pending: 0, perUpheld: null, ...figures })
const page = inst => render(collect(inst, OPTS))
const tableOf = html => /<div class="review-yield">[^]*?<\/table>[^]*?<\/div><\/div>/.exec(html)?.[0] ?? ''
const cellsOf = html => [...tableOf(html).matchAll(/<tr data-yield[^>]*>([^]*?)<\/tr>/g)].map(match => [...match[1].matchAll(/<t[hd][^>]*>([^]*?)<\/t[hd]>/g)].map(cell => cell[1].replace(/<[^>]+>/g, '')))

test('a batch reviewer counts every call and token, and only the findings the PM accepted as upheld', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('security', 1, 40000), metered('security', 2, 60000), metered('code', 1, 30000)], entries: [
    verdict('security', 1, 'refused'),
    ...reviewed('security', 2, [item('T-1', ['accepted-by-author', 'withdrawn', 'lowered', 'escalated'], 3)]),
    ...reviewed('code', 1, [item('T-1')]),
  ] })
  assert.deepEqual(rowsOf(inst), [
    row('code', 'batch', { tokens: 30000 }),
    row('security', 'batch', { calls: 2, tokens: 100000, raised: 4, low: 2, upheld: 1, pending: 1, perUpheld: 100000 }),
  ])
})

test('runs add up per reviewer, and the tokens per upheld finding divide the sum', () => {
  const inst = instance()
  for (const [runId, spent, results] of [['rw-y-1', 50000, ['accepted-by-author', 'accepted-by-author']], ['rw-y-2', 40000, ['accepted-by-author']]])
    addRun(inst, runId, { reviewCalls: [metered('code', 1, spent)], entries: reviewed('code', 1, [item('T-1', results)]) })
  assert.deepEqual(rowsOf(inst), [row('code', 'batch', { calls: 2, tokens: 90000, raised: 3, upheld: 3, perUpheld: 30000 })])
})

test('a call with no measured tokens is counted as not measured, never as zero', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { settlement: 'not-metered', entries: [verdict('code', 1, 'refused'), verdict('code', 2, 'not-obtained', { transcript: null })] })
  assert.deepEqual(rowsOf(inst), [row('code', 'batch', { calls: 2, notObtained: 1, unmeasured: 2 })])
  addRun(inst, 'rw-y-2', { reviewCalls: [metered('code', 1, 20000)], entries: reviewed('code', 1, [item('T-1', ['accepted-by-author'])]) })
  assert.deepEqual(rowsOf(inst), [row('code', 'batch', { calls: 3, notObtained: 1, tokens: 20000, unmeasured: 2, raised: 1, upheld: 1, perUpheld: 20000 })])
})

test('a resumed reviewer whose usage is counted with its last attempt is measured once', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('security', 1, null, { countedWith: 2 }), metered('security', 2, 70000)], entries: [verdict('security', 1, 'refused'), ...reviewed('security', 2, [item('T-1')])] })
  assert.deepEqual(rowsOf(inst), [row('security', 'batch', { calls: 2, tokens: 70000 })])
})

test('a resumed reviewer whose last attempt was not measured has no measured call', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('security', 1, null, { countedWith: 2 }), metered('security', 2, null)], entries: [verdict('security', 1, 'refused'), ...reviewed('security', 2, [item('T-1', ['accepted-by-author'])])] })
  assert.deepEqual(rowsOf(inst), [row('security', 'batch', { calls: 2, unmeasured: 2, raised: 1, upheld: 1 })])
})

test('a report from before findings had results counts one finding for each rejected ticket, upheld because it held the ticket', () => {
  const inst = instance(), old = (id, verdictOf, colour) => ({ id, verdict: verdictOf, item: colour, fails: verdictOf === 'rejected' ? ['SEC-1', 'SEC-2'] : [], finding: 'x' })
  addRun(inst, 'rw-y-1', { tickets: ['T-1', 'T-2', 'T-3'], reviewCalls: [metered('security', 1, 80000)],
    entries: [verdict('security', 1, 'accepted', { tickets: [old('T-1', 'rejected', 'RED'), old('T-2', 'passed', 'AMBER'), old('T-3', 'passed', 'GREEN')] })] })
  assert.deepEqual(rowsOf(inst), [row('security', 'batch', { tokens: 80000, raised: 1, low: 1, upheld: 1, perUpheld: 80000 })])
})

test('a review made in several external calls counts as one, answered or failed, with the usage of all its calls', () => {
  const inst = instance(), usage = (input, output) => ({ unit: 'codex-tokens', input, output })
  const part = (n, outcome, own) => ({ reviewer: 'code', attempt: 1, call: 'first', part: n, outcome, usage: own })
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('code', 1, null, { provider: 'codex' })], entries: reviewed('code', 1, [item('T-1')], { provider: 'codex' }),
    external: { failure: null, calls: [part(1, 'answered', usage(1000, 200)), part(2, 'answered', usage(500, 100))] } })
  assert.deepEqual(rowsOf(inst), [row('code', 'batch', { external: true, tokens: 1800 })])
  const failed = instance()
  addRun(failed, 'rw-y-2', { reviewCalls: [metered('code', 1, 50000)], entries: reviewed('code', 1, [item('T-1')]),
    external: { failure: null, calls: [part(1, 'answered', usage(1000, 200)), part(2, 'internal', usage(400, 0))] } })
  assert.deepEqual(rowsOf(failed), [row('code', 'batch', { tokens: 50000 }), row('code', 'batch', { external: true, notObtained: 1, tokens: 1600 })])
})

test('the continuations of a split review add their own usage once each to its one review', () => {
  const inst = instance(), call = (kind, part, input, output) => ({ reviewer: 'code', attempt: 1, call: kind, part, outcome: 'answered', usage: { unit: 'codex-tokens', input, output } })
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('code', 1, null, { provider: 'codex' })], entries: reviewed('code', 1, [item('T-1')], { provider: 'codex' }),
    external: { failure: null, calls: [call('first', 1, 1000, 200), call('first', 2, 500, 100), call('second', 1, 30, 4), call('second', 2, 20, 6)] } })
  assert.deepEqual(rowsOf(inst), [row('code', 'batch', { external: true, tokens: 1860 })])
})

test('external calls keep a row and a unit of their own, and one that gave no verdict is a call not obtained', () => {
  const inst = instance(), usage = (input, output) => ({ unit: 'codex-tokens', input, output })
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('security', 1, null, { provider: 'codex' }), metered('architect', 1, 50000)],
    entries: [...reviewed('security', 1, [item('T-1', ['accepted-by-author'])], { provider: 'codex' }), ...reviewed('architect', 1, [item('T-1')])],
    external: { failure: null, calls: [
      { reviewer: 'security', attempt: 1, call: 'first', outcome: 'answered', usage: usage(1000, 200) },
      { reviewer: 'security', attempt: 1, call: 'second', outcome: 'answered', usage: usage(300, 50) },
      { reviewer: 'architect', attempt: 1, call: 'first', outcome: 'stopped', usage: usage('unavailable', 'unavailable') },
    ] } })
  assert.deepEqual(rowsOf(inst), [
    row('architect', 'batch', { tokens: 50000 }),
    row('architect', 'batch', { external: true, notObtained: 1, unmeasured: 1 }),
    row('security', 'batch', { external: true, tokens: 1550, raised: 1, upheld: 1, perUpheld: 1550 }),
  ])
})

test('periodic and outside findings have no recorded fate, so their upheld count is not recorded', () => {
  const inst = instance()
  addLine(inst, 'periodic', 'periodic-review', { reviewer: 'architect', outcome: 'accepted', tokens: 90000, findings: [{ ticket: 'T-1', verdict: 'RED' }, { ticket: 'T-2', verdict: 'AMBER' }] })
  addLine(inst, 'periodic', 'periodic-review', { reviewer: 'security', outcome: 'not-obtained', attempt: 2 })
  addLine(inst, 'outside', 'outside-review', { reviewer: 'code', outcome: 'accepted', tokens: 25000 })
  addLine(inst, 'outside', 'outside-review', { reviewer: 'security', outcome: 'not-triggered', briefAttempt: null })
  assert.deepEqual(rowsOf(inst), [
    row('architect', 'periodic', { tokens: 90000, raised: 1, low: 1, upheld: null }),
    row('security', 'periodic', { notObtained: 1, unmeasured: 1 }),
    row('code', 'outside', { tokens: 25000 }),
  ])
})

test('a periodic or outside review with only AMBER findings has no recorded fate either', () => {
  const inst = instance(), amber = [{ ticket: 'T-1', verdict: 'AMBER' }]
  addLine(inst, 'periodic', 'periodic-review', { reviewer: 'architect', outcome: 'accepted', tokens: 90000, findings: amber })
  addLine(inst, 'outside', 'outside-review', { reviewer: 'code', outcome: 'accepted', tokens: 25000, findings: amber })
  assert.deepEqual(rowsOf(inst), [
    row('architect', 'periodic', { tokens: 90000, low: 1, upheld: null }),
    row('code', 'outside', { tokens: 25000, low: 1, upheld: null }),
  ])
})

for (const [name, stage] of [['periodic', 'periodic-review'], ['outside', 'outside-review'], ['scan', 'scan-review']]) {
  const attempts = (inst, ...calls) => calls.forEach(([agent, tokens], i) => addLine(inst, name, stage, { reviewer: 'architect', attempt: i + 1, briefAttempt: i + 1, outcome: i ? 'not-obtained' : 'refused', tokens,
    transcript: { file: file(agent), digest: `sha256:${i}`, agentType: 'kit-architect' }, ...(name === 'scan' ? { result: null, candidates: [] } : {}) }))

  test(`two ${name} attempts on one transcript count its cumulative usage once`, () => {
    const inst = instance()
    attempts(inst, ['a1', 40000], ['a1', 70000])
    assert.deepEqual(rowsOf(inst), [row('architect', name, { calls: 2, notObtained: 1, tokens: 70000 })])
  })

  test(`two ${name} attempts on transcripts of their own are added`, () => {
    const inst = instance()
    attempts(inst, ['a1', 40000], ['a2', 70000])
    assert.deepEqual(rowsOf(inst), [row('architect', name, { calls: 2, notObtained: 1, tokens: 110000 })])
  })
}

test('an unmeasured attempt on a shared transcript is covered by a later measured one, never by an earlier one', () => {
  const line = (attempt, tokens) => ({ reviewer: 'code', outcome: 'refused', attempt, briefAttempt: attempt, tokens, transcript: { file: file('a1') } })
  const later = instance(), earlier = instance()
  for (const [attempt, tokens] of [[1, null], [2, 70000]]) addLine(later, 'outside', 'outside-review', line(attempt, tokens))
  for (const [attempt, tokens] of [[1, 40000], [2, null]]) addLine(earlier, 'outside', 'outside-review', line(attempt, tokens))
  assert.deepEqual(rowsOf(later), [row('code', 'outside', { calls: 2, tokens: 70000 })])
  assert.deepEqual(rowsOf(earlier), [row('code', 'outside', { calls: 2, tokens: 40000, unmeasured: 1 })])
})

const onOne = (inst, name, hour, tokens, more = {}) => addLine(inst, name, `${name}-review`, { reviewer: 'architect', outcome: 'accepted', tokens, at: `2026-10-20T${hour}:00:00.000Z`, transcript: { file: file('a1') }, ...more })

test('a transcript shared by two kinds of review is counted in the order the reviews were recorded', () => {
  const inst = instance()
  onOne(inst, 'scan', '09', 40000)
  onOne(inst, 'periodic', '10', 70000)
  assert.deepEqual(rowsOf(inst), [row('architect', 'periodic', { tokens: 30000 }), row('architect', 'scan', { tokens: 40000 })])
})

test('an unmeasured review stays not measured beside a measured one of another kind, and a later reading that holds both is not measured either', () => {
  const later = instance(), earlier = instance()
  onOne(later, 'scan', '09', 40000)
  onOne(later, 'periodic', '10', null)
  onOne(earlier, 'scan', '10', 40000)
  onOne(earlier, 'periodic', '09', null)
  assert.deepEqual(rowsOf(later), [row('architect', 'periodic', { unmeasured: 1 }), row('architect', 'scan', { tokens: 40000 })])
  assert.deepEqual(rowsOf(earlier), [row('architect', 'periodic', { unmeasured: 1 }), row('architect', 'scan', { unmeasured: 1 })])
})

test('an unmeasured scan before a measured periodic review on its transcript shows no tokens per upheld finding', () => {
  const inst = instance()
  onOne(inst, 'scan', '09', null, { candidates: [{ id: 'C-1' }] })
  onOne(inst, 'periodic', '10', 70000)
  addLine(inst, 'scan-decisions', 'scan-decision', { scan: 'scan-1', candidate: 'C-1', outcome: 'queued' })
  assert.deepEqual(rowsOf(inst), [row('architect', 'periodic', { unmeasured: 1 }), row('architect', 'scan', { unmeasured: 1, raised: 1, upheld: 1 })])
  assert.deepEqual(cellsOf(page(inst)).map(cells => [cells[3], cells[6]]), [['–, 1 call not measured', '–'], ['–, 1 call not measured', '–']])
})

// Each case: the readings of one transcript in time order, then [tokens, calls not measured] of each row.
for (const [name, readings, expected] of [
  ['a reading of the same row covers the unmeasured one before it', [['scan', null], ['scan', 70000]], { scan: [70000, 0] }],
  ['a falling reading with nothing after it is not measured', [['scan', 70000], ['scan', 40000]], { scan: [70000, 1] }],
  ['a falling reading is covered when its row recovers', [['scan', 70000], ['scan', 40000], ['scan', 90000]], { scan: [90000, 0] }],
  ['a falling reading that recovers in another row leaves both not measured', [['scan', 70000], ['scan', 40000], ['periodic', 90000]], { scan: [70000, 1], periodic: [null, 1] }],
  ['two measured rows each get what they added', [['scan', 40000], ['periodic', 70000]], { scan: [40000, 0], periodic: [30000, 0] }],
  ['an unmeasured row between two attempts of another leaves all three not measured', [['scan', null], ['periodic', null], ['scan', 90000]], { scan: [null, 2], periodic: [null, 1] }],
  ['an attempt is not covered by a reading that also holds an earlier row', [['periodic', null], ['scan', null], ['scan', 90000]], { scan: [null, 2], periodic: [null, 1] }],
  ['a reading after a shared one is measured again', [['scan', null], ['periodic', 70000], ['scan', 90000]], { scan: [20000, 1], periodic: [null, 1] }],
]) test(`on one transcript, ${name}`, () => {
  const inst = instance()
  for (const [i, [kind, tokens]] of readings.entries()) onOne(inst, kind, `0${i + 1}`, tokens, { attempt: i + 1, briefAttempt: i + 1 })
  assert.deepEqual(Object.fromEntries(rowsOf(inst).map(entry => [entry.kind, [entry.tokens, entry.unmeasured]])), expected)
})

test('another reviewer on the transcript is another row, whatever the kind', () => {
  const inst = instance()
  onOne(inst, 'periodic', '09', null, { reviewer: 'security' })
  onOne(inst, 'periodic', '10', 70000)
  assert.deepEqual(rowsOf(inst), [row('architect', 'periodic', { unmeasured: 1 }), row('security', 'periodic', { unmeasured: 1 })])
})

test('lines with no transcript are each measured on their own', () => {
  const inst = instance()
  for (const [i, tokens] of [null, 70000, 40000].entries()) onOne(inst, 'scan', `0${i + 1}`, tokens, { attempt: i + 1, briefAttempt: i + 1, transcript: null })
  onOne(inst, 'periodic', '04', 50000, { transcript: null })
  assert.deepEqual(rowsOf(inst), [row('architect', 'periodic', { tokens: 50000 }), row('architect', 'scan', { calls: 3, tokens: 110000, unmeasured: 1 })])
})

test('a reading lower than an earlier one on the same transcript is not measured, and the ratio says at least', () => {
  const inst = instance()
  onOne(inst, 'scan', '09', 70000, { candidates: [{ id: 'C-1' }] })
  onOne(inst, 'scan', '10', 40000, { attempt: 2, briefAttempt: 2, candidates: [] })
  addLine(inst, 'scan-decisions', 'scan-decision', { scan: 'scan-1', candidate: 'C-1', outcome: 'queued' })
  assert.deepEqual(rowsOf(inst), [row('architect', 'scan', { calls: 2, tokens: 70000, unmeasured: 1, raised: 1, upheld: 1, perUpheld: 70000 })])
  assert.deepEqual(cellsOf(page(inst)), [['Architect', 'Deepening scan', '2', '70,000, 1 call not measured', '1', '1', 'at least 70,000']])
})

test('a reading lower than an earlier one does not cover an unmeasured attempt before it', () => {
  const inst = instance()
  for (const [i, tokens] of [70000, null, 40000].entries()) onOne(inst, 'outside', `0${i + 1}`, tokens, { attempt: i + 1, briefAttempt: i + 1 })
  assert.deepEqual(rowsOf(inst), [row('architect', 'outside', { calls: 3, tokens: 70000, unmeasured: 2 })])
})

test('a deepening scan upholds the candidates the PM queued, by the latest decision', () => {
  const inst = instance(), decide = (candidate, outcome) => addLine(inst, 'scan-decisions', 'scan-decision', { scan: 'scan-1', candidate, outcome })
  addLine(inst, 'scan', 'scan-review', { reviewer: 'architect', outcome: 'accepted', tokens: 60000, candidates: ['C-1', 'C-2', 'C-3'].map(id => ({ id })) })
  decide('C-1', 'shelved'); decide('C-1', 'queued'); decide('C-2', 'rejected')
  assert.deepEqual(rowsOf(inst), [row('architect', 'scan', { tokens: 60000, raised: 3, upheld: 1, pending: 1, perUpheld: 60000 })])
})

test('a smoke batch is not counted: it tests the kit', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { tickets: ['SMOKE-1'], reviewCalls: [metered('code', 1, 9000)], entries: reviewed('code', 1, [item('SMOKE-1', ['accepted-by-author'])]) })
  assert.deepEqual(rowsOf(inst), [])
})

test('a changed record is named and left out, and the other reviews still count', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('code', 1, 10000)], entries: reviewed('code', 1, [item('T-1')]) })
  addRun(inst, 'rw-y-2', { reviewCalls: [metered('code', 1, 20000)], entries: reviewed('code', 1, [item('T-1')]) })
  const path = join(inst, 'batches', 'rw-y-2', 'reviews.json')
  writeFileSync(path, readFileSync(path, 'utf8').replace('"accepted"', '"refused"'))
  mkdirSync(join(inst, 'reviews'))
  writeFileSync(join(inst, 'reviews', 'periodic.jsonl'), '{"stage":"periodic-review"}\n')
  assert.deepEqual(rowsOf(inst), [row('code', 'batch', { tokens: 10000 })])
  const html = tableOf(page(inst))
  assert.match(html, /Not counted:[^<]*batches\/rw-y-2\/reviews\.json[^<]*reviews\/periodic\.jsonl/)
})

for (const [how, broken] of [['changed', text => text.replace('20000', '10')], ['unreadable', () => '{"stage":']]) test(`a settlement that is ${how} is named, its calls are not measured, and the page is drawn`, () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('code', 1, 10000)], entries: reviewed('code', 1, [item('T-1')]) })
  addRun(inst, 'rw-y-2', { reviewCalls: [metered('code', 1, 20000)], entries: reviewed('code', 1, [item('T-1', ['accepted-by-author'])]) })
  const path = join(inst, 'batches', 'rw-y-2', 'settlement.json'), text = readFileSync(path, 'utf8')
  assert.notEqual(broken(text), text)
  writeFileSync(path, broken(text))
  const html = page(inst)
  assert.deepEqual(rowsOf(inst), [row('code', 'batch', { calls: 2, tokens: 10000, unmeasured: 1, raised: 1, upheld: 1, perUpheld: 10000 })])
  assert.match(tableOf(html), /Not counted:[^<]*batches\/rw-y-2\/settlement\.json/)
  assert.match(html, /<\/html>\s*$/)
})

for (const [what, change] of [
  ['calls are no list', { calls: {} }], ['calls hold no record', { calls: [null] }], ['tickets are no list', { tickets: {} }], ['ticket records are no list', { ticketRecords: {} }],
  ['journal events are no list', { ticketRecords: [{ ticketId: 'T-1', journal: { events: {} } }] }],
]) test(`a settlement whose ${what} is named like one that cannot be read, and the page is drawn`, () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { openedAt: '2026-12-01T09:00:00.000Z', reviewCalls: [metered('code', 1, 20000)], entries: reviewed('code', 1, [item('T-1')]) })
  const path = join(inst, 'batches', 'rw-y-1', 'settlement.json')
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), ...change }))
  const { batch, reviewYield } = collect(inst, OPTS), html = page(inst)
  assert.deepEqual(reviewYield.rows, [row('code', 'batch', { unmeasured: 1 })])
  assert.match(batch.value.tokens.reason, /settlement\.json is not readable/)
  assert.match(tableOf(html), /Not counted:[^<]*batches\/rw-y-1\/settlement\.json/)
  assert.match(html, /<\/html>\s*$/)
})

test('each figure of a settlement that cannot be read gives that as its reason', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { openedAt: '2026-12-01T09:00:00.000Z' })
  writeFileSync(join(inst, 'batches', 'rw-y-1', 'settlement.json'), '{"stage":')
  const { history, batch } = collect(inst, OPTS), { tokens, external } = batch.value, ticket = batch.value.tickets[0]
  assert.equal(batch.value.runId, 'rw-y-1')
  for (const field of [history.find(entry => entry.runId === 'rw-y-1').tokens, tokens, external.usage, ticket.tokens])
    assert.match(field.reason ?? JSON.stringify(field), /settlement\.json is not readable/)
})

test('the text under the table says a finding sent to the owner is left out of the ratio', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('security', 1, 90000)], entries: reviewed('security', 1, [item('T-1', ['accepted-by-author', 'escalated'])]) })
  assert.match(tableOf(page(inst)), /sent to the owner has an unknown outcome and is left out of the ratio[^<]*more expensive than it is/)
})

test('the page shows one table row per reviewer and kind, inside the section on how the team is doing', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('security', 1, 90000), metered('code', 1, 30000)], entries: [
    ...reviewed('security', 1, [item('T-1', ['accepted-by-author', 'accepted-by-author', 'escalated'], 1)]), ...reviewed('code', 1, [item('T-1')])] })
  addRun(inst, 'rw-y-2', { settlement: 'not-metered', entries: [verdict('security', 1, 'not-obtained')] })
  addLine(inst, 'periodic', 'periodic-review', { reviewer: 'security', outcome: 'accepted', tokens: 70000, findings: [{ ticket: 'T-1', verdict: 'RED' }] })
  const html = page(inst), section = /<section class="first-screen"[^]*?<\/section>/.exec(html)[0]
  assert.ok(section.includes(tableOf(html)) && tableOf(html))
  assert.deepEqual(cellsOf(html), [
    ['Code', 'Batch', '1', '30,000', '0', '0', '–'],
    ['Security', 'Batch', '2, 1 not obtained', '90,000, 1 call not measured', '3, and 1 low', '2, 1 sent to the owner', 'at least 45,000'],
    ['Security', 'Periodic', '1', '70,000', '1', 'not recorded', '–'],
  ])
  assert.doesNotMatch(tableOf(html), /Infinity|NaN|undefined|null/)
})

const concern = (inst, runId, ticket, outcome = 'passed', more = {}) => addLine(inst, 'amber-concerns', 'amber-concern', { runId, reviewer: 'code', ticket, finding: `the name in ${ticket} is <unclear>`, outcome, ...more })
const concernsOf = html => [...html.matchAll(/<tr data-concern>([^]*?)<\/tr>/g)].map(match => [...match[1].matchAll(/<t[hd][^>]*>([^]*?)<\/t[hd]>/g)].map(cell => cell[1]))

test('the AMBER concerns a batch passed are listed beside the reviewer table until the PM decided on them', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('code', 1, 30000)], entries: reviewed('code', 1, [item('T-1')]) })
  concern(inst, 'rw-y-1', 'T-1'); concern(inst, 'rw-y-1', 'T-2'); concern(inst, 'rw-y-2', 'T-3', 'passed', { reviewer: 'security' }); concern(inst, 'rw-y-1', 'T-2', 'declined', { reason: 'fine as it is' })
  const html = page(inst)
  assert.deepEqual(concernsOf(html), [['rw-y-1', 'T-1', 'Code', 'the name in T-1 is &lt;unclear&gt;'], ['rw-y-2', 'T-3', 'Security', 'the name in T-3 is &lt;unclear&gt;']])
  assert.deepEqual(collect(inst, OPTS).todos, collect(instance(), OPTS).todos, 'they are the PM\'s, no owner to-do')
  concern(inst, 'rw-y-1', 'T-1', 'acted'); concern(inst, 'rw-y-2', 'T-3', 'acted', { reviewer: 'security' })
  assert.deepEqual(concernsOf(page(inst)), [])
})

test('a changed record of concerns is named, and the reviewer table is still drawn', () => {
  const inst = instance()
  addRun(inst, 'rw-y-1', { reviewCalls: [metered('code', 1, 30000)], entries: reviewed('code', 1, [item('T-1')]) })
  mkdirSync(join(inst, 'reviews'), { recursive: true }); writeFileSync(join(inst, 'reviews', 'amber-concerns.jsonl'), '{"stage":"amber-concern"}\n')
  const html = page(inst)
  assert.equal(cellsOf(html).length, 1)
  assert.match(tableOf(html), /Not counted:[^<]*reviews\/amber-concerns\.jsonl/)
})

test('an instance with no review recorded has no table', () => {
  assert.doesNotMatch(page(instance()), /<div class="review-yield"/)
})

test('each dispatch of a periodic review in parts is a call, and the review has its total, with the attempts that brought nothing and those not measured', () => {
  const inst = instance(), at = '2026-10-20T08:00:00.000Z', stage = 'periodic-review'
  const planned = seal({ schemaVersion: 1, stage, id: 'periodic-1', reviewer: 'security', outcome: 'planned', attempt: null, briefAttempt: null, at, counted: [], excluded: [], findings: [], tokens: null, parts: [{ number: 1, counted: [] }, { number: 2, counted: [] }, { number: 3, counted: [] }] })
  mkdirSync(join(inst, 'reviews'), { recursive: true })
  writeFileSync(join(inst, 'reviews/periodic.jsonl'), `${JSON.stringify(planned)}\n`)
  const part = (number, briefAttempt, outcome, tokens) => addLine(inst, 'periodic', stage, { reviewer: 'security', outcome, briefAttempt, tokens, transcript: { file: file(`part-${briefAttempt}`) }, part: { number, of: 3, plan: planned.digest } })
  part(1, 1, 'accepted', 100000); part(2, 2, 'refused', null); part(2, 3, 'accepted', 120000)
  addLine(inst, 'periodic', stage, { reviewer: 'architect', outcome: 'accepted', tokens: 50000 })
  assert.deepEqual(rowsOf(inst), [row('architect', 'periodic', { tokens: 50000 }), row('security', 'periodic', { calls: 3, tokens: 220000, unmeasured: 1 })])
  assert.deepEqual(collect(inst, OPTS).reviewYield.inParts, [{ id: 'periodic-1', reviewer: 'security', parts: 3, left: 1, calls: 3, failed: 1, tokens: 220000, unmeasured: 1 }])
  const html = page(inst)
  assert.match(html, /<tr data-in-parts>.*Security.*3<span class="muted">, 1 left<\/span>.*3<span class="muted">, 1 with no accepted report<\/span>.*at least 220,000<span class="muted">, 1 call not measured<\/span>/)
  assert.doesNotMatch(page(instance()), /data-in-parts/)
})
