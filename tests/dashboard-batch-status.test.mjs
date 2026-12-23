// What the dashboard says of each batch's committed tree, metering and abort, as rw-batch.mjs status reads them from the sealed records.
// Synthetic records only: the ids, times and reasons below are invented.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { collect } from '../src/dashboard/collect.mjs'
import { render } from '../src/dashboard/render.mjs'
import { archived, read, seal, writeArchive } from './fixtures/router-worker/archive.mjs'

const PROFILES = fileURLToPath(new URL('./fixtures/dashboard/rw-instance/profiles/', import.meta.url))
const OPTS = { now: new Date('2026-11-24T18:00:00Z'), timezone: 'UTC' }
const opened = day => `2026-11-${day}T09:00:00.000Z`
// The kit stamps an abandoned record with the time of the archive; the shared fixture leaves it out.
function abandonedAt(run, archivedAt) {
  const { digest, ...body } = run.records.abandoned.value
  return { ...run, records: { ...run.records, abandoned: read(seal({ ...body, archivedAt })) } }
}
const without = (run, key) => ({ ...run, records: { ...run.records, [key]: { state: 'missing' } } })
const damaged = (run, key) => ({ ...run, records: { ...run.records, [key]: read({ ...run.records[key].value, tickets: [] }) } })
const resealed = (record, change) => { const { digest, ...body } = record.value; return read(seal({ ...body, ...change })) }
// The shared fixture records no kit command run: this adds one and binds the later records to the new after.json.
const withKitRun = run => withAfter(run, { verification: { commands: [{ command: 'npm test', exit: 0 }] } })
function withAfter(run, change) {
  const after = resealed(run.records.after, change), afterDigest = after.value.digest
  return { ...run, records: { ...run.records, after, settlement: resealed(run.records.settlement, { afterDigest }), commit: resealed(run.records.commit, { afterDigest }) } }
}
const RUNS = [
  archived({ runId: 'rw-clean', openedAt: opened(10), tickets: ['T-1', 'T-2'] }),
  archived({ runId: 'rw-unverified', openedAt: opened(11), committedTree: 'not-verified' }),
  archived({ runId: 'rw-excused', openedAt: opened(12), committedTree: 'not-verified', exception: 'checks run by CI' }),
  without(archived({ runId: 'rw-unknown', openedAt: opened(13) }), 'commit'),
  archived({ runId: 'rw-unmetered', openedAt: opened(14), settlement: 'not-metered' }),
  abandonedAt(archived({ runId: 'rw-aborted', openedAt: opened(15), tickets: ['T-1', 'T-2', 'T-3'], aborted: true, made: ['T-1'] }), opened(15)),
  abandonedAt(archived({ runId: 'rw-aborted-none', openedAt: opened(16), aborted: true }), opened(16)),
]

function pageOf(t, runs = RUNS, prepare = () => {}) {
  const inst = mkdtempSync(join(tmpdir(), 'dashboard-status-'))
  t.after(() => rmSync(inst, { recursive: true, force: true }))
  cpSync(PROFILES, join(inst, 'profiles'), { recursive: true })
  writeArchive(inst, runs)
  prepare(inst)
  return render(collect(inst, OPTS))
}
const card = (html, runId) => new RegExp(`<li[^>]*data-history="${runId}"[^>]*>[^]*?</li>`).exec(html)?.[0] ?? ''
const details = html => /<section class="more-panel" id="more-batch"[^]*?<\/section>/.exec(html)?.[0] ?? ''

test('a verified and metered batch gains no line', t => {
  const html = card(pageOf(t), 'rw-clean')
  assert.ok(html, 'the batch is listed')
  assert.match(html, /2 of 2 passed · 2 commits/)
  assert.doesNotMatch(html, /Committed tree|Metering/)
})

test('a committed tree the kit did not verify says so, with its reason and the exception when one was given', t => {
  const html = pageOf(t)
  assert.match(card(html, 'rw-unverified'), />Committed tree: not verified \(no command was run\)</)
  assert.match(card(html, 'rw-excused'), />Committed tree: not verified \(no command was run\), exception: checks run by CI</)
})

test('a tree no record can say anything of is unknown, with the reason', t => {
  assert.match(card(pageOf(t), 'rw-unknown'), />Committed tree: unknown \(commit\.json and abandoned\.json are both missing\)</)
})

test('a batch settled as not metered gives the reason', t => {
  const html = card(pageOf(t), 'rw-unmetered')
  assert.match(html, />Metering: not metered \(transcripts gone\)</)
  assert.doesNotMatch(html, /Committed tree/)
})

test('an aborted batch that made commits says how many of its tickets were committed', t => {
  const html = pageOf(t)
  const aborted = card(html, 'rw-aborted')
  assert.match(aborted, /committed 1 of 3 tickets/)
  assert.doesNotMatch(aborted, /0 commits/, 'no count that contradicts the commits it made')
  assert.match(aborted, />Committed tree: unknown \(the batch was aborted after commits were made; only commit\.json records whether a committed tree was verified\)</)
  assert.match(aborted, /archived after commits/)
  assert.doesNotMatch(aborted, /without commit/, 'no claim that nothing was committed')
  const none = card(html, 'rw-aborted-none')
  assert.match(none, /archived without commit<[^]*0 commits/)
  assert.doesNotMatch(none, /Committed tree|committed \d+ of/)
})

test('the batch shown says an abort after commits as that, in its banner, its closing step and its event, and never as without commit', t => {
  const html = pageOf(t, [RUNS[5]])
  const banner = /<div class="pm-banner"[^]*?<\/div>/.exec(html)?.[0] ?? '', step = /<button class="node[^>]*data-select-node="commit"[^]*?<\/button>/.exec(html)?.[0] ?? '', panel = /<section class="inspector" data-panel="commit"[^]*?<\/section>/.exec(html)?.[0] ?? ''
  assert.match(banner, /<strong>Batch archived after 1 of 3 tickets were committed<\/strong>/)
  assert.match(step, /aria-label="Closing commit: Archived after commits"[^]*1 of 3 tickets/)
  assert.match(panel, /Archived after commits<[^]*Batch archived after 1 of 3 tickets were committed[^]*<dt>Commits<\/dt><dd>1 of 3 tickets<\/dd>/)
  for (const part of [banner, step, panel]) assert.doesNotMatch(part, /without commit/i)
  const none = pageOf(t, [RUNS[6]])
  assert.match(none, /<strong>Batch archived without commit<\/strong>/)
  assert.match(none, /aria-label="Closing commit: Archived without commit"/)
})

test('an abort after commits is said as that when after.json is missing or damaged: the abandoned record still counts the commits', t => {
  for (const run of [without(RUNS[5], 'after'), damaged(RUNS[5], 'after')]) {
    const shown = pageOf(t, [run]), listed = card(pageOf(t, [RUNS[0], run]), 'rw-aborted')
    assert.match(shown, /<strong>Batch archived after 1 ticket was committed<\/strong>/)
    assert.match(shown, /aria-label="Closing commit: Archived after commits"/)
    assert.match(listed, /archived after commits<[^]*committed 1 ticket</)
    for (const part of [shown, listed]) assert.doesNotMatch(part, /without commit|\b0 commits/i)
  }
})

test('the closing step of an abort after commits says so when the batch kept its list of the commits it made', t => {
  const html = pageOf(t, [RUNS[5]], inst => writeFileSync(join(inst, 'batches', 'rw-aborted', 'commits.json'), JSON.stringify({ commits: [{ ticket: 'T-1', sha: 'f'.repeat(40) }] })))
  const step = /<button class="node[^>]*data-select-node="commit"[^]*?<\/button>/.exec(html)?.[0] ?? ''
  assert.match(step, /aria-label="Closing commit: Archived after commits"[^]*1 of 3 tickets/)
})

test('the batch shown gives the same facts in its details, and only when they say something', t => {
  const unmetered = details(pageOf(t, [RUNS[0], RUNS[4]]))
  assert.match(unmetered, /<dt>Metering<\/dt><dd>not metered \(transcripts gone\)<\/dd>/)
  assert.doesNotMatch(unmetered, /Committed tree/)
  assert.match(details(pageOf(t, [RUNS[5]])), /<dt>Committed tree<\/dt><dd>unknown \([^<]*\)<\/dd>[^]*<dt>Committed<\/dt><dd>1 of 3 tickets<\/dd>/)
  assert.doesNotMatch(details(pageOf(t, [RUNS[0]])), /Committed tree|Metering/)
})

test('the evidence of a batch whose committed tree was not verified does not call its command runs a re-run on that tree', t => {
  // The panel holds a section per ticket: it ends where the next panel starts.
  const evidence = html => /id="more-review"[^]*?id="more-batch"/.exec(html)?.[0] ?? ''
  const unverified = evidence(pageOf(t, [withKitRun(RUNS[1])]))
  assert.match(unverified, /Kit run before the commit \(whole batch\); the committed tree was not verified/)
  assert.doesNotMatch(unverified, /re-run on the committed tree/)
  assert.match(evidence(pageOf(t, [withKitRun(RUNS[0])])), /Kit re-run on the committed tree \(whole batch\)/)
})

// A closed and committed batch, the latest of two, with every record the page reads but abandoned.json, which the abort below holds.
const FULL = withAfter(archived({ runId: 'rw-broken', openedAt: opened(20), args: { rounds: 1, maxAttemptsPerTicket: 1, plan: [{ ticket: 'T-1', agentType: 'sample-worker-exec', verifierAgentType: 'sample-worker-check' }] },
  afterTickets: [{ id: 'T-1', status: 'passed', changedPaths: ['src/T-1.txt'], review: { required: ['security'] } }] }), { closedAt: '2026-11-20T10:00:00.000Z' })
const ABORT = abandonedAt(archived({ runId: 'rw-broken', openedAt: opened(20), aborted: true }), opened(20))
const recordFile = (inst, name) => join(inst, 'batches', 'rw-broken', name)
const fill = (inst, more = {}) => Object.entries({ 'reviews.json': { runId: 'rw-broken', entries: [] }, ...more }).forEach(([name, body]) => writeFileSync(recordFile(inst, name), JSON.stringify(body)))
const brokenPage = (t, name, run = FULL, more) => pageOf(t, [RUNS[0], run], inst => { fill(inst, more); writeFileSync(recordFile(inst, name), '{"stage":') })
const absentPage = (t, name, run = FULL) => pageOf(t, [RUNS[0], run], inst => { fill(inst); rmSync(recordFile(inst, name), { force: true }) })
const fact = (html, label) => new RegExp(`<dt>${label}</dt><dd>([^]*?)</dd>`).exec(details(html))?.[1] ?? ''
const stepOf = (html, key) => new RegExp(`<button class="node[^>]*data-select-node="${key}"[^]*?</button>`).exec(html)?.[0] ?? ''
const notReadable = name => new RegExp(`batches/rw-broken/${name.replace('.', '\\.')} is not readable: `)

for (const [name, run] of [['batch.json', FULL], ['after.json', FULL], ['return.json', FULL], ['commit.json', FULL], ['commits.json', FULL], ['reviews.json', FULL], ['abandoned.json', ABORT]])
  test(`a ${name} that is not JSON leaves the page drawn and is named as a record of its batch; one that is absent is not`, t => {
    const html = brokenPage(t, name, run)
    assert.match(html, /<\/html>\s*$/)
    assert.match(/<span>Batch records: unknown \([^<]*/.exec(card(html, 'rw-broken'))?.[0] ?? '', notReadable(name))
    assert.doesNotMatch(card(html, 'rw-clean'), /Batch records/)
    if (name !== 'batch.json') assert.match(fact(html, 'Batch records'), notReadable(name))
    assert.doesNotMatch(absentPage(t, name, run), /is not readable/)
  })

test('a batch whose batch.json is not JSON is listed without a ticket count, and the batch view gives the reason in place of its figures', t => {
  const html = brokenPage(t, 'batch.json')
  assert.match(card(html, 'rw-broken'), /1 of \? passed/)
  assert.doesNotMatch(card(html, 'rw-broken'), /1970|of 0 passed/)
  assert.match(/<div class="notice" data-batch-state="unavailable">[^]*?<\/div>/.exec(html)?.[0] ?? '', notReadable('batch.json'))
  assert.doesNotMatch(html, /Last executed|Current execution/)
})

test('a batch whose after.json is not JSON is not shown as still running, nor its close as not reached', t => {
  const html = brokenPage(t, 'after.json', without(without(FULL, 'commit'), 'settlement'))
  assert.match(card(html, 'rw-broken'), /data-phase="closed"[^]*\? of 1 passed/)
  assert.doesNotMatch(html, /Current execution|batch not closed yet/)
  assert.match(fact(html, 'Closed'), notReadable('after.json'))
  assert.match(fact(html, 'Run time'), notReadable('after.json'))
  assert.doesNotMatch(fact(html, 'Run time'), /data-tick/)
  for (const key of ['review', 'commit']) assert.match(stepOf(html, key), /data-node-state="unreadable"[^]*Unavailable/)
})

test('a batch whose return.json is not JSON shows no step as not started, running or dispatched, and gives the reason', t => {
  const started = resealed(FULL.records.settlement, { ticketRecords: [{ ticketId: 'T-1', journal: { events: [{ assignmentId: 'T-1.exec.1', type: 'start' }] } }] })
  const html = brokenPage(t, 'return.json', { ...without(FULL, 'commit'), records: { ...FULL.records, commit: { state: 'missing' }, settlement: started } })
  for (const key of ['0.exec', '0.check']) {
    assert.match(stepOf(html, key), /data-node-state="unreadable"[^]*Unavailable/)
    assert.doesNotMatch(stepOf(html, key), /Not dispatched/)
  }
  assert.doesNotMatch(html, /no engine result yet|no worker result yet|no verifier result yet|no worker call logged yet/)
  assert.match(fact(html, 'Guardian verdict'), notReadable('return.json'))
})

test('a commit record that is not JSON never reads as nothing committed', t => {
  for (const name of ['commit.json', 'commits.json']) {
    const html = brokenPage(t, name, name === 'commit.json' ? FULL : without(FULL, 'commit'))
    assert.match(card(html, 'rw-broken'), /\? commits/)
    assert.doesNotMatch(html, /awaiting commit|<dt>Commits?<\/dt><dd>none/)
    assert.match(stepOf(html, 'commit'), /data-node-state="unreadable"/)
    assert.match(fact(html, 'Delivery'), notReadable(name))
  }
})

test('one commit record that is not JSON leaves the count to the other', t => {
  const html = brokenPage(t, 'commit.json', FULL, { 'commits.json': { commits: [{ ticket: 'T-1', sha: 'f'.repeat(40) }] } })
  assert.match(card(html, 'rw-broken'), /· 1 commit</)
  assert.match(stepOf(html, 'commit'), /data-node-state="done"/)
})

test('verdicts in a reviews.json that is not JSON are unavailable, not awaited', t => {
  const html = brokenPage(t, 'reviews.json')
  assert.match(stepOf(html, 'review'), /data-node-state="unreadable"/)
  assert.match(/<section class="inspector" data-panel="review"[^]*?<\/section>/.exec(html)[0], notReadable('reviews.json'))
  assert.doesNotMatch(html, /awaiting verdict/)
  assert.match(absentPage(t, 'reviews.json'), /awaiting verdict/)
})

test('an abandoned.json that is not JSON gives no commit count', t => {
  assert.match(card(brokenPage(t, 'abandoned.json', ABORT), 'rw-broken'), /\? commits/)
})

const ROOT_FILES = { 'batch.json': 'rw-batch.json', 'after.json': 'rw-batch-after.json', 'return.json': 'rw-batch-return.json' }
for (const [name, file] of Object.entries(ROOT_FILES)) test(`a ${file} that is not JSON leaves the page of the open batch drawn and is named`, t => {
  const html = pageOf(t, [RUNS[0]], inst => {
    for (const [key, record] of [['batch.json', FULL.records.batch], ['after.json', FULL.records.after], ['return.json', FULL.records.result]]) writeFileSync(join(inst, ROOT_FILES[key]), key === name ? '{"stage":' : JSON.stringify(record.value))
  })
  assert.match(html, /<\/html>\s*$/)
  assert.match(html, new RegExp(`Batch records: unknown \\([^<]*${file.replace('.', '\\.')} is not readable: `))
})
