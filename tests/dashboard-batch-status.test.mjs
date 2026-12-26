// What the dashboard says of each batch's committed tree, metering and abort, as rw-batch.mjs status reads them from the sealed records.
// Synthetic records only: the ids, times and reasons below are invented.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { collect } from '../src/dashboard/collect.mjs'
import { page } from '../src/dashboard/page.mjs'
import { render } from '../src/dashboard/render.mjs'
import { STRINGS as S } from '../src/dashboard/strings.mjs'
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
const FULL = withAfter(archived({ runId: 'rw-broken', openedAt: opened(20), args: { rounds: 1, maxAttemptsPerTicket: 1, plan: [{ ticket: 'T-1', agentType: 'sample-worker-exec', verifierAgentType: 'sample-worker-check', brief: 'Sample brief.' }] },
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
  assert.match(card(html, 'rw-broken'), /data-phase="unknown"[^]*\? of 1 passed/)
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

const change = (run, key, body) => ({ ...run, records: { ...run.records, [key]: read({ ...run.records[key].value, ...body }) } })
const oneOf = (body, more = {}) => archived({ runId: 'rw-broken', openedAt: opened(20), args: FULL.records.batch.value.args, ...more, afterTickets: [{ id: 'T-1', changedPaths: ['src/T-1.txt'], ...body }] })
const CLOSED_AT = { closedAt: '2026-11-20T10:00:00.000Z' }
const PROGRESS = { 'commits.json': { commits: [{ ticket: 'T-1', sha: 'f'.repeat(40) }] } }, NO_PROGRESS = { 'commits.json': { commits: [] } }
const COMMITTED = withAfter(FULL, { verification: { commands: [{ command: 'npm test', exit: 0 }] } })
const CLOSED = without(COMMITTED, 'commit')
const HELD = without(withAfter(oneOf({ status: 'not-passed' }), CLOSED_AT), 'commit')
const FAILED = [{ iter: 1, ticket: 'T-1', attempts: 1, workerStatus: 'terminal_stop', verificationStatus: 'failed', workerTokens: 10, verifierTokens: 5, needsFixRetest: true, priorAttempts: [] }]
const HALTED = change(without(without(withAfter(oneOf({ status: 'not-passed' }, { results: FAILED, halt: 'terminal-stop at iter 1' }), CLOSED_AT), 'commit'), 'settlement'), 'result', { haltRequiresAcknowledgement: true })
const HALTED_THEN_ARCHIVED = { ...HALTED, records: { ...HALTED.records, abandoned: ABORT.records.abandoned } }
const ABORT_AFTER_ONE = abandonedAt(archived({ runId: 'rw-broken', openedAt: opened(20), aborted: true, made: ['T-1'] }), opened(20))
const RETURNED = without(without(CLOSED, 'after'), 'settlement'), OPENED = without(RETURNED, 'result')

// The kit writes the journal after the run, each start with its close.
const journal = outcome => [{ ticketId: 'T-1', journal: { events: [{ assignmentId: 'T-1.exec.1', type: 'prepare' }, { assignmentId: 'T-1.exec.1', type: 'start' }, { assignmentId: 'T-1.exec.1', type: 'close', outcome }] } }]
const SETTLED_ONLY = change(without(CLOSED, 'result'), 'settlement', { ticketRecords: journal('candidate') })

// Two planned tickets, the first committed so far.
const HALFWAY = without(withAfter(archived({ runId: 'rw-broken', openedAt: opened(20), args: FULL.records.batch.value.args, tickets: ['T-1', 'T-2'] }), { ...CLOSED_AT, commits: [{ ticket: 'T-1' }, { ticket: 'T-2' }] }), 'commit')
const BOTH = { 'commits.json': { commits: ['T-1', 'T-2'].map(ticket => ({ ticket, sha: 'f'.repeat(40) })) } }
const TO_ABORT = withAfter({ ...HALTED, records: { ...HALTED.records, settlement: FULL.records.settlement, commit: FULL.records.commit } }, { next: ['Abort the sample batch.'] })
const HALTED_TO_ABORT = without(without(TO_ABORT, 'commit'), 'settlement')
const ABORTED_AS_TOLD = { ...HALTED_TO_ABORT, records: { ...HALTED_TO_ABORT.records, abandoned: resealed(ABORT.records.abandoned, { archivedAt: '2026-11-20T11:00:00.000Z', next: 'Open the sample batch again.' }) } }

// What the page says of the broken batch alone, without the footer, whose age always counts.
const saidOf = html => html.slice(html.indexOf('<body>')).replace(card(html, 'rw-clean'), '').replace(/<footer[^]*?<\/footer>/, '')
const evidenceOf = html => /id="more-review"[^]*?id="more-batch"/.exec(html)?.[0] ?? ''
const TICKING = 'data-tick='
const phase = key => ` · ${S.batchPhase[key]}</span>`, step = (key, state) => `aria-label="${S.nodeTitle[key]}: ${S.nodeState[state]}"`

test('a ticket whose close record is not JSON is not shown as accepted, in the ticket or in the count', t => {
  const html = brokenPage(t, 'after.json', CLOSED)
  assert.ok(!html.includes(S.ticketStatus.accepted))
  assert.match(html, new RegExp(`data-status="unreadable">${S.unavailable}<`))
  assert.match(fact(html, 'Accepted'), notReadable('after.json'))
  assert.match(fact(absentPage(t, 'after.json', CLOSED), 'Accepted'), />1</, 'before the close the engine result counts')
  assert.ok(absentPage(t, 'after.json', CLOSED).includes(S.ticketStatus.accepted))
})

test('an abandoned.json that is not JSON stops the wait for the PM and leaves the outcome of the batch unknown', t => {
  assert.match(fact(brokenPage(t, 'reviews.json', HALTED), 'Waiting for PM'), /data-tick/, 'the wait counts while the batch is not archived')
  assert.match(fact(brokenPage(t, 'abandoned.json', HALTED), 'Waiting for PM'), notReadable('abandoned.json'))
  const html = brokenPage(t, 'abandoned.json', ABORT, PROGRESS)
  assert.match(card(html, 'rw-broken'), new RegExp(` · ${S.unavailable}</span>[^]*· 1 commit<`))
  assert.doesNotMatch(saidOf(html), /without commit/i)
  assert.match(stepOf(html, 'commit'), /data-node-state="unreadable"[^]*1 of 1 tickets/)
})

test('a commits.json that is not JSON is not a batch closed and not committed', t => {
  const html = card(brokenPage(t, 'commits.json', CLOSED), 'rw-broken')
  assert.match(html, new RegExp(` · ${S.unavailable}</span>[^]*\\? commits`))
  assert.ok(card(absentPage(t, 'commits.json', CLOSED), 'rw-broken').includes(phase('closed')))
})

test('a batch archived with a commits.json that is not JSON says without commit only when the archive lists none made', t => {
  const none = saidOf(brokenPage(t, 'commits.json', ABORT))
  assert.ok(none.includes(phase('archived')) && none.includes('0 commits'))
  const one = brokenPage(t, 'commits.json', ABORT_AFTER_ONE)
  assert.doesNotMatch(saidOf(one), /without commit/i)
  assert.match(evidenceOf(one), new RegExp(`<dt>Commit</dt><dd>${S.unavailable}<`))
  const unlisted = saidOf(brokenPage(t, 'commits.json', change(ABORT, 'abandoned', { commitsMade: undefined })))
  assert.match(unlisted, /\? commits/)
  assert.doesNotMatch(unlisted, /without commit/i)
})

test('a commit.json that is not JSON does not call the kit run a re-run on the committed tree', t => {
  for (const more of [{}, PROGRESS]) {
    const html = evidenceOf(brokenPage(t, 'commit.json', COMMITTED, more))
    assert.ok(html.includes(S.record.ranUnknown))
    assert.doesNotMatch(html, /re-run on the committed tree/)
  }
  assert.ok(evidenceOf(absentPage(t, 'commit.json', COMMITTED)).includes(S.record.ranUnknown))
})

test('a closing commit with a ticket whose close cannot be read is not done, and keeps the count it knows', t => {
  const readable = pageOf(t, [RUNS[0], HALFWAY], inst => fill(inst, PROGRESS))
  assert.match(stepOf(readable, 'commit'), /data-node-state="waiting"[^]*1 of 2 tickets/)
  assert.match(stepOf(brokenPage(t, 'after.json', HALFWAY, PROGRESS), 'commit'), /data-node-state="unreadable"[^]*1 of 2 tickets/)
  assert.match(stepOf(brokenPage(t, 'after.json', HALFWAY, BOTH), 'commit'), /data-node-state="done"[^]*2 of 2 tickets/)
})

test('a batch whose close record cannot be read gives no run time, though it was archived later', t => {
  assert.match(fact(pageOf(t, [RUNS[0], ABORTED_AS_TOLD]), 'Run time'), />1 h 0 min</)
  assert.match(fact(brokenPage(t, 'after.json', ABORTED_AS_TOLD), 'Run time'), notReadable('after.json'))
  assert.match(fact(absentPage(t, 'after.json', ABORTED_AS_TOLD), 'Run time'), />2 h 0 min</, 'a batch archived before it closed ends at its archive')
})

test('the next step of the close is not given when it is unreadable whether the batch was archived since', t => {
  const banner = html => /<div class="pm-banner"[^]*?<\/div>/.exec(html)?.[0] ?? ''
  assert.match(banner(pageOf(t, [RUNS[0], ABORTED_AS_TOLD])), /Next: Open the sample batch again\./)
  const broken = brokenPage(t, 'abandoned.json', ABORTED_AS_TOLD)
  assert.ok(!broken.includes('Abort the sample batch.'))
  assert.match(banner(broken), new RegExp(`Next: [^]*${S.unavailable}[^]*${notReadable('abandoned.json').source}`))
  assert.match(banner(absentPage(t, 'abandoned.json', ABORTED_AS_TOLD)), /Next: Abort the sample batch\./)
})

test('the reviews of a smoke batch are left out of the reviewer table, readable or not', t => {
  const smoke = archived({ runId: 'rw-broken', openedAt: opened(20), tickets: ['SMOKE-1'] })
  assert.deepEqual(yieldProblems(t, smoke), [])
  assert.deepEqual(yieldProblems(t, FULL), ['batches/rw-broken/reviews.json'])
})
function yieldProblems(t, run) {
  let found
  pageOf(t, [run], inst => { writeFileSync(recordFile(inst, 'reviews.json'), '{"stage":'); found = collect(inst, OPTS).reviewYield.problems })
  return found
}

test('a batch.json that is not JSON is named under Batch records when it is the only batch, and the archive is not called empty', t => {
  const html = pageOf(t, [FULL], inst => writeFileSync(recordFile(inst, 'batch.json'), '{"stage":'))
  assert.match(card(html, 'rw-broken'), new RegExp(`${S.record.records}: unknown \\([^<]*${notReadable('batch.json').source}`))
  assert.ok(!html.includes(S.first.none))
  assert.doesNotMatch(pageOf(t, [FULL]), /data-more="history"/, 'one readable batch needs no list')
})

test('a batch that cannot be placed in time leaves it unknown which batch ran last', t => {
  const html = brokenPage(t, 'batch.json', ['after', 'commit', 'settlement'].reduce(without, FULL))
  assert.match(html, /data-run="rw-clean"/)
  assert.ok(!html.includes(S.pill['last-executed']))
})

test('a settlement that is not JSON does not say the journal holds no event', t => {
  assert.doesNotMatch(brokenPage(t, 'settlement.json'), /No journal event/)
  assert.match(absentPage(t, 'settlement.json'), /No journal event/)
})

test('a settlement that is not JSON does not say a step had no settled call, nor that it did not start', t => {
  const html = brokenPage(t, 'settlement.json', without({ ...RETURNED, records: { ...RETURNED.records, after: FULL.records.after, settlement: FULL.records.settlement } }, 'result'))
  assert.doesNotMatch(html, /no settled call/)
  assert.match(stepOf(html, '0.exec'), /data-node-state="unreadable"/)
  assert.match(stepOf(absentPage(t, 'settlement.json', without(CLOSED, 'result')), '0.exec'), /data-node-state="pending"/)
})

test('an instance total over a settlement that is not JSON is unavailable', t => {
  const totalled = (run, totalTokens) => change(run, 'settlement', { run: { totalTokens } })
  const total = prepare => fact(pageOf(t, [totalled(RUNS[0], 100), totalled(FULL, 20)], prepare), S.instanceTokens)
  assert.match(total(), />120</)
  assert.match(total(inst => writeFileSync(recordFile(inst, 'settlement.json'), '{"stage":')), new RegExp(S.unavailable))
})

test('a step in a record that is not JSON is not shown as waiting for the owner', t => {
  const todo = { schemaVersion: 1, items: [{ id: 1, kind: 'other', title: 'Sample step', why: 'Sample reason', askedAt: opened(20), doneAt: null, blocks: [{ step: 'commit' }], steps: [{ text: 'Do it' }] }] }
  const shown = name => pageOf(t, [CLOSED], inst => { fill(inst); writeFileSync(join(inst, 'owner-todo.json'), JSON.stringify(todo)); if (name) writeFileSync(recordFile(inst, name), '{"stage":') })
  assert.match(stepOf(shown(null), 'commit'), new RegExp(S.awaitingOwner))
  assert.match(stepOf(shown('commits.json'), 'commit'), new RegExp(S.unavailable))
})

// Per record: every claim it supports. The readable pages below show each one; no page with that record broken may.
const CLAIMS = {
  'batch.json': [phase('open'), S.pill['last-executed'], S.pill.running, S.ticketStatus.accepted],
  'after.json': [phase('closed'), phase('open'), S.pill.running, S.ticketStatus.accepted, S.ticketStatus.held, S.closeNote.held(), S.record.ranOnCommitted, step('review', 'waiting'), step('review', 'pending'), step('review', 'skipped'), 'Batch closed', 'batch not closed yet', TICKING],
  'return.json': [phase('returned'), phase('open'), S.pill.running, S.ticketStatus.blocked, S.ticketStatus.unrecorded, S.pmPending, step('exec', 'done'), step('exec', 'pending'), step('exec', 'blocked'), step('check', 'done'), step('check', 'pending'), S.notDispatched, 'no engine result yet', TICKING],
  'reviews.json': [step('review', 'waiting'), step('review', 'done'), step('review', 'pending'), 'awaiting verdict'],
  'commit.json': [phase('closed'), S.ticketStatus.accepted, S.ticketStatus.held, S.record.ranOnCommitted, step('commit', 'pending'), '· 0 commits', '<dt>Commits</dt><dd>none', '<dt>Commit</dt><dd>none', 'no commit to deliver', TICKING],
  'commits.json': [phase('closed'), S.ticketStatus.accepted, S.ticketStatus.held, S.record.ranOnCommitted, step('commit', 'pending'), '· 0 commits', '<dt>Commits</dt><dd>none', '<dt>Commit</dt><dd>none', 'no commit to deliver', TICKING],
  'abandoned.json': [phase('archived'), phase('closed'), phase('committed'), S.record.archivedPhase, S.archivedNote, S.record.archivedAfter(1, 1), step('commit', 'archived'), `aria-label="${S.nodeTitle.commit}: ${S.record.archivedStep}"`, step('commit', 'pending'), step('commit', 'done'), S.ticketStatus.accepted, S.ticketStatus.held, TICKING],
}
const REVIEWED = { 'reviews.json': { runId: 'rw-broken', entries: [{ reviewer: 'security', attempt: 1, briefAttempt: 1, outcome: 'accepted', tickets: [{ id: 'T-1', verdict: 'passed' }] }] } }
// [what stands beside the record, the run, more files]
const SIBLINGS = {
  committed: [COMMITTED], 'committed and reviewed': [COMMITTED, REVIEWED], closed: [CLOSED], 'closed, a commit in progress': [CLOSED, PROGRESS], 'closed, none in progress': [CLOSED, NO_PROGRESS],
  'committed, a commit in progress': [COMMITTED, PROGRESS], held: [HELD], halted: [HALTED], 'halted, then archived': [HALTED_THEN_ARCHIVED], aborted: [ABORT], 'aborted after a commit': [ABORT_AFTER_ONE], 'aborted, a commit in progress': [ABORT, PROGRESS],
  'halfway committed': [HALFWAY, PROGRESS], 'halted, to abort': [HALTED_TO_ABORT], 'aborted as told': [ABORTED_AS_TOLD],
  returned: [RETURNED], opened: [OPENED], 'settled, no return': [SETTLED_ONLY], 'no review required': [withAfter(oneOf({ status: 'passed' }), CLOSED_AT)],
}
// A claim another readable record makes by itself: a verified commit.json, or an archive that lists no commit made.
const NONE_MADE = [S.ticketStatus.accepted, '· 0 commits', '<dt>Commits</dt><dd>none', '<dt>Commit</dt><dd>none', 'no commit to deliver']
const provenBeside = (name, { records: { commit, abandoned } }) => [
  ...(name !== 'commit.json' && commit.value ? [S.record.ranOnCommitted] : []),
  ...(['commit.json', 'commits.json'].includes(name) && abandoned.value?.commitsMade.length === 0 ? NONE_MADE : []),
]
for (const [name, claims] of Object.entries(CLAIMS)) for (const [state, [run, more]] of Object.entries(SIBLINGS)) test(`a ${name} that is not JSON supports no claim: ${state}`, t => {
  const said = saidOf(brokenPage(t, name, run, more)), proven = provenBeside(name, run)
  assert.deepEqual(claims.filter(claim => said.includes(claim) && !proven.includes(claim)), [])
})

test('every claim in the table is one a page with readable records makes', t => {
  const pages = Object.values(SIBLINGS).map(([run, more]) => saidOf(pageOf(t, [RUNS[0], run], inst => fill(inst, more))))
  assert.deepEqual([...new Set(Object.values(CLAIMS).flat())].filter(claim => !pages.some(said => said.includes(claim))), [])
})

test('a readable commit.json settles the commits beside a commits.json that is not JSON', t => {
  const html = brokenPage(t, 'commits.json', COMMITTED)
  assert.ok(card(html, 'rw-broken').includes(phase('committed')) && card(html, 'rw-broken').includes('· 1 commit<'))
  assert.ok(html.includes(S.ticketStatus.committed) && evidenceOf(html).includes(S.record.ranOnCommitted))
})

// What the page states of the batch: a labelled step, a labelled figure, or a run of text, each split at its dots. The figures over all batches have their own coverage note.
const partsOf = said => said.split(/(?:^|\s)·(?:\s|$)/).map(part => part.trim()).filter(Boolean)
function statementsOf(html) {
  const text = part => part.replace(/<[^>]*>/g, '\u0000').split('\u0000').map(run => run.trim()).filter(Boolean)
  const shown = html.includes('data-run="rw-broken"') ? saidOf(html).slice(saidOf(html).indexOf('<div class="projectline">')) : card(html, 'rw-broken')
  const body = shown.replace(/<section class="first[^]*?<\/section>/, '').replace(/<section class="more-panel" id="more-quota"[^]*/, '').replace(/<(a|span) class="artifact[^]*?<\/\1>/g, '')
  const facts = [...body.matchAll(/<dt>([^]*?)<\/dt><dd[^>]*>([^]*?)<\/dd>/g)].flatMap(([, label, value]) => partsOf(text(value).join(' ')).map(part => `${label}: ${part}`))
  const steps = [...body.matchAll(/<button class="node[^>]*data-select-node="([^"]*)"[^>]*aria-label="([^"]*)"/g)].map(([, id, label]) => `${id} ${label}`)
  return new Set([...facts, ...steps, ...text(body.replace(/<dl[^]*?<\/dl>/g, '')).flatMap(partsOf)])
}
const UNKNOWN = new RegExp(`${S.unavailable}|is not readable|unknown|:$|^\\? of \\? passed$`)
// A part that holds "?" is known around it: the readable page states the same with a value there.
const statedIn = (readable, part) => readable.has(part) || (part.includes('?') && [...readable].some(line => new RegExp(`^${part.split('?').map(RegExp.escape).join('.+').replace(/commits$/, 'commits?')}$`).test(line)))
// What the unreadable record may hold where the state gives it none: the bodies the kit could have written beside the others.
function readableBodies(name, { records }) {
  const passed = (records.after.value?.tickets ?? records.result.value?.results ?? []).filter(item => [item.status, item.verificationStatus].includes('passed')).map(item => item.id ?? item.ticket)
  const list = tickets => ({ commits: tickets.map(ticket => ({ ticket, sha: 'f'.repeat(40) })) }), aborted = records.abandoned.value, archivedList = list(aborted?.commitsMade?.length ? ['T-1'] : [])
  return { 'after.json': [COMMITTED.records.after.value], 'return.json': [FULL.records.result.value], 'commit.json': [{ ...COMMITTED.records.commit.value, ...(aborted ? archivedList : list(passed)) }],
    'commits.json': aborted ? [archivedList] : [list(passed), ...(records.commit.value ? [] : [list([])])], 'abandoned.json': [ABORTED_AS_TOLD.records.abandoned.value], 'settlement.json': [FULL.records.settlement.value] }[name]
}
const RECORD_KEYS = { 'batch.json': 'batch', 'after.json': 'after', 'return.json': 'result', 'commit.json': 'commit', 'abandoned.json': 'abandoned', 'settlement.json': 'settlement' }
// Said less exactly, or by another record: the role in place of the reviewers' names, the commits an archive lists without the ticket count, its next step, the tree a commit.json verified, and that no return.json is there.
const saidBeside = (name, { records: { commit, abandoned, result } }) => [
  ...(['after.json', 'reviews.json'].includes(name) ? [S.nodeRole.review, `Executor: ${S.nodeRole.review}`] : []),
  ...(name === 'after.json' && abandoned.value?.commitsMade.length ? ['1 ticket', 'committed 1 ticket', 'Commits: 1 ticket', 'Committed: 1 ticket', S.record.archivedAfter(1, null)] : []),
  ...(name !== 'commit.json' && commit.value ? [S.record.ranOnCommitted] : []),
  ...(['commit.json', 'commits.json'].includes(name) && abandoned.value ? [abandoned.value.next ?? 'not recorded: abandoned.json next', `Next: ${abandoned.value.next ?? 'not recorded'}`] : []),
  ...(name === 'settlement.json' && !result.value ? ['no worker result yet'] : []),
]
for (const name of [...Object.keys(CLAIMS), 'settlement.json']) for (const [state, [run, more]] of Object.entries(SIBLINGS)) test(`a page with an unreadable ${name} states nothing its readable page does not: ${state}`, t => {
  // An archive says itself what was committed, so the list beside it is one that agrees with it.
  const own = name === 'reviews.json' || (more?.[name] && !run.records.abandoned.value) || run.records[RECORD_KEYS[name]]?.state === 'read'
  const said = [...statementsOf(brokenPage(t, name, run, more))].filter(line => !UNKNOWN.test(line) && !saidBeside(name, run).includes(line))
  const bodies = own ? [null] : readableBodies(name, run)
  assert.ok(bodies?.length, 'there is a readable page to compare with')
  for (const body of bodies) {
    const readable = statementsOf(pageOf(t, [RUNS[0], run], inst => fill(inst, { ...more, ...(body ? { [name]: body } : {}) })))
    assert.ok(readable.size > 5 && (name === 'batch.json' || said.length > 5))
    assert.deepEqual(said.filter(line => !statedIn(readable, line)), [])
  }
})

const VERDICT = { summary: 'The check ran.', failures: [], commandsRun: [{ command: 'npm test', exitCode: 0 }] }
// [what the agent returned, the engine's record of it, what the step shows of it]
const MALFORMED = [
  ['a file that is null', { workerStatus: 'invalid_worker_result', verificationStatus: 'failed', worker: { outcome: 'Moved it.', filesTouched: [null] }, verifier: VERDICT }, 'exec', 'failed', /Moved it\./],
  ['a worker report that is a text', { workerStatus: 'invalid_worker_result', verificationStatus: 'failed', worker: 'I am done', verifier: VERDICT }, 'exec', 'failed', /Files touched: none/],
  ['an exit code that is a text', { workerStatus: 'succeeded', verificationStatus: 'failed', worker: { outcome: 'Moved it.' }, verifier: { ...VERDICT, commandsRun: [{ command: 'npm test', exitCode: '0' }] } }, 'exec', 'done', /Moved it\./],
]
const panelOf = (html, id) => new RegExp(`<section class="inspector" data-panel="${id.replace('.', '\\.')}"[^]*?</section>`).exec(html)?.[0] ?? ''
for (const [what, result, key, state, shown] of MALFORMED) test(`an agent's report with ${what} leaves the ticket failed and the batch readable`, t => {
  const html = pageOf(t, [RUNS[0], change(HALTED, 'result', { results: [{ ...FAILED[0], ...result }] })], fill)
  assert.doesNotMatch(html, /is not readable/)
  assert.match(html, /data-status="failed"/)
  assert.match(stepOf(html, `0.${key}`), new RegExp(`data-node-state="${state}"`))
  assert.match(panelOf(html, `0.${key}`), shown)
  assert.match(card(html, 'rw-broken'), /halted · terminal-stop at iter 1/)
})
test('a step the journal closed and no return.json records is not running: it says what the close event says', t => {
  for (const [outcome, after, state, status] of [['blocked', HELD, 'blocked', 'blocked'], ['candidate', CLOSED, 'unreadable', 'accepted']]) {
    const closed = change(without(after, 'result'), 'settlement', { ticketRecords: journal(outcome) })
    for (const [run, said] of [[closed, status], [{ ...closed, records: { ...closed.records, abandoned: ABORT.records.abandoned } }, status], [without(closed, 'after'), state]]) {
      const html = pageOf(t, [RUNS[0], run], fill)
      assert.match(stepOf(html, '0.exec'), new RegExp(`data-node-state="${state}"[^]*Attempt 1<`))
      assert.match(panelOf(html, '0.exec'), new RegExp(`Last journal event: Closed: ${outcome}<`))
      assert.match(html, new RegExp(`data-status="${said}"`))
      assert.doesNotMatch(html, /Worker at work/)
    }
  }
})
test('a check the journal closed says its verdict, unless its worker was blocked, and a retried step its last attempt', t => {
  for (const [outcome, exec, check] of [['candidate', 'unreadable', 'failed'], ['blocked', 'blocked', 'unreadable']]) {
    const events = [...journal('candidate')[0].journal.events, ...['check.1 fail', `exec.2 ${outcome}`, 'check.2 fail'].map(text => text.split(' ')).flatMap(([step, said]) => [{ assignmentId: `T-1.${step}`, type: 'start' }, { assignmentId: `T-1.${step}`, type: 'close', outcome: said }])]
    const html = pageOf(t, [RUNS[0], change(SETTLED_ONLY, 'settlement', { ticketRecords: [{ ticketId: 'T-1', journal: { events } }] })], fill)
    assert.match(stepOf(html, '0.exec'), new RegExp(`data-node-state="${exec}"[^]*Attempt 2<`))
    assert.match(stepOf(html, '0.check'), new RegExp(`data-node-state="${check}"`))
    assert.match(panelOf(html, '0.exec'), new RegExp(`Last journal event: Closed: ${outcome}<`))
  }
})
test('a batch that closed shows no step at work, though only the tool log tells of its steps', t => {
  const log = JSON.stringify({ at: '2026-11-20T09:10:00.000Z', agentType: 'sample-worker-exec' })
  const shown = run => pageOf(t, [RUNS[0], run], inst => { fill(inst); mkdirSync(join(inst, '.claude')); writeFileSync(join(inst, '.claude/rw-write-boundary.log.jsonl'), `${log}\n`) })
  const html = shown(without(without(CLOSED, 'result'), 'settlement'))
  assert.match(stepOf(html, '0.exec'), /data-node-state="returned"/)
  assert.doesNotMatch(html, /Worker at work/)
  assert.match(stepOf(shown(SETTLED_ONLY), '0.exec'), /data-node-state="unreadable"/, 'the journal is written after the log')
})

const editRecord = (inst, name, edit) => writeFileSync(recordFile(inst, name), JSON.stringify(edit(JSON.parse(readFileSync(recordFile(inst, name), 'utf8')))))
for (const [name, run] of [['batch.json', FULL], ['after.json', FULL], ['return.json', FULL], ['commit.json', FULL], ['commits.json', FULL], ['reviews.json', FULL], ['settlement.json', FULL], ['abandoned.json', ABORT]])
  test(`a ${name} that is JSON but no object is one that cannot be read`, t => {
    for (const body of ['null', '"T-1"', '7', '[]']) {
      const html = pageOf(t, [RUNS[0], run], inst => { fill(inst); writeFileSync(recordFile(inst, name), body) })
      assert.ok(html.includes(`batches/rw-broken/${name} is not readable: not a JSON object`), body)
    }
  })

const noticeOf = html => /<div class="notice" data-batch-state="unavailable">[^]*?<\/div>/.exec(html)?.[0] ?? ''
const resealedFile = edit => record => { const { digest, ...body } = edit(record); return seal(body) }
const TWO_CLEAN = [RUNS[0], FULL]
function containedPage(t, name, edit, runs = TWO_CLEAN) {
  const reported = [], report = (folder, error) => reported.push([folder, error])
  let html
  pageOf(t, [RUNS[0]], inst => { writeArchive(inst, runs); fill(inst); editRecord(inst, name, edit); html = render(collect(inst, { ...OPTS, report }), { report }) })
  return { html, reported }
}
const healthyCard = t => card(pageOf(t, TWO_CLEAN), 'rw-clean')

test('a batch whose view cannot be built is named with the error, and every other batch is shown', t => {
  const { html, reported } = containedPage(t, 'after.json', record => ({ ...record, tickets: 'T-1' }))
  assert.match(noticeOf(html), /batches\/rw-broken cannot be shown: [^<]*is not a function/)
  assert.match(card(html, 'rw-broken'), /\? of \? passed · \? commits[^]*Batch records: unknown \([^<]*batches\/rw-broken cannot be shown: /)
  assert.equal(card(html, 'rw-clean'), healthyCard(t))
  assert.ok(reported.length && reported.every(([folder, error]) => folder === 'batches/rw-broken' && error.stack))
})
test('a batch whose view is built and cannot be drawn is named the same way', t => {
  const { html, reported } = containedPage(t, 'return.json', record => ({ ...record, results: record.results.map(result => ({ ...result, verifier: { summary: 'It ran.', failures: 'It broke.' } })) }))
  assert.match(noticeOf(html), /batches\/rw-broken cannot be shown: [^<]*is not a function/)
  assert.match(card(html, 'rw-broken'), /1 of 1 passed · 1 commit</)
  assert.equal(card(html, 'rw-clean'), healthyCard(t))
  assert.equal(reported.length, 1)
})
test('a batch that cannot be shown carries the error in its entry of the list, though the entry itself can be drawn', t => {
  const [drawn, built] = [['return.json', record => ({ ...record, results: record.results.map(result => ({ ...result, verifier: { failures: 'It broke.' } })) })], ['batch.json', record => ({ ...record, args: { ...record.args, plan: {} } })]]
  for (const [name, edit] of [drawn, built]) {
    const { html } = containedPage(t, name, edit)
    assert.match(card(html, 'rw-broken'), /1 of 1 passed · 1 commit<[^]*Batch records: unknown \([^<]*batches\/rw-broken cannot be shown: [^<]*is not a function/, name)
  }
})
test('a batch of the list that cannot be drawn is named in the list, and the batch shown stays', t => {
  const { html } = containedPage(t, 'settlement.json', resealedFile(record => ({ ...record, reason: { toString: 0 } })), [RUNS[0], archived({ runId: 'rw-broken', openedAt: opened(9), settlement: 'not-metered' })])
  assert.match(html, /data-run="rw-clean"/)
  assert.match(card(html, 'rw-broken'), /Batch records: unknown \([^<]*batches\/rw-broken cannot be shown: Cannot convert object to primitive value/)
})
test('a run the figures cannot take leaves no figure, and the reason names it', t => {
  const failedFirst = archived({ runId: 'rw-broken', openedAt: opened(20), results: [{ ...FAILED[0], needsFixRetest: false }], afterTickets: [{ id: 'T-1', status: 'not-passed', changedPaths: [] }], committed: [] })
  assert.match(pageOf(t, [RUNS[0], failedFirst]), /<strong class="figure-value num">67%</)
  for (const runs of [[RUNS[0], failedFirst], [failedFirst]]) {
    const { html } = containedPage(t, 'after.json', resealedFile(record => ({ ...record, tickets: { a: 1 } })), runs), first = /<section class="first[^]*?<\/section>/.exec(html)[0]
    assert.match(first, /The figures could not be computed: batches\/rw-broken cannot be shown: [^<]*is not a function/)
    assert.doesNotMatch(first, /data-figure=|100%/)
  }
})
test('a sealed review the reviewer table cannot take is named under it, and the reviews of the other batches count', t => {
  const verdict = (runId, tickets) => seal({ stage: 'review-verdict', runId, reviewer: 'security', attempt: 1, briefAttempt: 1, outcome: 'accepted', tickets })
  const shown = findings => pageOf(t, TWO_CLEAN, inst => {
    for (const [runId, tickets] of [['rw-clean', [{ id: 'T-1', verdict: 'rejected' }]], ['rw-broken', [{ id: 'T-1', verdict: 'passed', findings }]]]) writeFileSync(join(inst, 'batches', runId, 'reviews.json'), JSON.stringify({ runId, entries: [verdict(runId, tickets)] }))
  })
  const row = html => /<tr data-yield="security">[^]*?<\/tr>/.exec(html)?.[0] ?? ''
  assert.match(row(shown([])), /<td class="num">2/)
  assert.match(row(shown({})), /<td class="num">1/)
  assert.match(shown({}), /Not counted: batches\/rw-broken\/reviews\.json/)
})
test('the command prints the page and, on standard error, one line per contained failure with the folder and the stack', t => {
  let run
  pageOf(t, TWO_CLEAN, inst => {
    const before = readFileSync(recordFile(inst, 'after.json'), 'utf8')
    editRecord(inst, 'after.json', record => ({ ...record, tickets: 'T-1' }))
    run = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/dashboard.mjs', import.meta.url)), '--instance', inst, '--now', OPTS.now.toISOString()], { encoding: 'utf8' })
    writeFileSync(recordFile(inst, 'after.json'), before)
  })
  assert.equal(run.status, 0)
  assert.match(run.stdout, /<\/html>\s*$/)
  const lines = run.stderr.trim().split('\n')
  assert.ok(lines.every(line => /^dashboard: batches\/rw-broken cannot be shown: TypeError: .* \| at .*collect\.mjs/.test(line)), run.stderr)
  assert.equal(new Set(lines).size, lines.length)
})

// A batch with no return.json: the journal's events of the ticket, and the worker active in the tool log or not.
const events = list => list.map(text => text.split(' ')).map(([step, type, outcome]) => ({ assignmentId: `T-1.${step}.1`, type, ...(outcome ? { outcome } : {}) }))
const CLOSED_WORKER = ['exec start', 'exec close candidate']
const EVIDENCE = [
  ['a check the journal closed as failed', [...CLOSED_WORKER, 'check start', 'check close fail'], false, 'unreadable', 'failed', 'failed'],
  ['a worker the journal closed, active in the tool log', CLOSED_WORKER, true, 'unreadable', 'pending', 'unreadable'],
  ['a blocked worker, active in the tool log', ['exec start', 'exec close blocked'], true, 'blocked', 'pending', 'blocked'],
  ['a check that only started', [...CLOSED_WORKER, 'check start'], false, 'unreadable', 'running', 'checking'],
  ['a worker the journal only prepared, active in the tool log', ['exec prepare'], true, 'pending', 'pending', 'unrecorded'],
  ['a worker the journal does not name, active in the tool log', [], true, 'running', 'pending', 'running'],
]
for (const [what, list, active, exec, check, status] of EVIDENCE) test(`without a return.json the journal decides a step before the tool log: ${what}`, t => {
  const run = change(without(SETTLED_ONLY, 'after'), 'settlement', { ticketRecords: [{ ticketId: 'T-1', journal: { events: events(list) } }] })
  const shown = settlement => pageOf(t, [RUNS[0], run], inst => {
    fill(inst)
    if (settlement) writeFileSync(recordFile(inst, 'settlement.json'), settlement)
    if (active) { mkdirSync(join(inst, '.claude')); writeFileSync(join(inst, '.claude/rw-write-boundary.log.jsonl'), `${JSON.stringify({ at: '2026-11-20T09:10:00.000Z', agentType: 'sample-worker-exec' })}\n`) }
  })
  const statesOf = html => [...['0.exec', '0.check'].map(id => /data-node-state="(\w+)"/.exec(stepOf(html, id))[1]), /data-status="(\w+)"/.exec(html)[1]]
  assert.deepEqual(statesOf(shown()), [exec, check, status])
  assert.deepEqual(statesOf(shown('{"stage":')), ['unreadable', 'unreadable', 'unreadable'])
})

for (const [prepared, active] of [['exec', ['exec', 'check']], ['check', ['exec']]]) test(`a journal that holds only a prepare of the ${prepared} step shows no step at work, whatever the tool log holds: ${active.join(', ')}`, t => {
  const run = change(without(SETTLED_ONLY, 'after'), 'settlement', { ticketRecords: [{ ticketId: 'T-1', journal: { events: events([`${prepared} prepare`]) } }] })
  const html = pageOf(t, [RUNS[0], run], inst => {
    fill(inst)
    mkdirSync(join(inst, '.claude'))
    writeFileSync(join(inst, '.claude/rw-write-boundary.log.jsonl'), active.map((duty, i) => `${JSON.stringify({ at: `2026-11-20T09:1${i}:00.000Z`, agentType: `sample-worker-${duty}` })}\n`).join(''))
  })
  for (const id of ['0.exec', '0.check']) assert.match(stepOf(html, id), /data-node-state="pending"/)
  assert.match(html, /data-status="unrecorded"/)
})

const settledWith = (run, calls, journalOfTicket) => change(run, 'settlement', { calls: calls.map(duty => ({ ticket: 'T-1', duty, attempt: 1, agentId: `a-${duty}`, tokens: 5, finished: true })), ticketRecords: [{ ticketId: 'T-1', journal: journalOfTicket }] })
for (const [calls, exec, check] of [[['exec'], 'unreadable', 'pending'], [['exec', 'check'], 'unreadable', 'unreadable'], [['check'], 'unreadable', 'unreadable'], [[], 'pending', 'pending']]) for (const kept of [null, { events: events(['exec prepare']) }]) test(`without a return.json and a journal that tells, a step with a settled call is unknown: calls [${calls}], journal ${kept && 'prepared only'}`, t => {
  const html = pageOf(t, [RUNS[0], settledWith(without(without(CLOSED, 'result'), 'after'), calls, kept)], fill)
  assert.match(stepOf(html, '0.exec'), new RegExp(`data-node-state="${exec}"`))
  assert.match(stepOf(html, '0.check'), new RegExp(`data-node-state="${check}"`))
  if (calls.length) assert.match(html, /data-status="unreadable"/)
  if (calls.length) assert.doesNotMatch(stepOf(html, '0.exec'), /Not dispatched|Not started/)
})
for (const active of [['sample-worker-exec'], ['sample-worker-exec', 'sample-worker-check']]) test(`without a return.json or a journal, settled calls say a step ran even when the tool log shows ${active.at(-1)} active`, t => {
  const html = pageOf(t, [RUNS[0], settledWith(without(without(CLOSED, 'result'), 'after'), ['exec', 'check'], null)], inst => {
    fill(inst)
    mkdirSync(join(inst, '.claude'), { recursive: true })
    writeFileSync(join(inst, '.claude/rw-write-boundary.log.jsonl'), active.map((agentType, i) => `${JSON.stringify({ at: `2026-11-20T09:1${i}:00.000Z`, agentType })}\n`).join(''))
  })
  for (const id of ['0.exec', '0.check']) assert.match(stepOf(html, id), /data-node-state="unreadable"/)
  assert.match(html, /data-status="unreadable"/)
})
test('a checker that was called and gave no verdict is not one that was not dispatched', t => {
  const shown = more => pageOf(t, [RUNS[0], change(HALTED, 'result', { results: [{ ...FAILED[0], workerStatus: 'succeeded', verificationStatus: 'missing', verifier: null, ...more }] })], fill)
  // The second is what an engine from before verifierDispatched returned.
  for (const more of [{ verifierDispatched: true }, { estimates: { verifier: { estimated: 5 } } }]) {
    const step = stepOf(shown(more), '0.check')
    assert.match(step, /data-node-state="unreadable"[^]*Unavailable[^]*Attempt 1</)
    assert.doesNotMatch(step, /Not dispatched|Not started/)
  }
  assert.match(stepOf(shown({ verifierDispatched: false }), '0.check'), /data-node-state="pending"[^]*Not dispatched/)
})
test('a journal event is not read beside a return.json that tells of the ticket', t => {
  const shown = list => pageOf(t, [RUNS[0], change(CLOSED, 'settlement', { ticketRecords: [{ ticketId: 'T-1', journal: { events: list } }] })], fill)
  const html = shown([{ assignmentId: 7, type: 'close', outcome: 'candidate' }])
  assert.match(html, /data-run="rw-broken"/)
  for (const id of ['0.exec', '0.check']) assert.equal(stepOf(html, id), stepOf(shown([]), id))
  assert.match(panelOf(html, '0.exec'), /No journal event/)
})

test('a command of the kit that ended without an exit code reads unknown, and its retry does not take the first exit', t => {
  const shown = command => evidenceOf(pageOf(t, [withAfter(FULL, { verification: { commands: [{ command: 'npm test', ...command }] } })]))
  assert.match(shown({ exit: null, timedOut: false }), /<span class="bad">exit unknown</)
  assert.match(shown({ exit: 0, timedOut: false, again: { exit: null, timedOut: false } }), /<span class="bad">exit unknown</)
  assert.match(shown({ exit: 1, timedOut: false, again: { exit: 0, timedOut: false } }), /<span class="ok">exit 0</)
  assert.match(shown({ exit: null, timedOut: true }), /timed out</)
})

for (const [body, reason] of [['{"mode":', 'JSON'], ['"router-worker"', 'not a JSON object']]) test(`a team-mode.json that cannot be read leaves a page that names it and claims no mode: ${body}`, t => {
  const html = pageOf(t, [RUNS[0]], inst => writeFileSync(join(inst, 'profiles', 'team-mode.json'), body))
  const notice = /<div class="notice" data-batch-state="unavailable">[^]*?<\/div>/.exec(html)?.[0] ?? ''
  assert.match(html, /<\/html>\s*$/)
  assert.ok(notice.includes(S.noBatchView))
  assert.match(notice, new RegExp(`profiles/team-mode\\.json is not readable: [^<]*${reason}`))
  assert.doesNotMatch(saidOf(html), /no Router\/Worker team|>router-worker/i)
  assert.doesNotMatch(/<footer[^]*<\/footer>/.exec(html)[0], /missing: [^<]*(team mode|batch records|settlement)/, 'what was not looked for is not missing')
})

const kitName = (day, first) => `rw-0a1b2c3d-L${first}-${Date.parse(opened(day)).toString(36)}`
const order = html => [...html.matchAll(/data-history="([^"]*)"/g)].map(([, runId]) => runId)
test('a batch whose batch.json cannot be read and that has no close time keeps its place, by the time in its run id', t => {
  const [first, broken, last] = [kitName(10, 101), kitName(12, 102), kitName(14, 103)], run = (runId, day) => archived({ runId, openedAt: opened(day) })
  const cut = inst => ['batch.json', 'after.json'].forEach(name => writeFileSync(join(inst, 'batches', broken, name), '{"stage":'))
  const between = pageOf(t, [run(first, 10), run(broken, 12), run(last, 14)], cut)
  assert.deepEqual(order(between), [last, broken, first])
  assert.match(between, new RegExp(`data-run="${last}"`))
  const latest = pageOf(t, [run(first, 10), without(run(broken, 12), 'after')], inst => writeFileSync(join(inst, 'batches', broken, 'batch.json'), '{"stage":'))
  assert.deepEqual(order(latest), [broken, first])
  assert.match(/<div class="notice" data-batch-state="unavailable">[^]*?<\/div>/.exec(latest)?.[0] ?? '', new RegExp(`batches/${broken}/batch\\.json is not readable: `))
})

test('an archive record gives the place of a batch whose run id holds no time', t => {
  const run = without({ ...FULL, records: { ...FULL.records, commit: resealed(FULL.records.commit, { committedAt: opened(20) }) } }, 'after')
  assert.deepEqual(order(brokenPage(t, 'batch.json', run)), ['rw-broken', 'rw-clean'])
})

test('an abandoned.json or a settlement.json alone gives the place of such a batch', t => {
  const bare = without(without(FULL, 'after'), 'commit')
  const places = [{ ...bare, records: { ...bare.records, abandoned: ABORT.records.abandoned, settlement: { state: 'missing' } } }, { ...bare, records: { ...bare.records, settlement: resealed(FULL.records.settlement, { settledAt: opened(20) }) } }]
  for (const run of places) assert.deepEqual(order(brokenPage(t, 'batch.json', run)), ['rw-broken', 'rw-clean'])
})

test('the open batch is listed last opened though its batch.json cannot be read', t => {
  assert.deepEqual(order(pageOf(t, [RUNS[0]], inst => writeFileSync(join(inst, 'rw-batch.json'), '{"stage":'))), ['rw-batch.json', 'rw-clean'])
})

const reviewLine = (name, stage, at) => JSON.stringify(seal({ schemaVersion: 1, stage, id: `${name}-1`, reviewer: 'code', outcome: 'accepted', attempt: 1, briefAttempt: 1, at, counted: [], findings: [], tokens: 5 }))
const UNPRINTABLE = { toString: 0 }
function commandOn(t, prepare) {
  let run
  pageOf(t, TWO_CLEAN, inst => {
    const mode = readFileSync(join(inst, 'profiles', 'team-mode.json'), 'utf8')
    prepare(inst)
    run = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/dashboard.mjs', import.meta.url)), '--instance', inst, '--now', OPTS.now.toISOString()], { encoding: 'utf8' })
    writeFileSync(join(inst, 'profiles', 'team-mode.json'), mode)
    for (const folder of ['reviews', 'batches']) rmSync(join(inst, folder), { recursive: true, force: true })
  })
  return run
}
test('a batches folder that cannot be read leaves a page that says it cannot be shown, with the error that names it, and the stack on standard error', t => {
  const run = commandOn(t, inst => { rmSync(join(inst, 'batches'), { recursive: true }); writeFileSync(join(inst, 'batches'), '') })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /<\/html>\s*$/)
  assert.match(noticeOf(run.stdout), /The dashboard cannot be shown: ENOTDIR[^<]*\/batches/)
  assert.doesNotMatch(saidOf(run.stdout), /rw-|router-worker/)
  assert.match(run.stderr, /^dashboard: The dashboard cannot be shown: Error: .* \| at /m)
})
test('review ledgers whose lines cannot be put in one order cost the later file its rows, and the page names it', t => {
  const run = commandOn(t, inst => {
    mkdirSync(join(inst, 'reviews'))
    writeFileSync(join(inst, 'reviews', 'periodic.jsonl'), `${reviewLine('periodic', 'periodic-review', opened(12))}\n`)
    writeFileSync(join(inst, 'reviews', 'outside.jsonl'), `${reviewLine('outside', 'outside-review', 7)}\n`)
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /data-run="rw-broken"/)
  assert.match(run.stdout, /<tr data-yield="code">/)
  assert.match(run.stdout, /Not counted: reviews\/outside\.jsonl/)
  assert.match(run.stderr, /^dashboard: reviews\/outside\.jsonl cannot be shown: TypeError/m)
})
test('a review ledger with a line that cannot be put in order is the one left out, and the other ledger counts', t => {
  const run = commandOn(t, inst => {
    mkdirSync(join(inst, 'reviews'))
    writeFileSync(join(inst, 'reviews', 'periodic.jsonl'), `${reviewLine('periodic', 'periodic-review', UNPRINTABLE)}\n`)
    writeFileSync(join(inst, 'reviews', 'outside.jsonl'), `${reviewLine('outside', 'outside-review', opened(12))}\n`)
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /<tr data-yield="code">[^]*?<td class="num">1</)
  assert.match(run.stdout, /Not counted: reviews\/periodic\.jsonl/)
  assert.doesNotMatch(run.stdout, /Not counted: [^<]*outside/)
})
test('a review ledger with a line whose time is a number is the one left out beside a healthy ledger', t => {
  const run = commandOn(t, inst => {
    mkdirSync(join(inst, 'reviews'))
    writeFileSync(join(inst, 'reviews', 'periodic.jsonl'), `${reviewLine('periodic', 'periodic-review', 7)}\n`)
    writeFileSync(join(inst, 'reviews', 'outside.jsonl'), `${reviewLine('outside', 'outside-review', opened(12))}\n`)
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /<tr data-yield="code">[^]*?<td class="num">1</)
  assert.match(run.stdout, /Not counted: reviews\/periodic\.jsonl/)
  assert.doesNotMatch(run.stdout, /Not counted: [^<]*outside/)
})
for (const [what, bad] of [['timezone', { timezone: 'Nowhere/None' }], ['time', { now: new Date('never') }]]) test(`a ${what} option that cannot be used leaves a page that says the dashboard cannot be shown`, t => {
  let html
  pageOf(t, TWO_CLEAN, inst => { html = page(inst, { ...OPTS, ...bad }) })
  assert.match(html, /<\/html>\s*$/)
  assert.match(noticeOf(html), /The dashboard cannot be shown: Invalid time/)
})
test('an archive that cannot be read and a timezone that cannot be used leave a page that gives the problem of the archive', t => {
  let html
  pageOf(t, TWO_CLEAN, inst => {
    rmSync(join(inst, 'batches'), { recursive: true })
    writeFileSync(join(inst, 'batches'), '')
    html = page(inst, { ...OPTS, timezone: 'Nowhere/None' })
    rmSync(join(inst, 'batches'))
  })
  assert.match(html, /<\/html>\s*$/)
  assert.match(noticeOf(html), /The dashboard cannot be shown: ENOTDIR[^<]*\/batches/)
  assert.doesNotMatch(html, /Invalid time/)
})
