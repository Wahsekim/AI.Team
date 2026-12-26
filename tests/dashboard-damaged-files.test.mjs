// A file the page cannot read, or a record without one of its fields, costs its own part of the page, which says what is missing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { collect } from '../src/dashboard/collect.mjs'
import { page } from '../src/dashboard/page.mjs'
import { STRINGS as S } from '../src/dashboard/strings.mjs'
import { archived, seal, writeArchive } from './fixtures/router-worker/archive.mjs'

const PROFILES = fileURLToPath(new URL('./fixtures/dashboard/rw-instance/profiles/', import.meta.url))
const OPTS = { now: new Date('2026-11-24T18:00:00Z'), timezone: 'UTC' }
const opened = day => `2026-11-${day}T09:00:00.000Z`
const RUNS = [archived({ runId: 'rw-first', openedAt: opened(10) }), archived({ runId: 'rw-second', openedAt: opened(12) }), archived({ runId: 'rw-third', openedAt: opened(14) })]
const LOG = '.claude/rw-write-boundary.log.jsonl', MODE = 'profiles/team-mode.json'

function instanceOf(t, prepare = () => {}, runs = RUNS) {
  const inst = mkdtempSync(join(tmpdir(), 'dashboard-damaged-'))
  t.after(() => rmSync(inst, { recursive: true, force: true }))
  cpSync(PROFILES, join(inst, 'profiles'), { recursive: true })
  writeArchive(inst, runs)
  prepare(inst)
  return inst
}
const pageOf = (...given) => page(instanceOf(...given), OPTS)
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

const step = (runId, state, ref) => seal({ schemaVersion: 1, stage: 'batch-delivery', runId, state, ref, recordedAt: '2026-11-14T12:00:00.000Z' })
const PUSHED = JSON.stringify(step('rw-third', 'pushed', 'origin/work')), DELIVERY = 'batches/rw-third/delivery.jsonl'
for (const [what, text] of [['with a changed line', `${JSON.stringify({ ...step('rw-third', 'pushed', 'origin/work'), state: 'merged' })}\n`], ['with a torn line after a valid push', `${PUSHED}\n${PUSHED.slice(0, 40)}`], ['with a line of another batch', `${JSON.stringify(step('rw-second', 'merged', '!7'))}\n`], ['with a step the kit does not record', `${JSON.stringify(step('rw-third', 'lost', '!7'))}\n`]]) test(`a delivery record ${what} shows no delivery state and is named`, t => {
  const whole = pageOf(t, inst => writeFileSync(join(inst, DELIVERY), `${PUSHED}\n`)), html = pageOf(t, inst => writeFileSync(join(inst, DELIVERY), text))
  assert.match(whole, /<dt>Delivery<\/dt><dd><span class="field" data-state="available">pushed · origin\/work</)
  assert.match(html, new RegExp(`<dt>Delivery</dt><dd><span class="field" data-state="unavailable">[^]*?${DELIVERY.replace('.', '\\.')} is not readable: `))
  assert.match(stepOf(html, 'delivery'), /data-node-state="unreadable"/)
  assert.doesNotMatch(visible(html), /merged ·|pushed ·|lost ·|\bundefined\b/)
  assert.deepEqual(cards(html), cards(whole))
})

const QUOTA = '.claude/quota.json', SAMPLE = { sampled_at: '2026-11-24T17:58:00Z', windows: { five_hour: { used_percentage: 37, resets_at: '2026-11-24T20:00:00Z' } } }
const quota = record => inst => { mkdirSync(join(inst, '.claude'), { recursive: true }); writeFileSync(join(inst, QUOTA), JSON.stringify(record)) }
const resets = at => ({ ...SAMPLE, windows: { five_hour: { used_percentage: 37, resets_at: at } } })
for (const [what, record] of [['a reset beyond every date', resets(1e16)], ['a reset that is no time', resets('soon')], ['a sampling time that is no time', { ...SAMPLE, sampled_at: 'yesterday' }], ['a sampling time that is a number', { ...SAMPLE, sampled_at: 7 }], ['a source that is no text', { ...SAMPLE, source: { toString: 0 } }]]) test(`a quota record with ${what} costs the quota alone`, t => {
  const whole = pageOf(t, quota(SAMPLE)), html = pageOf(t, quota(record))
  assert.match(whole, /data-quota-state="available"/)
  assert.deepEqual(cards(html), cards(whole))
  assert.match(html, /data-run="rw-third"/)
  if (what.startsWith('a source')) return
  assert.match(html, /class="quota-detail" data-quota-state="unavailable"[^]*?\.claude\/quota\.json: [^<]* is not a time/)
})

for (const [file, key, label] of [['batch.json', 'openedAt', 'Opened'], ['after.json', 'closedAt', 'Closed']]) test(`a ${key} that is no time costs the times that need it, and the page names the file`, t => {
  const closed = edit('batches/rw-third/after.json', resealed(record => ({ ...record, closedAt: '2026-11-14T10:00:00.000Z' })))
  const html = pageOf(t, both(closed, edit(`batches/rw-third/${file}`, resealed(record => ({ ...record, [key]: 'yesterday' })))))
  assert.match(html, /data-run="rw-third"/)
  assert.doesNotMatch(visible(html), /cannot be shown|\bNaN\b|>yesterday/)
  assert.match(html, new RegExp(`<dt>${label}</dt><dd><span class="field" data-state="unavailable"><span class="na" title="${file.replace('.', '\\.')} ${key} is not a time">`))
  assert.match(html, new RegExp(`<dt>Run time</dt><dd><span class="field" data-state="unavailable"><span class="na" title="${file.replace('.', '\\.')} ${key} is not a time">`))
  assert.deepEqual(cards(html).slice(0, 2), cards(pageOf(t)).slice(0, 2))
})
test('an archivedAt that is no time costs the time of the archiving alone', t => {
  const aborted = archived({ runId: 'rw-third', openedAt: opened(14), aborted: true })
  const html = pageOf(t, edit('batches/rw-third/abandoned.json', resealed(record => ({ ...record, archivedAt: 'yesterday' }))), [RUNS[0], RUNS[1], aborted])
  assert.match(html, /data-run="rw-third"/)
  assert.match(html, /<dt>Archived<\/dt><dd><span class="field" data-state="unavailable"><span class="na" title="abandoned\.json archivedAt is not a time">/)
})
test('in the list, an openedAt that is no time costs the time, and the entry names the file', t => {
  const html = pageOf(t, edit('batches/rw-second/batch.json', resealed(record => ({ ...record, openedAt: 'yesterday' }))))
  assert.match(card(html, 'rw-second'), /<span class="muted">\? · [^]*1 of 1 passed[^]*batches\/rw-second\/batch\.json openedAt is not a time/)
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

test('an open batch.json that gives the run id of an archived batch does not hide that batch: it is named itself', t => {
  const whole = pageOf(t), openAs = change => inst => writeFileSync(join(inst, 'rw-batch.json'), JSON.stringify(change(JSON.parse(readFileSync(join(inst, 'batches/rw-third/batch.json'), 'utf8')))))
  const html = pageOf(t, openAs(record => ({ ...record, runId: 'rw-first' })))
  const unmarked = html => cards(html).map(text => text?.replace('class="current"', 'class=""'))
  assert.deepEqual(unmarked(html), unmarked(whole))
  assert.match(card(html, 'rw-batch.json') ?? '', /rw-batch\.json gives the run id of batches\/rw-first/)
  assert.match(html, /<div class="notice" data-batch-state="unavailable">[^]*?rw-batch\.json gives the run id of batches\/rw-first/)
  const copied = pageOf(t, openAs(record => record))
  assert.equal(card(copied, 'rw-batch.json'), undefined, 'the copy a batch leaves in the root while it is archived is the same batch')
  assert.match(copied, /data-run="rw-third"/)
  for (const [name, change] of [['the same digest over other tickets', record => ({ ...record, tickets: [...record.tickets, { ...record.tickets[0], id: 'T-other' }] })], ['no digest in the open one', ({ digest, ...record }) => record]]) {
    const stale = pageOf(t, openAs(change))
    assert.match(card(stale, 'rw-batch.json') ?? '', /rw-batch\.json gives the run id of batches\/rw-third/, name)
    assert.deepEqual(unmarked(stale), unmarked(whole), name)
  }
})

test('an archive folder without a batch.json is named, and hides no other batch', t => {
  const html = pageOf(t, inst => rmSync(join(inst, 'batches/rw-second/batch.json')))
  assert.match(card(html, 'rw-second') ?? '', /batches\/rw-second\/batch\.json is missing/)
  const whole = pageOf(t)
  for (const runId of ['rw-first', 'rw-third']) assert.equal(card(html, runId), card(whole, runId))
})
test('a folder whose batch.json is that of another folder never hides that batch, and is named when its other records differ', t => {
  const whole = pageOf(t), copyOf = (from, change) => inst => { cpSync(join(inst, 'batches', from), join(inst, 'batches/rw-zcopy'), { recursive: true }); change(inst) }
  const lost = inst => rmSync(join(inst, 'batches/rw-zcopy/after.json')), unread = inst => writeFileSync(join(inst, 'batches/rw-zcopy/after.json'), '{')
  for (const from of ['rw-first', 'rw-third']) for (const change of [lost, unread]) {
    const html = pageOf(t, copyOf(from, change))
    assert.deepEqual(cards(html), cards(whole), from)
    assert.match(html, /data-run="rw-third"/, from)
    assert.match(card(html, 'rw-zcopy') ?? '', new RegExp(`batches/rw-zcopy/batch\\.json gives the run id of batches/${from}`))
  }
  const replayed = pageOf(t, copyOf('rw-third', () => {}))
  assert.deepEqual([cards(replayed), card(replayed, 'rw-zcopy')], [cards(whole), undefined], 'a whole copy is the same batch')
  const swapped = pageOf(t, both(...[['rw-first', 'rw-second'], ['rw-second', 'rw-first']].map(([folder, runId]) => edit(`batches/${folder}/batch.json`, record => ({ ...record, runId })))), RUNS.slice(0, 2))
  assert.match(swapped, /<div class="notice" data-batch-state="unavailable">[^]*?batches\/rw-second\/batch\.json gives the run id of batches\/rw-first/)
  const claimed = pageOf(t, both(edit('batches/rw-second/batch.json', record => ({ ...record, runId: 'rw-first' })), inst => writeFileSync(join(inst, 'batches/rw-first/batch.json'), '{')))
  assert.match(card(claimed, 'rw-first'), /batches\/rw-first\/batch\.json is not readable/)
  assert.match(card(claimed, 'rw-second') ?? '', /gives the run id of batches\/rw-first/)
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
test('a team mode whose mode is null claims no mode; one without the field is no Router/Worker team, as the kit takes it', t => {
  const html = pageOf(t, edit(MODE, mode => ({ ...mode, mode: null })))
  assert.match(html, /<div class="notice" data-batch-state="unavailable">[^]*?profiles\/team-mode\.json is not readable: mode is not text/)
  assert.doesNotMatch(visible(html), /no Router\/Worker team/i)
  for (const status of ['live', UNPRINTABLE]) {
    const without = pageOf(t, edit(MODE, ({ mode, ...rest }) => ({ ...rest, status })))
    assert.match(visible(without), /No Router\/Worker team is installed/)
    const [, subline] = without.match(/<div class="subline">([^]*?)<\/div>/)
    assert.match(subline, /no Router\/Worker team installed</)
    assert.doesNotMatch(subline, /live|status/)
  }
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

const runtimeOf = html => /<dt>Run time<\/dt><dd>([^]*?)<\/dd>/.exec(html)?.[1] ?? ''
for (const closedAt of [null, '']) test(`a closedAt of ${JSON.stringify(closedAt)} stops no clock and starts none: the times that need it are unavailable`, t => {
  const html = pageOf(t, edit('batches/rw-third/after.json', resealed(record => ({ ...record, closedAt }))))
  assert.match(html, /<dt>Closed<\/dt><dd><span class="field" data-state="unavailable"><span class="na" title="after\.json closedAt is not a time">/)
  assert.match(runtimeOf(html), /data-state="unavailable"><span class="na" title="after\.json closedAt is not a time">/)
})

test('without a return.json, a closedAt that is no time leaves the steps and the round unknown: a later tool call may be another batch\'s', t => {
  const args = { plan: [{ ticket: 'T-1', agentType: 'rw-exec', verifierAgentType: 'rw-check' }] }, third = archived({ runId: 'rw-third', openedAt: opened(14), args })
  const runs = [RUNS[0], RUNS[1], { ...third, records: { ...third.records, result: { state: 'missing' }, settlement: { state: 'missing' } } }]
  const later = inst => { mkdirSync(join(inst, '.claude'), { recursive: true }); writeFileSync(join(inst, LOG), `${JSON.stringify({ at: '2026-11-20T10:00:00.000Z', agentType: 'rw-exec' })}\n`) }
  const closes = closedAt => edit('batches/rw-third/after.json', resealed(record => ({ ...record, closedAt })))
  assert.match(stepOf(pageOf(t, both(later, closes('2026-11-14T10:00:00.000Z')), runs), '0.exec'), /data-node-state="pending"/)
  const html = pageOf(t, both(later, closes('yesterday')), runs)
  for (const id of ['0.exec', '0.check']) assert.match(stepOf(html, id), /data-node-state="unreadable"/)
  assert.match(statOf(html, 'round'), new RegExp(`after\\.json closedAt is not a time[^]*${S.unavailable}`))
})

test('a delivery record that cannot be read is named when the batch made no commit', t => {
  const none = [RUNS[0], RUNS[1], archived({ runId: 'rw-third', openedAt: opened(14), committed: [] })]
  assert.match(panelOf(pageOf(t, undefined, none), 'delivery'), /no commit to deliver/)
  const html = pageOf(t, inst => writeFileSync(join(inst, DELIVERY), '{'), none)
  assert.match(html, new RegExp(`<dt>Delivery</dt><dd><span class="field" data-state="unavailable">[^]*?${DELIVERY.replace('.', '\\.')} is not readable: `))
  assert.match(panelOf(html, 'delivery'), new RegExp(`${DELIVERY.replace('.', '\\.')} is not readable: `))
})

test('a folder in the archive that holds no batch record is no batch: the page is as without it', t => {
  const stray = inst => { mkdirSync(join(inst, 'batches/notes'), { recursive: true }); writeFileSync(join(inst, 'batches/notes/readme.txt'), 'notes') }
  const shown = (...given) => visible(pageOf(t, ...given)).replace(/dashboard-damaged-\w+/g, 'instance')
  assert.equal(shown(stray), shown())
  assert.equal(shown(stray, []), shown(undefined, []), 'an archive that holds nothing else')
})
test('an empty folder that has the name the kit gives a run is a batch whose records are missing', t => {
  const html = pageOf(t, inst => mkdirSync(join(inst, 'batches/rw-a1b2c3-L1-mhx5k2ab'), { recursive: true }))
  assert.match(card(html, 'rw-a1b2c3-L1-mhx5k2ab') ?? '', /batches\/rw-a1b2c3-L1-mhx5k2ab\/batch\.json is missing/)
})

test('a settlement that gives the run id of another batch enters no total and is named', t => {
  const settles = (runId, totalTokens, given = runId) => edit(`batches/${runId}/settlement.json`, resealed(record => ({ ...record, runId: given, run: { totalTokens }, tickets: [{ ticket: 'T-1', spentTokens: totalTokens }] })))
  const total = given => collect(instanceOf(t, both(settles('rw-first', 1000), settles('rw-second', 200, given), settles('rw-third', 30))), OPTS)
  assert.equal(total('rw-second').instanceTokens.value, 1230)
  const mixed = total('rw-first'), said = /batches\/rw-second\/settlement\.json gives the run id of another batch/
  assert.equal(mixed.instanceTokens.state, 'unavailable')
  assert.match(mixed.instanceTokens.reason, said)
  assert.match(mixed.batch.value.tickets[0].review.allRuns.reason, said)
  assert.match(mixed.history.find(entry => entry.runId === 'rw-second').tokens.reason, said)
  assert.equal(mixed.history.find(entry => entry.runId === 'rw-first').tokens.value, 1000)
})
test('a whole copy of a batch folder counts once in the totals', t => {
  const settled = edit('batches/rw-third/settlement.json', resealed(record => ({ ...record, run: { totalTokens: 30 } })))
  assert.equal(collect(instanceOf(t, both(settled, inst => cpSync(join(inst, 'batches/rw-third'), join(inst, 'batches/rw-zcopy'), { recursive: true }))), OPTS).instanceTokens.value, 30)
})
