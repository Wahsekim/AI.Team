// No record the dashboard reads may stop the page or print a missing value, whatever one of its fields holds.
// The fields are walked from the fixture, so a new field is covered without an edit here. Synthetic records only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { collect } from '../src/dashboard/collect.mjs'
import { render } from '../src/dashboard/render.mjs'
import { archived, seal, writeArchive } from './fixtures/router-worker/archive.mjs'

const FIXTURE = fileURLToPath(new URL('./fixtures/dashboard/rw-instance', import.meta.url))
const OPTS = { now: new Date('2026-11-24T18:00:00Z'), timezone: 'UTC' }
const RUN = 'rw-3c9e1a42-L101-n2k8q4vz', DIR = `batches/${RUN}`, SHA = 'f'.repeat(40)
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
  writeArchive(inst, [archived({ runId: 'rw-unmetered', openedAt: '2026-11-20T09:00:00.000Z', settlement: 'not-metered', tickets: ['T-7', 'T-8'] })])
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

// A page takes about 5 ms, so a record with more fields than this gets one value per field and state, another one in each state.
// SWEEP=full runs every value.
const FULL_UP_TO = process.env.SWEEP === 'full' ? Infinity : 40
const sampled = (paths, state) => paths.flatMap((at, i) => VALUES.filter((_, v) => paths.length <= FULL_UP_TO || (v - i - 2 * state + 6 * paths.length) % 6 === 0).map(([what, value]) => ({ at, what, value })))

const PRINTED = /\bundefined\b|\bNaN\b|\[object Object\]/, BARE_NULL = /\bnull\b/
// A mutant may stop the page, or print a missing value in the text or in an attribute of it.
function wrongWith(inst) {
  let html
  try { html = render(collect(inst, OPTS)) } catch (error) { return `stops the page: ${error.message}` }
  const body = html.slice(html.indexOf('<body>')), text = body.replace(/<[^>]*>/g, '\n')
  const found = PRINTED.exec(body) ?? BARE_NULL.exec(text), from = found && (PRINTED.test(body) ? body : text)
  return found ? `prints ${found[0]}: ${from.slice(Math.max(0, found.index - 60), found.index + 20).replace(/\s+/g, ' ')}` : null
}

const inst = mkdtempSync(join(tmpdir(), 'dashboard-sweep-'))
test.after(() => rmSync(inst, { recursive: true, force: true }))
cpSync(FIXTURE, inst, { recursive: true })
complete(inst)

const RECORDS = ['batch.json', 'after.json', 'return.json', 'reviews.json', 'commit.json', 'commits.json', 'abandoned.json', 'settlement.json', 'delivery.jsonl'].map(name => `${DIR}/${name}`)
  .concat(['batch.json', 'after.json', 'return.json', 'settlement.json', 'commit.json'].map(name => `batches/rw-unmetered/${name}`), 'profiles/team-mode.json', '.claude/rw-write-boundary.log.jsonl')
const ABORTED = `${DIR}/abandoned.json`, RETURN = `${DIR}/return.json`
// What stands beside the record: the batch aborted, the batch only committed, and one whose return.json is lost, where the journal and the tool log speak.
const BESIDE = [['aborted', []], ['committed', [ABORTED]], ['return lost', [ABORTED, RETURN]]]

test('the complete instance prints no missing value', () => {
  assert.equal(wrongWith(inst), null)
  assert.doesNotMatch(render(collect(inst, OPTS)), /is not readable/)
})

for (const [index, [state, absent]] of BESIDE.entries()) for (const file of RECORDS.filter(name => !absent.includes(name))) test(`one wrong field of ${file.replace(RUN, '<run>')} neither stops the page nor prints a missing value: ${state}`, t => {
  const kept = absent.map(name => [name, readFileSync(join(inst, name), 'utf8')]), path = join(inst, file), raw = readFileSync(path, 'utf8')
  t.after(() => { for (const [name, text] of [...kept, [file, raw]]) writeFileSync(join(inst, name), text) })
  for (const [name] of kept) rmSync(join(inst, name))
  assert.ok(existsSync(path))
  const inLines = file.endsWith('.jsonl'), record = inLines ? linesOf(path) : parse(raw), wrong = new Map()
  let ran = 0
  for (const { at, what, value } of sampled([...pathsIn(record)], index)) {
    if (!at.length && (inLines || value === GONE)) continue
    const mutant = mutated(record, at, value)
    // A sealed record is tried with its digest broken and with one that holds: some readers take only the second.
    for (const body of isSealed(record) && isSealed(mutant) ? [mutant, resealed(mutant)] : [mutant]) {
      writeFileSync(path, inLines ? `${body.map(line => JSON.stringify(line)).join('\n')}\n` : JSON.stringify(body))
      ran += 1
      const problem = wrongWith(inst)
      const key = `${at.join('.')} ${problem}`
      if (problem) wrong.set(key, [...(wrong.get(key) ?? []), what])
    }
  }
  t.diagnostic(`${ran} mutants`)
  assert.deepEqual([...wrong].map(([where, whats]) => `${where} (${whats.join(', ')})`), [])
})
