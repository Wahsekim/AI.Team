// No record the dashboard reads may stop the page or touch what it shows of another batch, whatever one of its fields holds.
// The fields are walked from the fixture, so a new field is covered without an edit here. Synthetic records only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { collect } from '../src/dashboard/collect.mjs'
import { page } from '../src/dashboard/page.mjs'
import { render } from '../src/dashboard/render.mjs'
import { archived, seal, writeArchive } from './fixtures/router-worker/archive.mjs'

const FIXTURE = fileURLToPath(new URL('./fixtures/dashboard/rw-instance', import.meta.url))
const OPTS = { now: new Date('2026-11-24T18:00:00Z'), timezone: 'UTC' }
const RUN = 'rw-3c9e1a42-L101-n2k8q4vz', DIR = `batches/${RUN}`, SHA = 'f'.repeat(40), UNMETERED = 'rw-unmetered', MODE = 'profiles/team-mode.json'
const GONE = Symbol('deleted')
const VALUES = [['deleted', GONE], ['null', null], ['a number', 7], ['a string', 'zz'], ['an empty list', []], ['an empty object', {}]]

const parse = text => JSON.parse(text)
const linesOf = path => readFileSync(path, 'utf8').split('\n').filter(Boolean).map(parse)
const resealed = ({ digest, ...body }) => seal(body)
const isSealed = value => typeof value?.digest === 'string'

// The real-shaped batch of the fixture, with the records and optional fields it lacks.
function complete(inst) {
  const at = name => join(inst, DIR, name), get = name => parse(readFileSync(at(name), 'utf8')), put = (name, value) => writeFileSync(at(name), JSON.stringify(value))
  const batch = get('batch.json'), id = batch.tickets[0].id
  put('batch.json', resealed({ ...batch, tickets: batch.tickets.map(ticket => ({ ...ticket, methods: { exec: { id: 'tdd' }, check: 'none' } })) }))
  const sealedBatch = get('batch.json'), after = get('after.json')
  put('after.json', resealed({ ...after, batchDigest: sealedBatch.digest, tickets: after.tickets.map(ticket => ({ ...ticket, review: { required: ['security'], because: [], flaggedFiles: [] }, waitsOn: ['T-9'] })), commits: [{ ticket: id }],
    checkRuns: { commands: [{ command: 'npm test', seen: 1, needed: 1 }] }, verification: { ran: true, commands: [{ command: 'npm test', exit: 1, timedOut: false, again: { exit: 0, timedOut: false } }] } }))
  const bound = { runId: RUN, batchDigest: sealedBatch.digest, afterDigest: get('after.json').digest }, commits = [{ ticket: id, sha: SHA }]
  put('settlement.json', resealed({ ...get('settlement.json'), ...bound, reviews: [{ reviewer: 'security', attempt: 1, spentTokens: 900, authorizedTokens: 1000 }], external: { calls: [{ reviewer: 'security', attempt: 1, usage: { input: 5, output: 2 } }] } }))
  const entry = { stage: 'review-verdict', runId: RUN, reviewer: 'security', attempt: 1, briefAttempt: 1, outcome: 'accepted' }
  put('reviews.json', { schemaVersion: 1, runId: RUN, entries: [seal({ ...entry, provider: 'codex', provisional: true, tickets: [{ id, verdict: 'passed' }] }), seal({ ...entry, finalizes: 'accept', tickets: [{ id, verdict: 'passed', findings: [{ id: 'F-1', result: 'lowered' }], low: 1 }] })] })
  put('commits.json', { schemaVersion: 1, runId: RUN, commits })
  put('commit.json', seal({ schemaVersion: 1, stage: 'batch-committed', ...bound, committedAt: '2026-11-24T17:45:00.000Z', commits, held: [{ ticket: id, reason: 'rejected', patch: 'p' }], verification: { committedTree: 'not-verified', reason: 'No command was run.', exception: 'Run by hand.' } }))
  writeFileSync(at('delivery.jsonl'), `${JSON.stringify(seal({ stage: 'batch-delivery', runId: RUN, state: 'pushed', ref: 'origin/work', recordedAt: '2026-11-24T17:50:00.000Z' }))}\n`)
  writeArchive(inst, [archived({ runId: UNMETERED, openedAt: '2026-11-20T09:00:00.000Z', settlement: 'not-metered', tickets: ['T-7', 'T-8'] })])
}

function* pathsIn(value, path = []) {
  yield path
  if (value && typeof value === 'object') for (const key of Object.keys(value)) yield* pathsIn(value[key], [...path, key])
}
function mutated(value, [key, ...rest], change) {
  if (key === undefined) return change
  const copy = Array.isArray(value) ? [...value] : { ...value }
  if (rest.length || change !== GONE) copy[key] = mutated(value[key], rest, change)
  else if (Array.isArray(copy)) copy.splice(Number(key), 1)
  else delete copy[key]
  return copy
}

// A page takes about 6 ms, so a record with more fields than this gets one value per field and state, another one in each state.
// SWEEP=full runs every value.
const FULL_UP_TO = process.env.SWEEP === 'full' ? Infinity : 12
const sampled = (paths, state) => paths.flatMap((at, i) => VALUES.filter((_, v) => paths.length <= FULL_UP_TO || (v - i - 2 * state + 6 * paths.length) % 6 === 0).map(([what, value]) => ({ at, what, value })))

const cardOf = (html, runId) => new RegExp(`<li[^>]*data-history="${runId}"[^>]*>[^]*?</li>`).exec(html)?.[0]
// `healthy`: the card of each batch the mutant does not touch, as it was before.
function wrongWith(inst, healthy) {
  let html
  try { html = render(collect(inst, OPTS)) } catch (error) { return `stops the page: ${error.message}` }
  if (!/<\/html>\s*$/.test(html)) return 'cuts the page'
  return Object.entries(healthy).filter(([runId, card]) => cardOf(html, runId) !== card).map(([runId]) => `changes ${runId}`).join(', ') || null
}

const inst = mkdtempSync(join(tmpdir(), 'dashboard-sweep-'))
test.after(() => rmSync(inst, { recursive: true, force: true }))
cpSync(FIXTURE, inst, { recursive: true })
complete(inst)

const RECORDS = ['batch.json', 'after.json', 'return.json', 'reviews.json', 'commit.json', 'commits.json', 'abandoned.json', 'settlement.json', 'delivery.jsonl'].map(name => `${DIR}/${name}`)
  .concat(['batch.json', 'after.json', 'return.json', 'settlement.json', 'commit.json'].map(name => `batches/${UNMETERED}/${name}`), MODE, '.claude/rw-write-boundary.log.jsonl')
const ABORTED = `${DIR}/abandoned.json`, RETURN = `${DIR}/return.json`
// What stands beside a record of the first batch: the batch aborted, the batch only committed, and one whose return.json is lost, where the journal and the tool log speak.
const BESIDE = [['aborted', []], ['committed', [ABORTED]], ['return lost', [ABORTED, RETURN]]]

const visible = html => html.slice(html.indexOf('<body>'))
test('the complete instance prints no missing value', () => {
  const html = visible(render(collect(inst, OPTS)))
  assert.doesNotMatch(html, /\bundefined\b|\bNaN\b|\[object Object\]|is not readable|cannot be shown/)
})

for (const [index, [state, absent]] of BESIDE.entries()) for (const file of RECORDS.filter(name => !absent.includes(name) && (!index || !name.includes(UNMETERED)))) test(`one wrong field of ${file.replace(RUN, '<run>')} neither stops the page nor touches another batch: ${state}`, t => {
  const kept = absent.map(name => [name, readFileSync(join(inst, name), 'utf8')]), path = join(inst, file), raw = readFileSync(path, 'utf8')
  t.after(() => { for (const [name, text] of [...kept, [file, raw]]) writeFileSync(join(inst, name), text) })
  for (const [name] of kept) rmSync(join(inst, name))
  const before = render(collect(inst, OPTS)), healthy = Object.fromEntries([RUN, UNMETERED].filter(runId => !file.includes(runId)).map(runId => [runId, cardOf(before, runId)]))
  assert.ok(existsSync(path) && Object.values(healthy).every(Boolean))
  const inLines = file.endsWith('.jsonl'), record = inLines ? linesOf(path) : parse(raw), wrong = new Map()
  let ran = 0
  for (const { at, what, value } of sampled([...pathsIn(record)], index)) {
    if (!at.length && (inLines || value === GONE)) continue
    const mutant = mutated(record, at, value)
    // A sealed record is tried with its digest broken and with one that holds: some readers take only the second.
    for (const body of isSealed(record) && isSealed(mutant) ? [mutant, resealed(mutant)] : [mutant]) {
      writeFileSync(path, inLines ? `${body.map(line => JSON.stringify(line)).join('\n')}\n` : JSON.stringify(body))
      ran += 1
      // Without the mode there is no batch to list.
      const problem = wrongWith(inst, file === MODE && (!at.length || at[0] === 'mode') ? {} : healthy)
      const key = `${at.join('.')} ${problem}`
      if (problem) wrong.set(key, [...(wrong.get(key) ?? []), what])
    }
  }
  t.diagnostic(`${ran} mutants`)
  assert.deepEqual([...wrong].map(([where, whats]) => `${where} (${whats.join(', ')})`), [])
})

// What no batch owns. A value that cannot be printed stops the whole page: then the page says so and holds nothing else.
// The team mode is swept with the other values above.
const UNPRINTABLE = ['no printable value', { toString: 0 }]
const reviewLine = (name, stage) => seal({ schemaVersion: 1, stage, id: `${name}-1`, reviewer: 'code', outcome: 'accepted', attempt: 1, briefAttempt: 1, at: '2026-11-20T09:00:00.000Z', counted: [], findings: [{ verdict: 'RED' }], tokens: 5, transcript: { file: '/transcripts/agent-a1.jsonl' }, candidates: [{ id: 'C-1' }] })
// An outside line has the fields of a periodic one.
const LEDGERS = { 'reviews/periodic.jsonl': 'periodic-review', 'reviews/scan.jsonl': 'scan-review' }
for (const file of [MODE, ...Object.keys(LEDGERS)]) test(`one wrong field of ${file} leaves a complete page, which shows every batch or says that it cannot be shown`, t => {
  mkdirSync(join(inst, 'reviews'), { recursive: true })
  t.after(() => rmSync(join(inst, 'reviews'), { recursive: true, force: true }))
  for (const [name, stage] of Object.entries(LEDGERS)) writeFileSync(join(inst, name), `${JSON.stringify(reviewLine(name, stage))}\n`)
  const path = join(inst, file), raw = readFileSync(path, 'utf8'), record = parse(raw), wrong = []
  t.after(() => { if (file === MODE) writeFileSync(path, raw) })
  const cards = html => [RUN, UNMETERED].map(runId => cardOf(html, runId)), before = cards(page(inst, OPTS))
  assert.ok(before.every(Boolean))
  let ran = 0
  for (const at of pathsIn(record)) for (const [what, value] of file === MODE ? [UNPRINTABLE] : [...VALUES, UNPRINTABLE]) {
    if (!at.length) continue
    const mutant = mutated(record, at, value)
    writeFileSync(path, `${JSON.stringify(isSealed(record) ? resealed(mutant) : mutant)}\n`)
    ran += 1
    const html = page(inst, OPTS), lost = html.includes('The dashboard cannot be shown: ') || (file === MODE && at[0] === 'mode')
    if (!/<\/html>\s*$/.test(html) || (!lost && cards(html).some((card, i) => card !== before[i] && !card?.includes(`${DIR} cannot be shown: `)))) wrong.push(`${at.join('.')} (${what})`)
    if (file !== MODE && lost) wrong.push(`${at.join('.')} (${what}) takes the whole page`)
  }
  t.diagnostic(`${ran} mutants`)
  assert.deepEqual(wrong, [])
})

// `file` of the complete instance rewritten by `edit`, for one page.
function pageWith(t, file, edit) {
  const path = join(inst, file), raw = readFileSync(path, 'utf8')
  t.after(() => writeFileSync(path, raw))
  writeFileSync(path, edit(raw))
  return render(collect(inst, OPTS))
}
const edited = edit => raw => { const record = edit(parse(raw)); return JSON.stringify(isSealed(record) ? resealed(record) : record) }
const firstResult = more => edited(record => ({ ...record, results: [{ ...record.results[0], ...more }, ...record.results.slice(1)] }))
const CRASHES = [
  ['a worker status named like a built-in', `${DIR}/return.json`, firstResult({ workerStatus: 'constructor' })],
  ['a verification status named like a built-in', `${DIR}/return.json`, firstResult({ verificationStatus: 'toString' })],
  ['a sealed review whose findings are no list', `${DIR}/reviews.json`, edited(record => ({ ...record, entries: record.entries.map(entry => resealed({ ...entry, tickets: entry.tickets.map(ticket => ({ ...ticket, findings: {} })) })) }))],
  ['an unmetered settlement whose calls are no list', `batches/${UNMETERED}/settlement.json`, edited(record => ({ ...record, calls: {} }))],
]
for (const [what, file, edit] of CRASHES) test(`${what} leaves the page and the other batch`, t => {
  const other = file.includes(RUN) ? UNMETERED : RUN, before = cardOf(render(collect(inst, OPTS)), other)
  assert.equal(cardOf(pageWith(t, file, edit), other), before)
})
test('a tool call whose time is no time is left out, and the batch it falls in is shown', t => {
  const html = pageWith(t, '.claude/rw-write-boundary.log.jsonl', raw => `${raw.trim()}\n${JSON.stringify({ ...parse(raw.split('\n')[0]), at: '2026-11-24T16:58:00zxxx' })}\n`)
  assert.match(html, new RegExp(`data-run="${RUN}"`))
  assert.doesNotMatch(html, /zxxx|cannot be shown/)
})

const dropped = (...keys) => record => Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)))
const ofTickets = edit => record => ({ ...record, tickets: record.tickets.map(edit) })
// What an older kit wrote: [the record, the fields it did not have].
const OLD = {
  'tickets without title, goal and acceptance': ['batch.json', ofTickets(dropped('title', 'goal', 'acceptance'))],
  'tickets without goal and acceptance': ['batch.json', ofTickets(dropped('goal', 'acceptance'))],
  'a close without next': ['after.json', dropped('next')],
  'a settlement without reviews': ['settlement.json', dropped('reviews', 'reviewCost')],
  'a commit whose verification holds only that of after': ['commit.json', record => ({ ...record, verification: { after: { ran: true } } })],
}
for (const [what, [name, edit]] of Object.entries(OLD)) test(`a record of an older kit is shown: ${what}`, t => {
  const html = visible(pageWith(t, `${DIR}/${name}`, edited(edit)))
  assert.match(html, new RegExp(`data-run="${RUN}"`))
  assert.doesNotMatch(html, /is not readable|cannot be shown|\bundefined\b|\bNaN\b|\[object Object\]/)
})
test('a ticket without a title shows its id alone', t => {
  const id = parse(readFileSync(join(inst, DIR, 'batch.json'), 'utf8')).tickets[0].id
  const html = pageWith(t, `${DIR}/batch.json`, edited(ofTickets(dropped('title'))))
  assert.ok(html.includes(`<span class="lane-id">${id}</span></div>`))
  assert.ok(html.includes(`<span class="muted">${id}</span></div><span class="status-chip`))
  assert.ok(html.includes(`<h2 class="inspect-title">${id}</h2></div>`))
})
