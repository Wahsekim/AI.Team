// A file the page cannot read, or a record without one of its fields, costs its own part of the page, which says what is missing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { page } from '../src/dashboard/page.mjs'
import { STRINGS as S } from '../src/dashboard/strings.mjs'
import { archived, seal, writeArchive } from './fixtures/router-worker/archive.mjs'

const PROFILES = fileURLToPath(new URL('./fixtures/dashboard/rw-instance/profiles/', import.meta.url))
const OPTS = { now: new Date('2026-11-24T18:00:00Z'), timezone: 'UTC' }
const opened = day => `2026-11-${day}T09:00:00.000Z`
const RUNS = [archived({ runId: 'rw-first', openedAt: opened(10) }), archived({ runId: 'rw-second', openedAt: opened(12) }), archived({ runId: 'rw-third', openedAt: opened(14) })]
const LOG = '.claude/rw-write-boundary.log.jsonl', MODE = 'profiles/team-mode.json'

function pageOf(t, prepare = () => {}, runs = RUNS) {
  const inst = mkdtempSync(join(tmpdir(), 'dashboard-damaged-'))
  t.after(() => rmSync(inst, { recursive: true, force: true }))
  cpSync(PROFILES, join(inst, 'profiles'), { recursive: true })
  writeArchive(inst, runs)
  prepare(inst)
  return page(inst, OPTS)
}
// A folder in the place of the file cannot be read as one, whoever runs the test.
const blocked = file => inst => mkdirSync(join(inst, file), { recursive: true })
const edit = (file, change) => inst => writeFileSync(join(inst, file), JSON.stringify(change(JSON.parse(readFileSync(join(inst, file), 'utf8')))))
const resealed = change => record => { const { digest, ...body } = change(record); return seal(body) }
const both = (...steps) => inst => { for (const step of steps) step(inst) }
const card = (html, runId) => new RegExp(`<li[^>]*data-history="${runId}"[^>]*>[^]*?</li>`).exec(html)?.[0]
const cards = html => ['rw-first', 'rw-second', 'rw-third'].map(runId => card(html, runId))
const stepOf = (html, id) => new RegExp(`<button class="node[^>]*data-select-node="${id.replace('.', '\\.')}"[^>]*>[^]*?</button>`).exec(html)?.[0] ?? ''
const panelOf = (html, id) => new RegExp(`<section class="inspector" data-panel="${id.replace('.', '\\.')}"[^]*?</section>`).exec(html)?.[0] ?? ''
const statOf = (html, name) => new RegExp(`data-stat="${name}"[^]*?</div>`).exec(html)?.[0] ?? ''
const evidence = html => /id="more-review"[^]*?id="more-batch"/.exec(html)?.[0] ?? ''
const visible = html => html.slice(html.indexOf('<body>')).replace(/<script[^]*?<\/script>/g, '')

for (const file of [LOG, 'agents/lifecycle.md', 'batches/rw-third/delivery.jsonl']) test(`a ${file.split('/').at(-1)} that cannot be read is named in its own part, and every batch is shown`, t => {
  const whole = pageOf(t), html = pageOf(t, blocked(file))
  assert.doesNotMatch(html, /cannot be shown/)
  assert.match(html, /data-run="rw-third"/)
  assert.ok(html.includes(`${file} is not readable: `), 'the page names the file')
  assert.deepEqual(cards(html).slice(0, 2), cards(whole).slice(0, 2))
})

test('a project.md that cannot be read costs the name, which names it', t => {
  const noName = edit(MODE, ({ spec, ...mode }) => mode)
  const html = pageOf(t, both(noName, blocked('profiles/project.md')))
  assert.match(html, /<h1>[^]*?profiles\/project\.md is not readable: [^]*?<\/h1>/)
  assert.deepEqual(cards(html), cards(pageOf(t, noName)))
})

test('a delivery record that cannot be read is not a delivery that did not start', t => {
  assert.match(stepOf(pageOf(t), 'delivery'), /data-node-state="pending"/)
  assert.match(stepOf(pageOf(t, blocked('batches/rw-third/delivery.jsonl')), 'delivery'), /data-node-state="unreadable"/)
})

test('without a return.json, a tool log that cannot be read leaves the steps and the round unknown', t => {
  const { result, after, commit, settlement, ...records } = RUNS[2].records, missing = { state: 'missing' }
  const open = [RUNS[0], RUNS[1], { ...RUNS[2], records: { ...records, result: missing, after: missing, commit: missing, settlement: missing } }]
  const known = pageOf(t, undefined, open), html = pageOf(t, blocked(LOG), open)
  assert.match(stepOf(known, '0.exec'), /data-node-state="pending"/)
  assert.match(statOf(known, 'round'), />1</)
  for (const id of ['0.exec', '0.check']) assert.match(stepOf(html, id), /data-node-state="unreadable"/)
  assert.match(panelOf(html, '0.exec'), /rw-write-boundary\.log\.jsonl is not readable/)
  assert.match(statOf(html, 'round'), new RegExp(`${LOG} is not readable[^]*${S.unavailable}`))
})

test('a batch.json that gives the run id of another batch hides neither: its own folder is named', t => {
  const whole = pageOf(t)
  for (const other of ['rw-first', 'rw-third']) {
    const html = pageOf(t, edit('batches/rw-second/batch.json', record => ({ ...record, runId: other })))
    assert.equal(card(html, 'rw-first'), card(whole, 'rw-first'), other)
    assert.equal(card(html, 'rw-third'), card(whole, 'rw-third'), other)
    assert.match(card(html, 'rw-second'), new RegExp(`batches/rw-second/batch\\.json gives the run id of batches/${other}`))
  }
})

test('a figure its record does not hold is unavailable, never "undefined" or "NaN"', t => {
  const { itersRun, ...result } = RUNS[2].records.result.value
  for (const more of [{}, { budgetStatus: {} }, { results: result.results.map(({ workerTokens, attempts, ...rest }) => rest) }]) {
    const html = pageOf(t, inst => writeFileSync(join(inst, 'batches/rw-third/return.json'), JSON.stringify({ ...result, ...more })))
    assert.match(statOf(html, 'round'), new RegExp(`title="not recorded: return\\.json itersRun">${S.unavailable}<`))
    assert.doesNotMatch(visible(html), /\bundefined\b|\bNaN\b/)
  }
})

for (const [what, file, change, said] of [
  ['a guardian without a verdict', 'return.json', record => ({ ...record, guardian: {} }), /Guardian: not recorded|<dt>Guardian[^<]*<\/dt><dd>[^]*?not recorded/],
  ['a checker run without its counts', 'after.json', record => ({ ...record, checkRuns: { commands: [{ command: 'npm test' }] } }), /npm test not recorded of not recorded/],
  ['a closed journal event without an outcome', 'settlement.json', record => ({ ...record, ticketRecords: [{ ticketId: 'T-1', journal: { events: [{ assignmentId: 'T-1.exec.1', type: 'close' }] } }] }), /Closed: outcome not recorded/],
]) test(`${what} says that it is not recorded`, t => {
  const html = visible(pageOf(t, edit(`batches/rw-third/${file}`, change)))
  assert.match(html, said)
  assert.doesNotMatch(html, /\bundefined\b|\bNaN\b/)
})

const UNPRINTABLE = { toString: 0 }
test('a team mode whose mode is no text is named in place of the batch view', t => {
  const html = pageOf(t, edit(MODE, mode => ({ ...mode, mode: UNPRINTABLE })))
  assert.doesNotMatch(html, /The dashboard cannot be shown/)
  assert.match(html, /<div class="notice" data-batch-state="unavailable">[^]*?profiles\/team-mode\.json is not readable: mode is not text/)
})
for (const [what, change, said] of [['status', mode => ({ ...mode, status: UNPRINTABLE }), 'status'], ['project name', mode => ({ ...mode, spec: { ...mode.spec, project: { ...mode.spec?.project, name: UNPRINTABLE } } }), 'spec.project.name']]) test(`a ${what} that is no text costs itself alone, and the page names the file`, t => {
  const html = pageOf(t, edit(MODE, change))
  assert.ok(html.includes(`${MODE}: ${said} is not text`))
  assert.deepEqual(cards(html), cards(pageOf(t)))
  assert.match(html, /data-run="rw-third"/)
})

test('the kit run is called a re-run on the committed tree only when a commit record says so', t => {
  const KIT_RUN = { verification: { commands: [{ command: 'npm test', exit: 0 }] } }, { digest, ...body } = RUNS[2].records.after.value, after = seal({ ...body, ...KIT_RUN })
  const bind = resealed(record => ({ ...record, afterDigest: after.digest })), records = { ...RUNS[2].records, after: { state: 'read', value: after }, commit: { state: 'read', value: bind(RUNS[2].records.commit.value) }, settlement: { state: 'read', value: bind(RUNS[2].records.settlement.value) } }
  const runs = more => [RUNS[0], RUNS[1], { ...RUNS[2], records: { ...records, ...more } }], missing = { state: 'missing' }
  assert.ok(evidence(pageOf(t, undefined, runs())).includes(S.record.ranOnCommitted))
  const lost = evidence(pageOf(t, undefined, runs({ commit: missing })))
  assert.ok(lost.includes(S.record.ranUnknown) && !lost.includes(S.record.ranOnCommitted), 'an archived batch whose commit.json is missing')
  const open = evidence(pageOf(t, inst => {
    for (const [name, record] of [['rw-batch.json', records.batch], ['rw-batch-after.json', records.after]]) { mkdirSync(dirname(join(inst, name)), { recursive: true }); writeFileSync(join(inst, name), JSON.stringify(record.value)) }
  }, [RUNS[0], RUNS[1]]))
  assert.ok(open.includes('Kit run (whole batch)<') && !open.includes(S.record.ranOnCommitted), 'a closed batch that waits for its commit')
})
