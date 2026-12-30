// Tests for the read-only dashboard (scripts/dashboard.mjs, src/dashboard/).
// Fixture: a synthetic Router/Worker batch shaped like a real one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { appendFileSync, cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, lstatSync, symlinkSync, chmodSync, rmSync, existsSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { collect } from '../src/dashboard/collect.mjs'
import { render } from '../src/dashboard/render.mjs'
import { kitWatch } from '../src/dashboard/kit-marker.mjs'
import { digest } from '../src/loop/contracts.mjs'
import { archived as archivedRun, seal, ticketCalls as archiveCalls, writeArchive } from './fixtures/router-worker/archive.mjs'

const FIXTURES = fileURLToPath(new URL('./fixtures/dashboard/', import.meta.url))
const SCRIPT = fileURLToPath(new URL('../scripts/dashboard.mjs', import.meta.url))
const CLIENT = fileURLToPath(new URL('../src/dashboard/client.js', import.meta.url))
const QUOTA_SCRIPT = fileURLToPath(new URL('../scripts/quota-statusline.mjs', import.meta.url))
const RUN = 'rw-3c9e1a42-L101-n2k8q4vz'
const NOW = new Date('2026-11-24T18:00:00Z')
const OPTS = { now: NOW, timezone: 'UTC' }

function instance(name = 'rw-instance') {
  const dir = mkdtempSync(join(tmpdir(), 'dashboard-'))
  cpSync(join(FIXTURES, name), dir, { recursive: true })
  return dir
}

const LOG = '.claude/rw-write-boundary.log.jsonl'
const EXEC = 'sample-project-worker-exec', CHECK = 'sample-project-worker-check', GUARD = 'sample-project-worker-guard'
const batchFile = (inst, file) => join(inst, 'batches', RUN, file)
const deliveryLine = (runId, state, ref) => `${JSON.stringify(seal({ schemaVersion: 1, stage: 'batch-delivery', runId, state, ref, recordedAt: '2026-11-24T17:50:00.000Z' }))}\n`
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'))
const editJSON = (path, edit) => writeFileSync(path, JSON.stringify(edit(readJSON(path)), null, 2))
const page = (inst, opts = {}) => render(collect(inst, { ...OPTS, ...opts }))
const ticket = snap => snap.batch.value.tickets[0]

test('collects the fixture batch values with their sources', () => {
  const snap = collect(join(FIXTURES, 'rw-instance'), OPTS)
  const batch = snap.batch.value, t = ticket(snap)
  assert.equal(snap.project.name.value, 'Sample Project')
  assert.equal(batch.runId, RUN)
  assert.equal(batch.phase, 'archived')
  assert.deepEqual([batch.roundCurrent.value, batch.roundCeiling.value, batch.ticketTotal.value, batch.acceptedCount.value], [1, 1, 1, 0])
  assert.equal(batch.tokens.value, 148758)
  assert.equal(batch.unattributed.guardian.value, 17589)
  assert.equal(batch.mainSession.value, 137732)
  assert.equal(batch.activeTicketId, 'T-1')
  assert.equal(batch.activeKind, 'last-executed')
  assert.equal(t.status, 'blocked')
  assert.equal(t.tokens.value, 131169)
  assert.equal(t.pmPending, true)
  assert.equal(t.archivedWithoutCommit, true)
  assert.deepEqual(t.nodes.map(n => n.state), ['blocked', 'stopped', 'archived'])
  assert.deepEqual(t.nodes.slice(0, 2).map(n => n.tokens.value), [69472, 61697])
  assert.equal(t.rework, 'suggested')
})

test('output tokens and input+cache-creation tokens stay separate meters, never summed', () => {
  const snap = collect(join(FIXTURES, 'rw-instance'), OPTS)
  const batch = snap.batch.value, t = ticket(snap)
  assert.equal(batch.outputTokens.value, 15801)
  assert.match(batch.outputTokens.source, /output meter/)
  assert.equal(t.outputTokens.value, 8383 + 3593)
  assert.match(t.tokens.source, /spentTokens/)
  const html = render(snap)
  for (const mixed of [131169 + 11976, 148758 + 15801, 69472 + 8383]) assert.ok(!html.includes(new Intl.NumberFormat('en-US').format(mixed)), `no summed figure ${mixed}`)
  assert.match(html, /input \+ cache write/)
  assert.match(html, /engine meter/)
})

const SEARCHES = 'Approved searches'
const searchFacts = inst => [...page(inst).matchAll(new RegExp(`<dt>${SEARCHES}</dt><dd>(.*?)</dd>`, 'g'))].map(m => m[1].replace(/<[^>]+>/g, ''))

test('approved searches show as a count, as 0 when none was made, and as not recorded for a batch whose log predates them', () => {
  const inst = instance()
  const predates = searchFacts(inst)
  assert.equal(predates.length, 3, 'both worker steps and the batch')
  for (const fact of predates) assert.match(fact, /not recorded/)
  assert.deepEqual(collect(inst, OPTS).batch.value.searches.value, null)

  const record = (exec, check) => {
    editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, hookLogsSearches: true }))
    editJSON(batchFile(inst, 'after.json'), a => ({ ...a, hook: { ...a.hook, searches: [{ duty: 'exec', agentId: 'ae89b9cc56da94e64', count: exec }, { duty: 'check', agentId: 'aafacd941c9e4135a', count: check }].filter(s => s.count) } }))
    editJSON(batchFile(inst, 'settlement.json'), s => ({ ...s, calls: s.calls.map(c => (c.duty === 'guard' ? c : { ...c, searches: c.duty === 'exec' ? exec : check })) }))
  }
  record(12, 0)
  assert.deepEqual(searchFacts(inst), ['12', '0', '12'])
  record(0, 0)
  assert.deepEqual(searchFacts(inst), ['0', '0', '0'])
})

test('approved searches of a batch not settled yet are counted per batch at the close and still counting per step', () => {
  const inst = instance()
  editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, hookLogsSearches: true }))
  editJSON(batchFile(inst, 'after.json'), a => ({ ...a, hook: { ...a.hook, searches: [{ duty: 'exec', agentId: null, count: 4 }] } }))
  rmSync(batchFile(inst, 'settlement.json'))
  const batch = collect(inst, OPTS).batch.value
  assert.deepEqual([batch.searches.value, ...batch.tickets[0].nodes.slice(0, 2).map(n => n.searches.state)], [4, 'counting', 'counting'])
  editJSON(batchFile(inst, 'after.json'), a => { const { searches: _none, ...hook } = a.hook; return { ...a, hook } })
  const blind = collect(inst, OPTS).batch.value
  assert.deepEqual([blind.searches.state, ...blind.tickets[0].nodes.slice(0, 2).map(n => n.searches.state)], ['unavailable', 'unavailable', 'unavailable'], 'the hook logged no worker call: no figure will come at settlement')
})

test('no prototype sample value appears in the page', () => {
  const inst = instance()
  editJSON(join(inst, 'profiles/team-mode.json'), mode => ({ ...mode, staffing: {} }))
  const html = page(inst)
  for (const sample of ['US-19', 'US-20', 'US-21', 'US-22', 'US-23', 'OBS-04', '96.4k', '84.2k', '362.4k', '128.6k', '41%', '63%', '17:40', 'v0.4', '18 / 30', '60%', '2分18秒', '空列表恢复', 'Europe/Paris', 'Opus', 'opus', '示例', 'sample data']) {
    assert.ok(!html.includes(sample), `prototype sample "${sample}" must not appear`)
  }
  assert.equal(ticket(collect(inst, OPTS)).nodes[0].model.state, 'unavailable')
})

test('quota unknown, stale and not-started each use their own copy (M4)', () => {
  const inst = instance(), quota = join(inst, 'quota.json')
  const write = sampledAt => writeFileSync(quota, JSON.stringify({ account_id: 'acct', sampled_at: sampledAt, windows: { five_hour: { used_percentage: 37, resets_at: '2026-11-24T20:00:00Z' } } }))
  write('2026-11-24T17:58:00Z')
  const fresh = page(inst, { quota })
  assert.match(fresh, /data-quota-state="available"/)
  assert.match(fresh, /width:37%/)
  write('2026-11-24T12:00:00Z')
  const old = page(inst, { quota })
  assert.match(old, /data-quota-state="stale"/)
  assert.match(old, /Stale/)
  editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, tickets: [...b.tickets, { ...b.tickets[0], id: 'US-99', title: 'Queued ticket' }] }))
  const queued = collect(inst, OPTS).batch.value.tickets.find(t => t.id === 'US-99')
  assert.equal(queued.status, 'queued')
  assert.equal(queued.attempt.state, 'unavailable')
  assert.match(render(collect(inst, OPTS)), /Not dispatched/)
})

test('a replayed batch folder, settlement row or log line is not counted twice (M5)', () => {
  const inst = instance()
  const before = collect(inst, OPTS)
  editJSON(batchFile(inst, 'settlement.json'), s => ({ ...s, calls: [...s.calls, ...s.calls] }))
  cpSync(join(inst, 'batches', RUN), join(inst, 'batches', `${RUN}-replay`), { recursive: true })
  const log = join(inst, '.claude/rw-write-boundary.log.jsonl')
  writeFileSync(log, readFileSync(log, 'utf8').repeat(3))
  const after = collect(inst, OPTS)
  assert.equal(after.instanceTokens.value, before.instanceTokens.value)
  assert.equal(after.instanceTokens.value, 148758)
  assert.deepEqual(ticket(after).nodes.map(n => n.tokens.value), ticket(before).nodes.map(n => n.tokens.value))
  assert.equal(after.batch.value.unattributed.guardian.value, 17589)
  assert.deepEqual(ticket(after).nodes[0].elapsedMs, ticket(before).nodes[0].elapsedMs)
})

test('round, ticket total and accepted count come from their own records, not from Round (A1, M5)', () => {
  const inst = instance()
  editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, args: { ...b.args, rounds: 5 } }))
  const batch = collect(inst, OPTS).batch.value
  assert.equal(batch.roundCeiling.value, 5)
  assert.equal(batch.roundCurrent.value, 1)
  assert.equal(batch.ticketTotal.value, 1)
  assert.equal(batch.acceptedCount.value, 0)
})

test('output the engine did not count is shown as unavailable, never as 0; the batch shows the whole output once settled', () => {
  const inst = instance()
  editJSON(batchFile(inst, 'return.json'), r => ({ ...r, budgetStatus: { ...r.budgetStatus, unmeasured: { calls: 1, cause: 'resumed-run' } }, results: r.results.map(x => ({ ...x, workerTokens: null })) }))
  const before = collect(inst, OPTS), t = ticket(before)
  assert.deepEqual([before.batch.value.outputTokens.state, t.outputTokens.state, t.nodes[0].outputTokens.state, t.nodes[1].outputTokens.value], ['unavailable', 'unavailable', 'unavailable', 3593])
  editJSON(batchFile(inst, 'settlement.json'), s => ({ ...s, run: { ...s.run, wholeOutput: { unit: 'output', spentTokens: 24000, stopLine: 48000, reached: false } } }))
  assert.equal(collect(inst, OPTS).batch.value.outputTokens.value, 24000)
})

test('output shows the figure the settlement judged, although the engine reported no missed call; a part of the output is shown as at least', () => {
  const inst = instance(), settledAs = wholeOutput => editJSON(batchFile(inst, 'settlement.json'), s => ({ ...s, run: { ...s.run, wholeOutput } }))
  settledAs({ unit: 'output', spentTokens: 61000, stopLine: 48000, reached: true })
  assert.equal(collect(inst, OPTS).batch.value.outputTokens.value, 61000)
  assert.doesNotMatch(page(inst), /at least <[^>]*>61,000/)
  settledAs({ unit: 'output', spentTokens: null, measuredTokens: 52000, stopLine: 48000, reached: true })
  assert.equal(collect(inst, OPTS).batch.value.outputTokens.value, 52000)
  assert.match(page(inst), /at least (<[^>]*>)*52,000/)
})

test('rework distinguishes return suggested from re-dispatched (A4)', () => {
  const inst = instance()
  assert.match(page(inst), /data-rework="suggested"/)
  editJSON(batchFile(inst, 'return.json'), r => ({ ...r, results: r.results.map(x => ({ ...x, workerStatus: 'succeeded', priorAttempts: [{ attempt: 1 }], attempts: 2 })) }))
  const t = ticket(collect(inst, OPTS))
  assert.equal(t.rework, 'redispatched')
  assert.equal(t.nodes[0].state, 'done')
  assert.equal(t.nodes[1].state, 'failed')
  assert.match(render(collect(inst, OPTS)), /data-rework="redispatched"/)
})

test('instance text is HTML-escaped', () => {
  const inst = instance()
  const evil = '<script>alert("x")</script><img src=x onerror=alert(1)>'
  editJSON(batchFile(inst, 'return.json'), r => ({ ...r, results: r.results.map(x => ({ ...x, worker: { ...x.worker, notes: evil, outcome: evil } })) }))
  editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, tickets: b.tickets.map(t => ({ ...t, title: evil })) }))
  const html = page(inst)
  assert.ok(!html.includes(evil))
  assert.ok(!html.includes('<img src=x'))
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'))
  assert.equal((html.match(/<script>/g) ?? []).length, 1, 'only the page script')
})

test('an open batch with no engine result yet shows counting and unrecorded, not zeros', () => {
  const inst = instance()
  cpSync(batchFile(inst, 'batch.json'), join(inst, 'rw-batch.json'))
  writeFileSync(join(inst, LOG), '')
  const snap = collect(inst, OPTS), batch = snap.batch.value
  assert.equal(batch.phase, 'open')
  assert.equal(batch.roundCurrent.value, 1)
  assert.equal(batch.tokens.state, 'counting')
  assert.equal(batch.acceptedCount.state, 'unavailable')
  assert.equal(ticket(snap).status, 'unrecorded')
  assert.equal(ticket(snap).tokens.state, 'counting')
  render(snap)
})

test('an instance with no team mode file says that no Router/Worker team is installed and what the owner does next', () => {
  const inst = mkdtempSync(join(tmpdir(), 'dashboard-'))
  mkdirSync(join(inst, 'profiles'))
  writeFileSync(join(inst, 'profiles/project.md'), '# Project Profile\n\n```yaml\nproject:\n  name: "Sample Project"\n  slug: "sample-project"\n```\n')
  const snap = collect(inst, OPTS)
  assert.equal(snap.project.name.value, 'Sample Project')
  assert.equal(snap.project.mode.value, 'no Router/Worker team installed')
  assert.equal(snap.batch.state, 'unavailable')
  assert.equal(snap.instanceTokens.state, 'unavailable')
  const html = render(snap)
  assert.match(html, /Batch view unavailable/)
  assert.match(html, /No Router\/Worker team is installed\. Next: the owner installs one \(docs\/staffing\.md\) or switches an earlier team to it \(docs\/upgrade\.md\)\./)
  assert.doesNotMatch(JSON.stringify([snap.project.mode, snap.batch, snap.instanceTokens]), /specialist/i)
  assert.ok(!html.includes('class="sidebar"'))
})

test('the CLI writes one offline page and leaves the instance untouched', () => {
  const inst = instance()
  const listing = dir => readdirSync(dir, { recursive: true }).sort().map(f => `${f}:${statSync(join(dir, f)).mtimeMs}`)
  const before = listing(inst)
  const html = execFileSync(process.execPath, [SCRIPT, '--instance', inst, '--now', NOW.toISOString()], { encoding: 'utf8' })
  assert.deepEqual(listing(inst), before)
  assert.match(html, /^<!doctype html>/)
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/)
  assert.ok(!/<link\b|\bsrc=|@import|url\(/.test(html), 'no external resource')
  assert.deepEqual([...new Set(html.match(/https?:\/\/[^"'\s)]+/g))], ['http://www.w3.org/2000/svg'])
  rmSync(inst, { recursive: true, force: true })
})

test('the CLI refuses a missing instance with exit 2', () => {
  const missing = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' })
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /--instance is required/)
  const wrong = spawnSync(process.execPath, [SCRIPT, '--instance', join(tmpdir(), 'no-such-instance-dashboard')], { encoding: 'utf8' })
  assert.equal(wrong.status, 2)
})

// An open batch of two tickets at the root, with the tool calls the hook logged so far.
function openBatch(inst, { calls = [], maxAttempts = 1 } = {}) {
  editJSON(batchFile(inst, 'batch.json'), b => {
    const second = { ...b.tickets[0], id: 'T-2', title: 'Second ticket' }
    return { ...b, tickets: [...b.tickets, second], args: { ...b.args, rounds: 2, maxAttemptsPerTicket: maxAttempts, plan: [...b.args.plan, { ...b.args.plan[0], ticket: 'T-2', title: 'Second ticket' }] } }
  })
  cpSync(batchFile(inst, 'batch.json'), join(inst, 'rw-batch.json'))
  const at = minute => `2026-11-24T17:${String(10 + minute).padStart(2, '0')}:00.000Z`
  writeFileSync(join(inst, LOG), calls.map(([agentType, minute]) => JSON.stringify({ at: at(minute), tool: 'Bash', agentType, judged: true, decision: 'approve' })).join('\n'))
  return inst
}

// The detail panel of one step of the path: "<ticket index>.exec", "<ticket index>.check", "review", "commit" or "delivery".
function stepPanel(html, id) {
  const from = html.indexOf(`<section class="inspector" data-panel="${id}"`), next = html.indexOf('<section class="inspector"', from + 1)
  assert.ok(from >= 0, `the page has a panel for step ${id}`)
  return html.slice(from, next < 0 ? undefined : next)
}

function stat(html, key) {
  const from = html.indexOf(`data-stat="${key}"`)
  return html.slice(from, html.indexOf('</div>', from))
}

test('a ticket whose worker the hook logged shows as running, not as not started (A1)', () => {
  const inst = openBatch(instance(), { calls: [[EXEC, 0], [CHECK, 5], [EXEC, 9]] })
  const snap = collect(inst, OPTS), batch = snap.batch.value
  const [first, second] = batch.tickets
  assert.equal(batch.activeTicketId, 'T-2')
  assert.equal(batch.activeKind, 'running')
  assert.equal(second.status, 'running')
  assert.deepEqual(second.nodes.map(n => n.state), ['running', 'pending', 'pending'])
  assert.equal(second.attempt.value, 1)
  assert.equal(second.nodes[0].event.at.value, '2026-11-24T17:19:00.000Z', 'first tool call of this ticket, not of the first one')
  assert.equal(second.nodes[1].event.at.state, 'unavailable', 'the checker of the first ticket is not this one\'s')
  assert.equal(first.status, 'ran')
  assert.deepEqual(first.nodes.map(n => n.state), ['returned', 'returned', 'pending'])
  const html = render(snap), panel = stepPanel(html, '1.exec')
  const execCard = html.slice(html.lastIndexOf('<button', html.indexOf('data-select-node="1.exec"')), html.indexOf('data-select-node="1.check"'))
  assert.match(panel, /<dt>Attempt<\/dt><dd>1 of 1<\/dd>/)
  assert.ok(!panel.includes('Not dispatched'), 'detail panel')
  assert.match(execCard, /data-node-state="running"[^]*<span class="node-state">Running · <time data-tick="up" data-at="1795540740000"[^>]*>41 min 0 s<\/time><\/span><span>Attempt 1<\/span>/, 'step card')
  assert.match(execCard, /class="node blue selected"/, 'the page opens on the step at work')
  assert.match(panel, /Worker at work/)
  assert.ok(!html.includes('Implement: Not started'))
})

test('a checker at work makes the ticket checking and its worker finished (A1)', () => {
  const inst = openBatch(instance(), { calls: [[EXEC, 0], [CHECK, 5]] })
  const t = ticket(collect(inst, OPTS))
  assert.equal(t.status, 'checking')
  assert.deepEqual(t.nodes.map(n => n.state), ['returned', 'running', 'pending'])
  assert.equal(t.focusNode, 1)
})

test('the round of an open batch comes from the log, or falls back to round 1 (A3)', () => {
  const calls = [[EXEC, 0], [CHECK, 5], [EXEC, 9]]
  const live = collect(openBatch(instance(), { calls }), OPTS).batch.value
  assert.equal(live.roundCurrent.value, 2)
  assert.match(live.roundCurrent.source, /approx/)
  assert.match(stat(page(openBatch(instance(), { calls })), 'round'), /Round<\/span><span class="stat-value"><strong class="num"><span class="field" data-state="derived">2 <span class="muted">\(approx\.\)<\/span><\/span><\/strong>/)
  const empty = collect(openBatch(instance()), OPTS).batch.value
  assert.equal(empty.roundCurrent.value, 1)
  assert.match(stat(page(openBatch(instance())), 'round'), /<strong class="num"><span class="field" data-state="derived">1</)
  const retries = collect(openBatch(instance(), { maxAttempts: 2, calls }), OPTS).batch.value
  assert.equal(retries.roundCurrent.value, 1)
  assert.equal(retries.roundIsLowerBound, true)
  assert.equal(retries.activeTicketId, null, 'with retries a worker run may be a second attempt, so no ticket is named')
  assert.deepEqual(retries.tickets.map(t => t.status), ['unrecorded', 'unrecorded'])
})

test('a check-only ticket opens its round with its checker; the page names no ticket where the log cannot tell checkers apart', () => {
  const live = (checkOnly, calls) => {
    const inst = openBatch(instance(), { calls })
    for (const file of [batchFile(inst, 'batch.json'), join(inst, 'rw-batch.json')]) editJSON(file, b => ({ ...b, args: { ...b.args, plan: b.args.plan.map((p, i) => ({ ...p, checkOnly: checkOnly[i] })) } }))
    const batch = collect(inst, OPTS).batch.value
    return [batch.activeTicketId, batch.tickets.map(t => t.status), batch.roundCurrent.value, batch.roundIsLowerBound]
  }
  const first = [CHECK, 0], second = [[EXEC, 4], [CHECK, 8]]
  assert.deepEqual(live([true, false], [first]), ['T-1', ['checking', 'unrecorded'], 1, false])
  assert.deepEqual(live([true, false], [first, second[0]]), ['T-2', ['ran', 'running'], 2, false], 'the next worker is the next ticket\'s')
  assert.deepEqual(live([true, false], [first, ...second]), ['T-2', ['ran', 'checking'], 2, false])
  // One checker writes many lines: a second checker line may be the next check-only ticket's checker.
  assert.deepEqual(live([false, true], [[EXEC, 0], [CHECK, 5]]), ['T-1', ['checking', 'unrecorded'], 1, false])
  assert.deepEqual(live([false, true], [[EXEC, 0], [CHECK, 5], [CHECK, 7]]), [null, ['unrecorded', 'unrecorded'], 1, true])
  assert.deepEqual(live([true, true], [first, [CHECK, 3]]), [null, ['unrecorded', 'unrecorded'], 1, true])
  // A worker call where a check-only ticket is next is no round the plan can name.
  assert.deepEqual(live([false, true], [[EXEC, 0], [CHECK, 5], [EXEC, 9]]), [null, ['unrecorded', 'unrecorded'], 1, true])
  assert.deepEqual(live([true, false], [[EXEC, 0]]), [null, ['unrecorded', 'unrecorded'], 1, true])
})

// A Claude Code session folder as measure-spawn.mjs reads it.
function transcripts(agents, session = 50000) {
  const dir = join(mkdtempSync(join(tmpdir(), 'dashboard-tx-')), 'session')
  const entry = (id, input, cacheCreate, timestamp = '2026-11-24T17:10:00.000Z') => JSON.stringify({ type: 'assistant', timestamp, message: { id, model: 'claude-test', usage: { input_tokens: input, cache_creation_input_tokens: cacheCreate, cache_read_input_tokens: 9, output_tokens: 7 } } })
  writeFileSync(`${dir}.jsonl`, `${entry('main', session, 0)}\n`)
  const wf = join(dir, 'subagents', 'workflows', 'wf_1')
  mkdirSync(wf, { recursive: true })
  for (const a of agents) {
    writeFileSync(join(wf, `agent-${a.id}.jsonl`), `${entry(`m-${a.id}`, a.tokens - 100, 100, a.at)}\n`)
    writeFileSync(join(wf, `agent-${a.id}.meta.json`), JSON.stringify({ agentType: a.type, description: a.label }))
  }
  return dir
}

test('the running token figure is read from a meter output of more than 1 MiB', () => {
  const inst = openBatch(instance(), { calls: [[EXEC, 0]] })
  const label = `T-1 · ${'x'.repeat(200000)} · Build`
  const tx = transcripts(Array.from({ length: 8 }, (_, i) => ({ id: `big${i}`, type: EXEC, label, tokens: 1000 })))
  assert.equal(collect(inst, { ...OPTS, transcripts: tx }).batch.value.tokens.value, 8000)
})

test('an open batch shows the running token figure from the transcripts, or when the figure will exist (A2)', () => {
  const inst = openBatch(instance(), { calls: [[EXEC, 0], [CHECK, 5], [EXEC, 9]] })
  const tx = transcripts([
    { id: 'x1', type: EXEC, label: 'T-1 · Move shared modules · Build', tokens: 40000 },
    { id: 'c1', type: CHECK, label: 'T-1 · Move shared modules · Verify', tokens: 20000 },
    { id: 'x2', type: EXEC, label: 'T-2 · Second ticket · Build', tokens: 15000 },
    { id: 'ae89b9cc56da94e64', type: EXEC, label: 'T-1 · Move shared modules · Build', tokens: 99999, at: '2026-11-24T16:40:00.000Z' },
    { id: 'g0', type: GUARD, label: 'guardian · rw-0000000-L1-other · Audit', tokens: 77777 },
  ])
  const snap = collect(inst, { ...OPTS, transcripts: tx }), batch = snap.batch.value
  assert.equal(batch.tokens.value, 75000, 'unsettled agents of this batch only: a settled agent and another batch guardian are left out')
  assert.match(batch.tokens.source, /running/)
  assert.equal(batch.tickets[0].tokens.value, 60000)
  assert.deepEqual(batch.tickets[0].nodes.slice(0, 2).map(n => n.tokens.value), [40000, 20000])
  assert.equal(batch.tickets[1].tokens.value, 15000)
  assert.equal(batch.mainSession.value, 50000)
  assert.match(render(snap), /75,000 <span class="muted">\(approx\.\)<\/span>/)
  assert.equal(collect(inst, OPTS).batch.value.tokens.state, 'counting')
  assert.match(page(inst), /figure exists at settlement, after the batch closes/)
})

test('the batch shows the last delivery step deliver recorded for its commits, or that none is recorded yet', () => {
  const inst = instance()
  assert.equal(collect(inst, OPTS).batch.value.delivery.state, 'not-applicable', 'a batch with no commit has nothing to deliver')
  assert.doesNotMatch(page(inst), /<dt>Delivery/)
  writeFileSync(batchFile(inst, 'commits.json'), JSON.stringify({ runId: RUN, commits: [{ ticket: 'T-1', sha: 'a'.repeat(40) }] }))
  assert.match(page(inst), /no delivery recorded yet: rw-batch\.mjs deliver/)
  writeFileSync(batchFile(inst, 'delivery.jsonl'), deliveryLine(RUN, 'pushed', 'origin/work') + deliveryLine(RUN, 'merged', '!7'))
  assert.equal(collect(inst, OPTS).batch.value.delivery.value, 'merged · !7')
  assert.match(page(inst), /<dt>Delivery<\/dt><dd><span class="field" data-state="available">merged · !7</)
})

test('an earlier batch settled as not metered lends no agent to the running figure', () => {
  const inst = openBatch(instance(), { calls: [[EXEC, 0]] })
  writeFileSync(batchFile(inst, 'settlement.json'), JSON.stringify({ schemaVersion: 1, stage: 'batch-not-metered', runId: 'rw-0000000-L1-earlier', reason: 'transcripts gone', markedAt: '2026-11-24T16:50:00.000Z' }))
  const tx = transcripts([
    { id: 'old', type: EXEC, label: 'T-1 · Move shared modules · Build', tokens: 70000, at: '2026-11-24T16:30:00.000Z' },
    { id: 'new', type: EXEC, label: 'T-1 · Move shared modules · Build', tokens: 10000 },
  ])
  const batch = collect(inst, { ...OPTS, transcripts: tx }).batch.value
  assert.equal(batch.tokens.value, 10000, 'an agent started before the batch opened is not this batch\'s')
  assert.equal(batch.tickets[0].tokens.value, 10000)
})

test('an unsettled batch that is no longer open says not settled yet, never running', () => {
  const inst = instance()
  rmSync(batchFile(inst, 'settlement.json'))
  const tx = transcripts([{ id: 'x1', type: EXEC, label: 'T-1 · Move shared modules · Build', tokens: 40000, at: '2026-11-24T16:59:00.000Z' }])
  const snap = collect(inst, { ...OPTS, transcripts: tx }), batch = snap.batch.value
  assert.equal(batch.phase, 'archived')
  assert.equal(batch.tokens.value, 40000)
  for (const source of [batch.tokens.source, batch.tickets[0].tokens.source, batch.tickets[0].nodes[0].tokens.source]) {
    assert.match(source, /not settled yet, approx\./)
    assert.doesNotMatch(source, /running/)
  }
  assert.match(render(snap), /40,000 <span class="muted">\(not settled yet, approx\.\)<\/span>/)
})

test('the engine output figure shows its ceiling and its 80% stop line (A6)', () => {
  const inst = instance()
  assert.match(page(inst), /15,801<\/span><br><span class="muted small" data-ceiling>of 21,000 · stop line 16,800 \(80%\)<\/span>/)
  editJSON(batchFile(inst, 'batch.json'), ({ ceiling, ...b }) => b)
  const older = collect(inst, OPTS).batch.value.outputCeiling
  assert.deepEqual(older.value, { ceiling: 21000, stopLine: 16800 })
  assert.equal(older.state, 'derived')
  assert.match(page(openBatch(instance())), /data-ceiling>of 21,000 · stop line 16,800/, 'the ceiling shows before the engine returns')
})

test('the PM session cost sits in the headline and says it covers the whole session (A7)', () => {
  const html = page(instance())
  const from = html.indexOf('class="project-stats"'), stats = html.slice(from, html.indexOf('</div></div>', from))
  assert.match(stats, /data-stat="main-session"><span class="stat-label">PM session<\/span><span class="stat-value"><strong class="num"><span class="field" data-state="available">137,732<\/span><\/strong><span class="muted">whole session</)
  assert.ok(!html.includes('<dt>Main session</dt>'))
})

async function until(check, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return true
    await new Promise(r => setTimeout(r, 100))
  }
  return false
}

test('--watch rewrites the page from the instance, and --refresh adds the reload tag (A4)', async () => {
  const inst = instance(), out = join(mkdtempSync(join(tmpdir(), 'dashboard-out-')), 'dash.html')
  const child = spawn(process.execPath, [SCRIPT, '--instance', inst, '--out', out, '--watch', '1', '--refresh'], { stdio: 'ignore' })
  try {
    assert.ok(await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('</html>')), 'first page written')
    assert.match(readFileSync(out, 'utf8'), /^<!doctype html>\n<html lang="en" data-refresh="1">/, 'the page script reloads it: a reload tag would drop the fragment')
    editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, tickets: b.tickets.map(t => ({ ...t, title: 'Retitled while watching' })) }))
    assert.ok(await until(() => readFileSync(out, 'utf8').includes('Retitled while watching')), 'page rewritten from the changed instance')
  } finally { child.kill() }
  const once = execFileSync(process.execPath, [SCRIPT, '--instance', inst, '--now', NOW.toISOString()], { encoding: 'utf8' })
  assert.ok(!once.includes('data-refresh=') && !once.includes('http-equiv="refresh"'), 'no reload unless asked')
  for (const [args, message] of [[['--watch', '1'], /--out/], [['--out', out, '--refresh'], /--watch/], [['--out', out, '--watch', '0'], /whole seconds/]]) {
    const r = spawnSync(process.execPath, [SCRIPT, '--instance', inst, ...args], { encoding: 'utf8' })
    assert.equal(r.status, 2)
    assert.match(r.stderr, message)
  }
})

test('--watch says when the kit changed since it started, keeps writing the page, and a new start no longer says so', async () => {
  const inst = instance(), dir = mkdtempSync(join(tmpdir(), 'dashboard-kit-')), out = join(dir, 'dash.html'), kit = join(dir, 'kit')
  for (const part of ['src', 'scripts', 'config']) cpSync(fileURLToPath(new URL(`../${part}`, import.meta.url)), join(kit, part), { recursive: true })
  const watch = () => spawn(process.execPath, [join(kit, 'scripts/dashboard.mjs'), '--instance', inst, '--out', out, '--watch', '1'], { stdio: 'ignore' })
  const written = () => (existsSync(out) ? readFileSync(out, 'utf8') : ''), said = () => written().includes('data-kit-changed')
  const retitle = title => editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, tickets: b.tickets.map(t => ({ ...t, title })) }))
  const module = join(kit, 'src/router-worker/measures.mjs'), source = readFileSync(module, 'utf8')
  let child = watch()
  try {
    retitle('Before the update')
    assert.ok(await until(() => written().includes('Before the update')))
    assert.ok(!said(), 'an unchanged kit shows no line')
    writeFileSync(module, `${source}\n`)
    assert.ok(await until(said), 'the changed kit is named')
    assert.match(written(), /<div class="pm-banner" role="status" data-kit-changed><strong>The kit changed since this dashboard started\.<\/strong> Restart the dashboard command\.<\/div>/)
    const html = written(), at = part => html.indexOf(part)
    assert.ok(at('<div class="top">') < at('data-kit-changed') && at('data-kit-changed') < at('<div class="panes">'), 'the line stands above the panes, which the to-do view and a narrow window hide')
    rmSync(module)
    retitle('After the update')
    assert.ok(await until(() => written().includes('After the update')), 'the page is still rewritten')
    assert.ok(said(), 'a kit file that is gone is a change')
    assert.equal(child.exitCode, null)
    child.kill()
    writeFileSync(module, `${source}\n`)
    rmSync(out)
    child = watch()
    assert.ok(await until(() => written().includes('</html>')))
    assert.ok(!said())
  } finally { child.kill() }
})

test('a scan of the kit that fails keeps the last answer, and a start that could not be read is taken on a later pass', () => {
  const answers = scans => { const left = [...scans], changed = kitWatch(() => left.shift()); return scans.slice(1).map(() => changed()) }
  assert.deepEqual(answers(['a', 'a', null, 'a']), [false, false, false])
  assert.deepEqual(answers(['a', 'b', null, 'b']), [true, true, true])
  assert.deepEqual(answers([null, null, 'a', 'a', null, 'b', null]), [false, false, false, false, true, true])
})

// A clean, committed batch next to the halted fixture one: the second run of T-1.
const RUN2 = 'rw-3c9e1a42-L105-p7r2m1xw'
function secondRun(inst, { sha = 'b'.repeat(40) } = {}) {
  const dir = join(inst, 'batches', RUN2)
  cpSync(join(inst, 'batches', RUN), dir, { recursive: true })
  rmSync(join(dir, 'abandoned.json'))
  const edit = (file, f) => editJSON(join(dir, file), f)
  edit('batch.json', b => ({ ...b, runId: RUN2, openedAt: '2026-11-24T17:20:00.000Z' }))
  edit('return.json', r => ({ ...r, runId: RUN2, haltReason: 'count-complete', haltRequiresAcknowledgement: false, fixRetestQueue: [],
    results: r.results.map(x => ({ ...x, workerStatus: 'succeeded', verificationStatus: 'passed', needsFixRetest: false,
      verifier: { summary: 'All pass.', failures: [], commandsRun: [{ command: 'npm run lint', exitCode: 0 }, { command: 'npm test', exitCode: 1 }, { command: 'npm test', exitCode: 0 }] } })) }))
  edit('after.json', a => ({ ...a, runId: RUN2, closedAt: '2026-11-24T17:40:00.000Z', status: 'review', holdAll: false, findings: [], account: { ...a.account, blockers: [] },
    tickets: a.tickets.map(t => ({ ...t, status: 'passed', changedPaths: ['package.json'], review: { required: ['security', 'architect'], because: [], flaggedFiles: ['package.json'] } })),
    checkRuns: { attribution: 'batch', commands: [{ command: 'npm test', needed: 1, seen: 2 }] },
    verification: { ran: true, failed: false, commands: [{ command: 'npm test', exit: 0, timedOut: false }], dropped: [], changed: [] } }))
  edit('settlement.json', s => ({ ...s, runId: RUN2, tickets: s.tickets.map(t => ({ ...t, spentTokens: 101531 })), run: { ...s.run, totalTokens: 119120 } }))
  writeFileSync(join(dir, 'reviews.json'), JSON.stringify({ schemaVersion: 1, runId: RUN2, entries: [
    { reviewer: 'security', attempt: 1, outcome: 'refused', tickets: [] },
    { reviewer: 'security', attempt: 2, outcome: 'accepted', tickets: [{ id: 'T-1', verdict: 'passed' }] },
  ] }))
  writeFileSync(join(dir, 'commit.json'), JSON.stringify({ schemaVersion: 1, stage: 'batch-committed', commits: [{ ticket: 'T-1', sha }] }))
  return inst
}

// A closed, uncommitted batch of two tickets, T-1 and T-2: each result and each entry of the close record is the caller's.
function pairRun(inst, results, closed) {
  const dir = join(secondRun(inst), 'batches', RUN2), ids = ['T-1', 'T-2']
  rmSync(join(dir, 'commit.json'))
  editJSON(join(dir, 'batch.json'), b => ({ ...b, tickets: ids.map(id => ({ ...b.tickets[0], id })), args: { ...b.args, plan: ids.map(id => ({ ...b.args.plan[0], ticket: id })) } }))
  editJSON(join(dir, 'return.json'), r => ({ ...r, results: results.map((over, i) => ({ ...r.results[0], iter: i + 1, ticket: ids[i], ...over })) }))
  editJSON(join(dir, 'after.json'), a => ({ ...a, commits: [], tickets: closed.map((entry, i) => ({ id: ids[i], changedPaths: [], ...entry })) }))
  return inst
}
const NOT_PASSED = { workerStatus: 'succeeded', verificationStatus: 'failed', needsFixRetest: true, verifier: { summary: 'One test fails.', failures: ['npm test'], commandsRun: [{ command: 'npm test', exitCode: 1 }] } }
const SKIPPED = { workerStatus: 'skipped', verificationStatus: 'skipped', executionStatus: 'skipped', worker: null, verifier: null, workerTokens: 0, verifierTokens: 0, attempts: 0, needsFixRetest: false, skippedBecauseOf: ['T-1'] }

test('a ticket that passed its own check and is held at batch close is not shown as accepted', () => {
  const inst = pairRun(instance(), [{}, NOT_PASSED], [
    { status: 'not-passed', workerStatus: 'succeeded', verificationStatus: 'passed', waitsOn: ['T-2'] },
    { status: 'not-passed', workerStatus: 'succeeded', verificationStatus: 'failed' }])
  const snap = collect(inst, OPTS), [held, failed] = snap.batch.value.tickets, html = render(snap)
  assert.equal(snap.batch.value.acceptedCount.value, 0)
  assert.deepEqual([held.status, failed.status], ['held', 'failed'])
  assert.deepEqual(held.nodes.map(n => n.state), ['done', 'done', 'pending'], 'the checker verdict stays as step history')
  assert.match(html, /data-ticket="T-1"[^]*?data-status="held">Held at batch close · not committed<[^]*?data-close-note>It waits on T-2, which did not pass\.</)
  assert.ok(!html.includes('Accepted · awaiting commit'), 'no ticket label contradicts 0 accepted')
  editJSON(join(inst, 'batches', RUN2, 'after.json'), a => ({ ...a, tickets: a.tickets.map(t => (t.id === 'T-1' ? { ...t, waitsOn: undefined, ticketFiles: 'failed' } : t)) }))
  assert.match(page(inst), /data-ticket="T-1"[^]*?data-status="held"[^]*?data-close-note>The kit&#39;s check of its files failed\.</)
})

test('a ticket the close record does not pass for a reason of its own keeps that reason, and is never shown in progress', () => {
  const close = (result, entry) => collect(pairRun(instance(), [result, {}], [entry, { status: 'passed' }]), { ...OPTS }).batch.value.tickets[0]
  const blocked = close({ workerStatus: 'blocked', needsRecovery: true }, { status: 'not-passed', workerStatus: 'blocked', verificationStatus: 'passed' })
  assert.deepEqual([blocked.status, blocked.closeNote], ['blocked', null], 'a blocked worker whose check passed is blocked, not held by another ticket')
  const idle = close({ workerStatus: 'no_progress', needsRecovery: true }, { status: 'not-passed', workerStatus: 'no_progress', verificationStatus: 'passed' })
  assert.deepEqual([idle.status, idle.nodes.map(n => n.state)], ['held', ['failed', 'done', 'pending']], 'a passed check is not labelled as a verification that did not pass')
  const halted = (result, entry) => { const inst = pairRun(instance(), [result, {}], [entry, { status: 'not-passed', workerStatus: 'succeeded', verificationStatus: 'passed', waitsOn: ['T-1'] }])
    editJSON(join(inst, 'batches', RUN2, 'return.json'), r => ({ ...r, haltRequiresAcknowledgement: true })); return collect(inst, OPTS).batch.value.tickets.map(t => t.pmPending) }
  assert.deepEqual(halted({ workerStatus: 'no_progress', needsRecovery: true }, { status: 'not-passed', workerStatus: 'no_progress', verificationStatus: 'passed' }), [true, false], 'the halt waits for the PM on the ticket that stopped it, not on one held with it')
  const pending = close({ done: false, deliveryStatus: 'pending' }, { status: 'not-passed', workerStatus: 'succeeded', verificationStatus: 'passed' })
  assert.deepEqual([pending.status, pending.closeNote], ['held', { kind: 'held', tickets: [] }])
  assert.match(render(collect(pairRun(instance(), [{ done: false }, {}], [{ status: 'not-passed', workerStatus: 'succeeded', verificationStatus: 'passed' }, { status: 'passed' }]), OPTS)),
    /data-ticket="T-1"[^]*?data-status="held"[^]*?data-close-note>The close record gives it as not passed\.</)
})

test('a ticket whose checker could not prove a clause is shown as not proven, with the clause, and never as held or failed', () => {
  const unproven = { workerStatus: 'succeeded', verificationStatus: 'unproven', needsFixRetest: false, needsRecovery: true,
    verifier: { summary: 'One clause cannot be proved here.', failures: [], commandsRun: [{ command: 'npm test', exitCode: 0 }],
      clauses: [{ clause: 1, verdict: 'pass', evidence: 'npm test' }, { clause: 2, verdict: 'unproven', evidence: 'no <device> in this sandbox' }] } }
  const inst = pairRun(instance(), [unproven, {}], [{ status: 'not-passed', workerStatus: 'succeeded', verificationStatus: 'unproven' }, { status: 'passed' }])
  editJSON(join(inst, 'batches', RUN2, 'batch.json'), b => ({ ...b, tickets: b.tickets.map(t => ({ ...t, acceptance: ['The suite passes.', 'The label prints on the device.'] })) }))
  editJSON(join(inst, 'batches', RUN2, 'return.json'), r => ({ ...r, haltRequiresAcknowledgement: true }))
  const snap = collect(inst, OPTS), [tk] = snap.batch.value.tickets, html = render(snap)
  assert.deepEqual([tk.status, tk.closeNote, tk.pmPending, tk.rework], ['unproven', null, true, 'none'])
  assert.deepEqual([tk.nodes.map(n => n.state), tk.focusNode], [['done', 'unproven', 'pending'], 1])
  assert.deepEqual(tk.nodes[1].unproven, ['Clause 2 (The label prints on the device.): no <device> in this sandbox'])
  assert.match(html, /data-ticket="T-1"[^]*?data-node-state="unproven"[^]*?data-status="unproven">Acceptance not proven · awaiting PM</)
  assert.match(html, /Acceptance clauses not proven<\/div><ul class="failures" data-unproven><li>Clause 2 \(The label prints on the device\.\): no &lt;device&gt; in this sandbox<\/li>/)
  const odd = { ...unproven, verificationStatus: 'failed', verifier: { ...unproven.verifier, clauses: [null, { verdict: 'unproven' }, { clause: 'length', verdict: 'unproven', evidence: { a: 1 } }, { clause: 9, verdict: 'unproven', evidence: 'e' }] } }
  const listed = collect(pairRun(instance(), [odd, {}], [{ status: 'not-passed', workerStatus: 'succeeded', verificationStatus: 'failed' }, { status: 'passed' }]), OPTS).batch.value.tickets[0]
  assert.deepEqual([listed.status, listed.nodes[1].unproven], ['failed', ['Clause not numbered: no evidence given', 'Clause not numbered: no evidence given', 'Clause 9: e']], 'a failed check lists its unproven clauses too, and a malformed entry prints no undefined')
  const open = collect(pairRun(instance(), [unproven, {}], [{ status: 'not-passed', workerStatus: 'succeeded', verificationStatus: 'unproven' }, { status: 'passed' }]), OPTS)
  assert.equal(open.batch.value.tickets[0].pmPending, false, 'no halt to acknowledge, no PM flag')
})

test('a check-only ticket shows its implementation as not run and its check as run', () => {
  const alone = { workerStatus: 'check_only', executionStatus: 'check_only', worker: null, workerTokens: 0 }
  const of = (result, entry) => { const snap = collect(pairRun(instance(), [result, {}], [entry, { status: 'passed' }]), OPTS); return { ticket: snap.batch.value.tickets[0], html: render(snap) } }
  const passed = of(alone, { status: 'passed' })
  assert.equal(passed.ticket.status, 'accepted'); assert.deepEqual(passed.ticket.nodes.map(n => n.state).slice(0, 2), ['notRun', 'done'])
  assert.match(JSON.stringify(passed.ticket.nodes[0].activity), /resumed work that passed its check in an earlier batch/)
  const lane = passed.html.slice(passed.html.indexOf('data-ticket="T-1"'), passed.html.indexOf('data-ticket="T-2"'))
  assert.ok(!lane.includes('Not passed') && !lane.includes('one it depends on failed'), 'neither failed nor waiting on another ticket')
  const failed = of({ ...alone, ...NOT_PASSED, workerStatus: 'check_only' }, { status: 'not-passed', workerStatus: 'check_only', verificationStatus: 'failed' }).ticket
  assert.equal(failed.status, 'failed'); assert.deepEqual(failed.nodes.map(n => n.state).slice(0, 2), ['notRun', 'failed'])
})

test('a ticket skipped for a failed dependency is shown as not run, with the ticket it depends on', () => {
  const inst = pairRun(instance(), [NOT_PASSED, SKIPPED], [
    { status: 'not-passed', workerStatus: 'succeeded', verificationStatus: 'failed' },
    { status: 'not-run', skippedBecauseOf: ['T-1'] }])
  const snap = collect(inst, OPTS), skipped = snap.batch.value.tickets[1], html = render(snap)
  assert.equal(skipped.status, 'skipped')
  assert.deepEqual(skipped.nodes.map(n => n.state), ['notRun', 'notRun', 'pending'])
  assert.match(html, /data-ticket="T-2"[^]*?data-status="skipped">Not run<[^]*?data-close-note>It depends on T-1, whose check failed\.</)
  const lane = html.slice(html.indexOf('data-ticket="T-2"'), html.indexOf('class="tail"'))
  assert.ok(!lane.includes('Implementation in progress') && !lane.includes('Not passed'), 'neither in progress nor failed')
  rmSync(join(inst, 'batches', RUN2, 'after.json'))
  assert.equal(collect(inst, OPTS).batch.value.tickets[1].status, 'skipped', 'the engine return says so before the batch is closed')
})

test('what this instance can never know is left out, not printed as unavailable (A8)', () => {
  const snap = collect(join(FIXTURES, 'rw-instance'), OPTS)
  const html = render(snap)
  assert.equal(snap.quota.state, 'unavailable')
  for (const named of [/quota-statusline\.mjs' install --instance '/, /quota-statusline\.mjs' decline --instance '/, /docs\/dashboard\.md/]) assert.match(snap.quota.reason, named, 'an undecided quota band names both answers and the doc')
  assert.match(html, /data-quota-state="unavailable"[^]*quota-statusline\.mjs&#39; install --instance /, 'the quota band says how it gets a source')
  assert.ok(!html.includes('class="micro-fill"'), 'no quota bar without quota data')
  assert.ok(!/width:\s*0%/.test(html), 'no 0% bar')
  assert.equal(snap.milestone.state, 'not-applicable')
  assert.ok(!html.includes('class="milestone"'), 'no milestone line without a declared scope')
  for (const wording of ['--quota', '--transcripts', '<session-dir>', 'Not applicable']) assert.ok(!html.includes(wording), `no "${wording}" on the page`)
  assert.equal(ticket(snap).nodes[0].elapsedMs.state, 'unavailable')
  assert.equal(ticket(snap).nodes[0].split.state, 'not-applicable')
  assert.ok((html.match(/data-state="unavailable"/g) ?? []).length >= 1)
  const quota = join(mkdtempSync(join(tmpdir(), 'dashboard-q-')), 'missing.json')
  assert.match(page(instance(), { quota }), /data-quota-state="unavailable"[^]*quota file unreadable/, 'a quota file that fails still says so')
})

test('earlier batches stay listed, a halted one included, with a ticket total across runs (A5)', () => {
  const inst = secondRun(instance())
  const snap = collect(inst, OPTS)
  assert.equal(snap.batch.value.runId, RUN2)
  assert.deepEqual(snap.history.map(h => [h.runId, h.phase, h.halt, h.commits, h.tokens.value]), [
    [RUN, 'archived', 'failure-policy halt at iter 1', 0, 148758],
    [RUN2, 'committed', null, 1, 119120],
  ])
  assert.deepEqual(ticket(snap).review.allRuns.value, { tokens: 131169 + 101531, runs: 2 })
  const html = render(snap)
  assert.match(html, new RegExp(`data-history="${RUN}" data-phase="archived">[^]*halted · failure-policy halt at iter 1`))
  assert.match(html, /data-all-runs>all 2 settled runs 232,700</)
  cpSync(join(inst, 'batches', RUN2), join(inst, 'batches', `${RUN2}-replay`), { recursive: true })
  assert.equal(collect(inst, OPTS).history.length, 2, 'a replayed folder is one batch')
  assert.deepEqual(ticket(collect(inst, OPTS)).review.allRuns.value.runs, 2)
})

const NOT_METERED = runId => ({ schemaVersion: 1, stage: 'batch-not-metered', runId, reason: 'transcripts gone', markedAt: '2026-11-24T17:45:00.000Z' })

test('an earlier batch settled as not metered is listed as not metered, never NaN', () => {
  const inst = secondRun(instance())
  writeFileSync(batchFile(inst, 'settlement.json'), JSON.stringify(NOT_METERED(RUN)))
  const snap = collect(inst, OPTS), old = snap.history.find(h => h.runId === RUN)
  assert.deepEqual([old.tokens.state, old.tokens.reason], ['unavailable', 'not metered'])
  const html = render(snap)
  assert.match(html, new RegExp(`data-history="${RUN}"[^]*?data-state="unavailable"><span class="na" title="not metered">Unavailable</span> <span class="na-reason">not metered</span>`))
  assert.ok(!html.includes('NaN'))
})

test('the batch shown settled as not metered gives no figure, and no false zero for the guardian', () => {
  const inst = secondRun(instance())
  writeFileSync(join(inst, 'batches', RUN2, 'settlement.json'), JSON.stringify(NOT_METERED(RUN2)))
  const snap = collect(inst, OPTS), batch = snap.batch.value
  assert.equal(batch.runId, RUN2)
  for (const f of [batch.tokens, batch.mainSession, batch.unattributed.guardian, batch.unattributed.reviews]) assert.deepEqual([f.state, f.reason], ['unavailable', 'not metered'])
  assert.ok(!render(snap).includes('NaN'))
})

test('the all-runs figure says it counts settled runs only, so a run in progress is not in it', () => {
  const inst = openBatch(secondRun(instance()))
  editJSON(join(inst, 'rw-batch.json'), b => ({ ...b, runId: 'rw-3c9e1a42-L110-k3j9w2qa' }))
  const snap = collect(inst, OPTS)
  assert.equal(snap.batch.value.phase, 'open')
  assert.match(render(snap), /data-all-runs>all 2 settled runs 232,700</)
})

test('the ticket shows what a reviewer checks: estimate against settled, commands and exits, reviewers, commit (A9)', () => {
  const sha = 'c'.repeat(40)
  const snap = collect(secondRun(instance(), { sha }), OPTS), t = ticket(snap), batch = snap.batch.value
  assert.deepEqual(t.review.estimate.value, { exec: 120000, check: 50000, rework: 30000 })
  assert.deepEqual(t.review.checkerCommands.value.map(c => c.exit), [0, 1, 0])
  assert.deepEqual(t.review.reviewers.value, [{ name: 'security', verdict: 'passed' }, { name: 'architect', verdict: 'awaiting verdict' }])
  assert.deepEqual(t.review.commits, [sha])
  assert.deepEqual(batch.checkRuns.value, [{ command: 'npm test', needed: 1, seen: 2 }])
  const html = render(snap), review = html.slice(html.indexOf('class="review"'))
  assert.match(review, /Implement<\/dt><dd>estimate 120,000 · settled 69,472/)
  assert.match(review, /Verification<\/dt><dd>estimate 50,000 · settled 61,697/)
  assert.match(review, /<code>npm test<\/code> <span class="bad">exit 1<\/span>/)
  assert.match(review, /npm test 2 of 1/)
  assert.match(review, /Kit run \(whole batch\); whether the committed tree was verified: Unavailable[^]*<code>npm test<\/code> <span class="ok">exit 0/)
  assert.match(review, /security: passed · architect: awaiting verdict/)
  assert.match(review, /<code>cccccccccccc<\/code>/)
  assert.match(review, /no URL pattern/)
  assert.ok(!/href="https?:/.test(html), 'no forge or tracker link is made up')
})

test('a ticket of an earlier kit shows the kit method it recorded per duty, or none, and a ticket without the record shows no method row', () => {
  const inst = instance()
  assert.doesNotMatch(page(inst), /data-methods|<dt>Method<|recorded methods/)
  editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, tickets: b.tickets.map(t => ({ ...t, methods: { check: { id: 'pstack-blast-radius', duty: 'check' } } })) }))
  assert.deepEqual(ticket(collect(inst, OPTS)).review.methods.value, [{ duty: 'check', id: 'pstack-blast-radius' }])
  assert.match(page(inst), /Method<\/dt><dd data-methods>check: <code>pstack-blast-radius<\/code><\/dd>/)
  editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, tickets: b.tickets.map(t => ({ ...t, methods: { check: 'none' } })) }))
  assert.match(page(inst), /Method<\/dt><dd data-methods>check: none<\/dd>/)
})

test('the model label is the same while open and once settled (A10)', () => {
  const settledInst = instance()
  const tx = transcripts([{ id: 'ae89b9cc56da94e64', type: EXEC, label: 'T-1 · Move shared modules · Build', tokens: 69472 }])
  const settled = ticket(collect(settledInst, { ...OPTS, transcripts: tx })).nodes[0]
  const open = ticket(collect(openBatch(instance(), { calls: [[EXEC, 0]] }), OPTS)).nodes[0]
  assert.equal(open.model.value, 'opus · high')
  assert.equal(settled.model.value, open.model.value)
  assert.match(settled.split.value.model, /claude-test/)
  assert.match(page(settledInst, { transcripts: tx }), /model claude-test/)
})

// The rate_limits block as documented (https://code.claude.com/docs/en/statusline.md): five_hour and seven_day, epoch-second resets.
const statusline = rateLimits => JSON.stringify({ session_id: 's', model: { id: 'claude-test', display_name: 'Test' }, ...(rateLimits ? { rate_limits: rateLimits } : {}) })

test('the statusline script keeps the plan limits where the dashboard reads them by default', () => {
  const inst = instance()
  const run = input => spawnSync(process.execPath, [QUOTA_SCRIPT, '--instance', inst], { input, encoding: 'utf8' })
  const first = run(statusline({ five_hour: { used_percentage: 37, resets_at: 1764010800 }, seven_day: { used_percentage: 12.5, resets_at: 1764316800 } }))
  assert.equal(first.status, 0)
  assert.equal(first.stdout, '5h 37% · 7d 13%\n')
  const written = readJSON(join(inst, '.claude/quota.json'))
  assert.deepEqual(written.windows, { five_hour: { used_percentage: 37, resets_at: 1764010800 }, seven_day: { used_percentage: 12.5, resets_at: 1764316800 } })
  assert.ok(Math.abs(Date.parse(written.sampled_at) - Date.now()) < 60000)
  assert.equal(run(statusline(null)).stdout, 'plan limits not reported yet\n')
  assert.deepEqual(readJSON(join(inst, '.claude/quota.json')).windows, written.windows, 'a sample without limits keeps the last good one')

  const now = new Date(Date.parse(written.sampled_at) + 60000)
  const snap = collect(inst, { ...OPTS, now })
  assert.equal(snap.quota.state, 'available')
  assert.deepEqual(snap.quota.value.windows.map(w => [w.key, w.usedPercentage, w.resetsAt]), [['five_hour', 37, '2025-11-24T19:00:00.000Z'], ['seven_day', 12.5, '2025-11-28T08:00:00.000Z']])
  const html = render(snap)
  assert.match(html, /data-window="five_hour"><span class="muted">5-hour limit<\/span>[^]*width:37%[^]*37%<\/strong><span class="muted reset">resets 24 Nov, 19:00</)
  assert.match(html, /Weekly · all models[^]*width:12.5%/)
  assert.match(html, /data-per-model>Weekly limit per model: not shown, Claude Code does not pass it to the status line/)
  assert.equal(collect(inst, { ...OPTS, now: new Date(now.getTime() + 5 * 60000) }).quota.state, 'stale', 'stale past five minutes')
  assert.equal(spawnSync(process.execPath, [QUOTA_SCRIPT], { input: '{}', encoding: 'utf8' }).status, 2)
  const missing = join(inst, 'no-such-instance')
  const wrong = spawnSync(process.execPath, [QUOTA_SCRIPT, '--instance', missing], { input: statusline({ five_hour: { used_percentage: 1, resets_at: 1 } }), encoding: 'utf8' })
  assert.equal(wrong.status, 2)
  assert.match(wrong.stderr, /instance root not found/)
  assert.ok(!existsSync(missing), 'a mistyped --instance creates nothing')
  assert.deepEqual(readdirSync(join(inst, '.claude')).filter(name => name.includes('quota')), ['quota.json'], 'no temporary file is left')
})

const QUOTA_JSON = '.claude/quota.json', LOCAL_SETTINGS = '.claude/settings.local.json'
const LIMITS = { five_hour: { used_percentage: 37, resets_at: 1764010800 } }

// install and decline run under a temporary HOME: the script reads the user settings there, and Git finds no global ignore file.
function userHome(settings) {
  const home = mkdtempSync(join(tmpdir(), 'dashboard-home-'))
  if (settings) {
    mkdirSync(join(home, '.claude'))
    writeFileSync(join(home, '.claude/settings.json'), JSON.stringify(settings))
  }
  return home
}
function homeEnv(home, extra = {}) {
  const { CLAUDE_CONFIG_DIR, ...env } = process.env
  return { ...env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), GIT_CONFIG_NOSYSTEM: '1', ...extra }
}
const quotaScript = (home, ...args) => spawnSync(process.execPath, [QUOTA_SCRIPT, ...args], { input: '', encoding: 'utf8', env: homeEnv(home) })
const noTrace = result => assert.ok(!/^\s+at /m.test(result.stderr), `a message, not a stack trace: ${result.stderr}`)
const asClaudeCode = (inst, home, input) => spawnSync('sh', ['-c', readJSON(join(inst, LOCAL_SETTINGS)).statusLine.command], { input, encoding: 'utf8', env: homeEnv(home) })

test('install wires the status line for the instance, keeps the other settings and converges', () => {
  const inst = instance(), home = userHome(), local = join(inst, LOCAL_SETTINGS), quota = join(inst, QUOTA_JSON)
  mkdirSync(join(inst, '.claude'), { recursive: true })
  writeFileSync(local, JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] } }))
  const first = quotaScript(home, 'install', '--instance', inst)
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(readJSON(local).permissions, { allow: ['Bash(ls:*)'] }, 'every other setting is kept')
  assert.equal(readJSON(local).statusLine.type, 'command')
  for (const step of [/new Claude Code session/, /trust/, /one message/]) assert.match(first.stdout, step, 'install says what the owner does next')
  const wired = collect(inst, OPTS)
  assert.equal(wired.quota.state, 'unavailable')
  assert.match(wired.quota.reason, /wired[^]*first reply/)
  assert.match(render(wired), /data-quota-state="unavailable"[^]*first reply/)

  const written = [local, quota].map(path => readFileSync(path, 'utf8'))
  assert.equal(quotaScript(home, 'install', '--instance', inst).status, 0)
  assert.deepEqual([local, quota].map(path => readFileSync(path, 'utf8')), written, 'a second install changes nothing')

  assert.equal(asClaudeCode(inst, home, statusline(null)).stdout, 'plan limits not reported yet\n')
  assert.equal(readFileSync(quota, 'utf8'), written[1], 'a run without limits keeps the wired marker')
  assert.equal(asClaudeCode(inst, home, statusline(LIMITS)).stdout, '5h 37%\n')
  assert.equal(collect(inst, { ...OPTS, now: new Date() }).quota.state, 'available', 'the installed command feeds the dashboard')
  assert.equal(quotaScript(home, 'install', '--instance', inst).status, 0)
  assert.equal(readJSON(quota).source, 'statusline', 'install keeps a real sample')
  assert.deepEqual(readdirSync(join(inst, '.claude')).filter(name => name.includes('tmp')), [], 'no temporary file is left')
  assert.ok(!existsSync(join(inst, '.gitignore')), 'no .gitignore outside a Git work tree')
})

test('install chains the status line of the user settings and prints nothing else from them', () => {
  const inst = join(mkdtempSync(join(tmpdir(), 'dashboard-')), "team's root")
  cpSync(join(FIXTURES, 'rw-instance'), inst, { recursive: true })
  const seen = join(mkdtempSync(join(tmpdir(), 'dashboard-seen-')), 'stdin.json')
  const home = userHome({ env: { SAMPLE_SETTING: 'never-printed' }, statusLine: { type: 'command', command: `cat > '${seen}'; echo "owner's line"` } })
  const installed = quotaScript(home, 'install', '--instance', inst)
  assert.equal(installed.status, 0, installed.stderr)
  assert.ok(!(installed.stdout + installed.stderr + readFileSync(join(inst, LOCAL_SETTINGS), 'utf8')).includes('never-printed'))
  const input = statusline(LIMITS)
  assert.equal(asClaudeCode(inst, home, input).stdout, "owner's line\n", 'the owner keeps their own line')
  assert.equal(readFileSync(seen, 'utf8'), input, 'the chained command reads the same stdin')
  assert.deepEqual(readJSON(join(inst, QUOTA_JSON)).windows, LIMITS)
})

const pause = ms => new Promise(done => setTimeout(done, ms))
// Linux: a killed process answers signal 0 until its parent collects it. It runs nothing, so it is gone; its state is the field after "(name) ".
const procState = pid => { try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(') ') + 2).split(' ').slice(0, 2).join(' of parent ') } catch { return null } }
const running = pid => { try { process.kill(pid, 0); return !procState(pid)?.startsWith('Z') } catch { return false } }
const left = pids => pids.filter(running).map(pid => `${pid}: ${procState(pid) ?? 'running'}`).join(', ')
const pidsIn = file => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(Number) : [])
async function allGone(pids) {
  for (let i = 0; i < 200 && pids.some(running); i++) await pause(10)
  return !pids.some(running)
}
function killLeft(pids) {
  for (const pid of pids.filter(running)) process.kill(pid, 'SIGKILL')
}
// A chained command that records its shell and one child, then outlives the timeout.
const HANGS = pids => `echo $$ > '${pids}'; sleep 31 & echo $! >> '${pids}'; wait; echo late`

test('--then falls back to the quota line when the chained command fails or hangs, and the sample is written either way', async () => {
  const inst = instance(), quota = join(inst, QUOTA_JSON), pids = join(mkdtempSync(join(tmpdir(), 'dashboard-pids-')), 'pids')
  const run = (...then) => spawnSync(process.execPath, [QUOTA_SCRIPT, '--instance', inst, '--then', ...then], { input: statusline(LIMITS), encoding: 'utf8' })
  assert.equal(run('echo broken; exit 3').stdout, '5h 37%\n')
  assert.deepEqual(readJSON(quota).windows, LIMITS)
  rmSync(quota)
  try {
    const started = Date.now()
    assert.equal(run(`trap "" TERM; ${HANGS(pids)}`).stdout, '5h 37%\n')
    assert.ok(Date.now() - started < 10000, 'a chained command that ignores SIGTERM is still cut off at the timeout')
    assert.equal(pidsIn(pids).length, 2)
    assert.ok(await allGone(pidsIn(pids)), `the timeout leaves neither the shell nor its child running (${left(pidsIn(pids))})`)
  } finally { killLeft(pidsIn(pids)) }
  assert.deepEqual(readJSON(quota).windows, LIMITS)
  assert.equal(run().status, 2, '--then needs a command')
  const empty = run('')
  assert.equal(empty.status, 2, '--then needs a command that is not empty')
  noTrace(empty)
})

test('a cancelled status line run takes the chained command with it', async () => {
  const inst = instance(), pids = join(mkdtempSync(join(tmpdir(), 'dashboard-pids-')), 'pids')
  const child = spawn(process.execPath, [QUOTA_SCRIPT, '--instance', inst, '--then', HANGS(pids)], { stdio: ['pipe', 'ignore', 'ignore'] })
  try {
    child.stdin.end(statusline(LIMITS))
    for (let i = 0; i < 500 && pidsIn(pids).length < 2; i++) await pause(10)
    assert.equal(pidsIn(pids).length, 2, 'the chained command started')
    const closed = new Promise(done => child.on('close', (code, signal) => done(signal)))
    child.kill('SIGTERM')
    assert.equal(await closed, 'SIGTERM', 'the script ends on the signal, not at its timeout')
    assert.ok(await allGone(pidsIn(pids)), `SIGTERM to the script leaves neither the shell nor its child running (${left(pidsIn(pids))})`)
  } finally { killLeft([child.pid, ...pidsIn(pids)]) }
})

test('--then does not wait for a job the chained command leaves in the background', () => {
  const inst = instance(), pids = join(mkdtempSync(join(tmpdir(), 'dashboard-pids-')), 'pids')
  try {
    const started = Date.now()
    const r = spawnSync(process.execPath, [QUOTA_SCRIPT, '--instance', inst, '--then', `sleep 31 & echo $! > '${pids}'; echo started`], { input: statusline(LIMITS), encoding: 'utf8' })
    assert.equal(r.stdout, 'started\n')
    assert.ok(Date.now() - started < 2500, 'the line is printed when the command exits, not at the timeout')
  } finally { killLeft(pidsIn(pids)) }
})

test('install refuses another status line in settings.local.json until --replace', () => {
  const inst = instance(), home = userHome(), local = join(inst, LOCAL_SETTINGS)
  mkdirSync(join(inst, '.claude'), { recursive: true })
  const other = JSON.stringify({ statusLine: { type: 'command', command: 'tee >(node quota-statusline.mjs --instance . >/dev/null) | sh other-line.sh --key never-printed' } })
  writeFileSync(local, other)
  const refused = quotaScript(home, 'install', '--instance', inst)
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /settings\.local\.json already sets another status line[^]*--replace/, 'a line that pipes into the script by hand is still the owner\'s')
  assert.ok(!refused.stderr.includes('never-printed'), 'the refusal prints nothing from the settings file')
  assert.equal(readFileSync(local, 'utf8'), other)
  assert.ok(!existsSync(join(inst, QUOTA_JSON)), 'a refused install writes nothing')
  assert.equal(quotaScript(home, 'install', '--instance', inst, '--replace').status, 0)
  assert.match(readJSON(local).statusLine.command, /quota-statusline\.mjs/)
  writeFileSync(local, '{ not json')
  const broken = quotaScript(home, 'install', '--instance', inst)
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /settings\.local\.json/)
  assert.equal(readFileSync(local, 'utf8'), '{ not json')
})

test('decline leaves the band out until a real sample arrives, and unwires the kit status line only', () => {
  const inst = instance(), home = userHome(), local = join(inst, LOCAL_SETTINGS), quota = join(inst, QUOTA_JSON)
  assert.equal(quotaScript(home, 'decline', '--instance', inst).status, 0)
  assert.equal(readJSON(quota).source, 'declined')
  assert.ok(Math.abs(Date.parse(readJSON(quota).decided_at) - Date.now()) < 60000)
  const snap = collect(inst, OPTS)
  assert.equal(snap.quota.state, 'not-applicable')
  assert.ok(!render(snap).includes('data-quota-state'), 'a declined band is left out')
  const declined = readFileSync(quota, 'utf8')
  assert.equal(quotaScript(home, 'decline', '--instance', inst).status, 0)
  assert.equal(readFileSync(quota, 'utf8'), declined, 'a second decline changes nothing')

  assert.equal(quotaScript(home, 'install', '--instance', inst).status, 0)
  assert.equal(readJSON(quota).source, 'wired', 'install after decline is a new decision')
  writeFileSync(local, JSON.stringify({ ...readJSON(local), env: { KEPT: '1' } }))
  assert.equal(quotaScript(home, 'decline', '--instance', inst).status, 0)
  assert.deepEqual(readJSON(local), { env: { KEPT: '1' } }, 'decline removes the status line that install wrote, and nothing else')
  writeFileSync(local, JSON.stringify({ statusLine: { type: 'command', command: 'sh other-line.sh' } }))
  assert.equal(quotaScript(home, 'decline', '--instance', inst).status, 0)
  assert.equal(readJSON(local).statusLine.command, 'sh other-line.sh', 'a status line that is not the kit\'s stays')

  spawnSync(process.execPath, [QUOTA_SCRIPT, '--instance', inst], { input: statusline(LIMITS), encoding: 'utf8' })
  assert.equal(collect(inst, { ...OPTS, now: new Date() }).quota.state, 'available', 'a later real sample overwrites the decision')
})

test('install and decline keep the machine-local files out of the instance\'s Git', () => {
  const home = userHome()
  const repo = () => {
    const inst = instance()
    execFileSync('git', ['-C', inst, 'init', '-q'], { env: homeEnv(home) })
    return inst
  }
  const offered = inst => execFileSync('git', ['-C', inst, 'status', '--porcelain', '--untracked-files=all', '--', '.claude/'], { env: homeEnv(home), encoding: 'utf8' })

  const inst = repo(), ignore = join(inst, '.gitignore')
  writeFileSync(ignore, 'node_modules/')
  const installed = quotaScript(home, 'install', '--instance', inst)
  assert.equal(installed.status, 0, installed.stderr)
  assert.equal(readFileSync(ignore, 'utf8'), 'node_modules/\n.claude/settings.local.json\n.claude/quota.json\n', 'existing lines are kept')
  assert.match(installed.stdout, /\.gitignore/)
  assert.ok(!/settings\.local\.json|quota\.json/.test(offered(inst)), 'Git no longer offers either file')
  assert.equal(quotaScript(home, 'install', '--instance', inst).status, 0)
  assert.equal(readFileSync(ignore, 'utf8'), 'node_modules/\n.claude/settings.local.json\n.claude/quota.json\n', 'a second install adds nothing')

  const declined = repo()
  assert.equal(quotaScript(home, 'decline', '--instance', declined).status, 0)
  assert.equal(readFileSync(join(declined, '.gitignore'), 'utf8'), '.claude/quota.json\n', 'decline creates the file for the one path it writes')

  const covered = repo()
  writeFileSync(join(covered, '.gitignore'), '.claude/\n')
  assert.equal(quotaScript(home, 'install', '--instance', covered).status, 0)
  assert.equal(readFileSync(join(covered, '.gitignore'), 'utf8'), '.claude/\n', 'a wider rule already covers both files')
})

test('install and decline touch only the exact status line that install writes', () => {
  const home = userHome()
  const foreign = [
    'node /opt/own/my-quota-statusline.mjs --instance prod --color',
    `node /opt/own/my-statusline.js --theme dark; node ${QUOTA_SCRIPT} --instance /srv/x >/dev/null`,
    `node '${QUOTA_SCRIPT}' --instance '/srv/x' | sh other-line.sh`,
    `node '${QUOTA_SCRIPT}' --instance '/srv/x' --then 'sh own.sh'; sh other-line.sh`,
  ]
  for (const command of foreign) {
    const inst = instance(), local = join(inst, LOCAL_SETTINGS), text = JSON.stringify({ statusLine: { type: 'command', command } })
    writeFileSync(local, text)
    assert.equal(quotaScript(home, 'install', '--instance', inst).status, 1, `install refuses: ${command}`)
    assert.equal(quotaScript(home, 'decline', '--instance', inst).status, 0)
    assert.equal(readFileSync(local, 'utf8'), text, `neither command changes: ${command}`)
  }

  const kit = join(mkdtempSync(join(tmpdir(), 'dashboard-kit-')), 'kit\nroot')
  for (const part of ['scripts/quota-statusline.mjs', 'src/dashboard']) cpSync(fileURLToPath(new URL(`../${part}`, import.meta.url)), join(kit, part), { recursive: true })
  const inst = instance(), local = join(inst, LOCAL_SETTINGS)
  const copy = verb => spawnSync(process.execPath, [join(kit, 'scripts/quota-statusline.mjs'), verb, '--instance', inst], { input: '', encoding: 'utf8', env: homeEnv(home) })
  assert.equal(copy('install').status, 0)
  const again = copy('install')
  assert.equal(again.status, 0, `a kit path with a newline is still the kit's line: ${again.stderr}`)
  assert.equal(copy('decline').status, 0)
  assert.deepEqual(readJSON(local), {}, 'and decline removes it')
})

test('the commands the undecided quota band names run as copied, from any folder', () => {
  const home = userHome(), elsewhere = mkdtempSync(join(tmpdir(), 'dashboard-cwd-'))
  for (const [index, source] of [[1, 'wired'], [2, 'declined']]) {
    const inst = join(mkdtempSync(join(tmpdir(), 'dashboard-')), "team's root")
    cpSync(join(FIXTURES, 'rw-instance'), inst, { recursive: true })
    const reason = collect(relative(process.cwd(), inst), OPTS).quota.reason
    const commands = reason.match(/(node '.*' install --instance '.*') to show the plan limits, or (node '.*' decline --instance '.*') to remove this band/)
    assert.ok(commands, `the reason holds both commands: ${reason}`)
    const ran = spawnSync('sh', ['-c', commands[index]], { cwd: elsewhere, input: '', encoding: 'utf8', env: homeEnv(home) })
    assert.equal(ran.status, 0, ran.stderr)
    assert.equal(readJSON(join(inst, QUOTA_JSON)).source, source)
  }
})

test('install keeps the mode of the settings file and never writes over a symbolic link', () => {
  const home = userHome(), inst = instance(), local = join(inst, LOCAL_SETTINGS)
  writeFileSync(local, '{}')
  chmodSync(local, 0o600)
  assert.equal(quotaScript(home, 'install', '--instance', inst).status, 0)
  assert.equal(statSync(local).mode & 0o777, 0o600, 'a private settings file stays private')

  const linked = instance(), link = join(linked, LOCAL_SETTINGS), target = join(mkdtempSync(join(tmpdir(), 'dashboard-target-')), 'settings.json')
  writeFileSync(target, '{"env":{"KEPT":"1"}}')
  symlinkSync(target, link)
  const refused = quotaScript(home, 'install', '--instance', linked)
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /settings\.local\.json is not a regular file \(a symbolic link is not followed\)/)
  assert.ok(lstatSync(link).isSymbolicLink(), 'the link stays a link')
  assert.equal(readFileSync(target, 'utf8'), '{"env":{"KEPT":"1"}}')
  assert.ok(!existsSync(join(linked, QUOTA_JSON)), 'a refused install writes nothing')

  for (const verb of ['install', 'decline']) {
    const repo = instance(), ignore = join(repo, '.gitignore'), shared = join(mkdtempSync(join(tmpdir(), 'dashboard-target-')), 'ignore')
    execFileSync('git', ['-C', repo, 'init', '-q'], { env: homeEnv(home) })
    writeFileSync(shared, 'node_modules/\n')
    symlinkSync(shared, ignore)
    const r = quotaScript(home, verb, '--instance', repo)
    assert.equal(r.status, 1, verb)
    assert.match(r.stderr, /\.gitignore is not a regular file \(a symbolic link is not followed\)/)
    assert.ok(lstatSync(ignore).isSymbolicLink())
    assert.equal(readFileSync(shared, 'utf8'), 'node_modules/\n')
    assert.ok(!existsSync(join(repo, LOCAL_SETTINGS)) && !existsSync(join(repo, QUOTA_JSON)), `a refused ${verb} writes nothing`)
  }
})

test('install says when Git already tracks a machine-local file, and that the .gitignore change needs a commit', () => {
  const home = userHome(), inst = instance()
  execFileSync('git', ['-C', inst, 'init', '-q'], { env: homeEnv(home) })
  writeFileSync(join(inst, LOCAL_SETTINGS), '{}')
  execFileSync('git', ['-C', inst, 'add', LOCAL_SETTINGS], { env: homeEnv(home) })
  const first = quotaScript(home, 'install', '--instance', inst)
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /^ignored: added [^\n]*\.gitignore[^\n]*Commit/m, 'the new ignore lines need a commit')
  assert.match(first.stdout, /^tracked: [^\n]*git -C '[^\n]*' rm --cached \.claude\/settings\.local\.json\b/m, 'an ignore line does not untrack a file')
  assert.ok(!/rm --cached[^\n]*quota\.json/.test(first.stdout), 'only the tracked file is named')
  assert.match(quotaScript(home, 'install', '--instance', inst).stdout, /^tracked: /m, 'said again until the file is untracked')
})

test('install reads the user settings from CLAUDE_CONFIG_DIR when it is set', () => {
  const inst = instance(), home = userHome({ statusLine: { type: 'command', command: 'echo "home line"' } })
  const config = mkdtempSync(join(tmpdir(), 'dashboard-config-'))
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo "config dir line"' } }))
  const installed = spawnSync(process.execPath, [QUOTA_SCRIPT, 'install', '--instance', inst], { input: '', encoding: 'utf8', env: homeEnv(home, { CLAUDE_CONFIG_DIR: config }) })
  assert.equal(installed.status, 0, installed.stderr)
  assert.match(installed.stdout, /^chained: [^\n]*user settings/m)
  assert.equal(asClaudeCode(inst, home, statusline(LIMITS)).stdout, 'config dir line\n')
})

test('install chains the shared project status line before the user one, and names the level only', () => {
  const inst = instance(), home = userHome({ statusLine: { type: 'command', command: 'echo "user line"' } })
  writeFileSync(join(inst, '.claude/settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo "shared line" # never-printed' } }))
  const installed = quotaScript(home, 'install', '--instance', inst)
  assert.equal(installed.status, 0, installed.stderr)
  assert.match(installed.stdout, /^chained: [^\n]*shared project settings/m)
  assert.ok(!installed.stdout.includes('never-printed'), 'the output never holds the command')
  assert.equal(asClaudeCode(inst, home, statusline(LIMITS)).stdout, 'shared line\n', 'the line the owner saw before install')

  const userOnly = instance()
  assert.match(quotaScript(home, 'install', '--instance', userOnly).stdout, /^chained: [^\n]*user settings/m)
  assert.equal(asClaudeCode(userOnly, home, statusline(LIMITS)).stdout, 'user line\n')
})

test('a second install keeps the other keys of its status line, and never chains the kit script to itself', () => {
  const inst = instance(), local = join(inst, LOCAL_SETTINGS)
  const home = userHome({ statusLine: { type: 'command', command: `node ${QUOTA_SCRIPT} --instance ${inst}` } })
  assert.equal(quotaScript(home, 'install', '--instance', inst).status, 0)
  assert.ok(!readJSON(local).statusLine.command.includes('--then'), 'a user status line that is this script is not chained')
  assert.equal(asClaudeCode(inst, home, statusline(LIMITS)).stdout, '5h 37%\n')
  editJSON(local, settings => ({ ...settings, statusLine: { ...settings.statusLine, padding: 0, refreshInterval: 5 } }))
  const edited = readJSON(local)
  assert.equal(quotaScript(home, 'install', '--instance', inst).status, 0)
  assert.deepEqual(readJSON(local), edited, 'padding and refreshInterval survive')
})

test('install answers a folder it cannot write with a message, not a stack trace', () => {
  const home = userHome(), bare = mkdtempSync(join(tmpdir(), 'dashboard-'))
  writeFileSync(join(bare, '.claude'), '')
  const file = quotaScript(home, 'install', '--instance', bare)
  assert.equal(file.status, 1)
  assert.match(file.stderr, /\.claude/)
  noTrace(file)

  const inst = instance()
  chmodSync(join(inst, '.claude'), 0o555)
  try {
    const readOnly = quotaScript(home, 'install', '--instance', inst)
    assert.equal(readOnly.status, 1)
    assert.match(readOnly.stderr, /\.claude/)
    noTrace(readOnly)
  } finally { chmodSync(join(inst, '.claude'), 0o755) }
})

function outRun() {
  const inst = instance(), dir = mkdtempSync(join(tmpdir(), 'dashboard-out-'))
  return { dir, run: (...args) => spawnSync(process.execPath, [SCRIPT, '--instance', inst, '--now', NOW.toISOString(), ...args], { encoding: 'utf8' }) }
}

test('--out into a missing folder exits 2 and says to create it', () => {
  const { dir, run } = outRun()
  const r = run('--out', join(dir, 'no-such-folder', 'dash.html'))
  assert.equal(r.status, 2)
  assert.match(r.stderr, /--out folder not found: .*create it first/)
})

test('an option never takes the next flag as its value', () => {
  const { dir, run } = outRun()
  const r = run('--quota', '--out', join(dir, 'dash.html'))
  assert.equal(r.status, 2)
  assert.match(r.stderr, /--quota needs a value/)
  assert.ok(!existsSync(join(dir, 'dash.html')))
})

test('a failed rename exits 2 and removes the temporary file', () => {
  const { dir, run } = outRun()
  mkdirSync(join(dir, 'taken.html'))
  writeFileSync(join(dir, 'taken.html', 'keep'), '')
  const r = run('--out', join(dir, 'taken.html'))
  assert.equal(r.status, 2)
  assert.match(r.stderr, /could not write/)
  assert.deepEqual(readdirSync(dir), ['taken.html'])
})

test('the temporary file is the process\'s own, so a leftover .tmp does not block the write', () => {
  const { dir, run } = outRun()
  mkdirSync(join(dir, 'page.html.tmp'))
  assert.equal(run('--out', join(dir, 'page.html')).status, 0)
  assert.match(readFileSync(join(dir, 'page.html'), 'utf8'), /<\/html>/)
})

const LIFECYCLE = ['# Agent Lifecycle Log', '', '## Format', '', '```md', '## [NNN] {{ROLE_DISPLAY_NAME}} ({{ROLE_ID}}) - {{UTC_TIMESTAMP}}', '```', '',
  '## [001] Backend (backend) - 2026-11-24T08:00:00Z', '- Ticket: TRK#10', '- Status: completed', '',
  // The BATCH block as the engine emits it and reconcile-run.mjs appends it: its entries are `## [NNN]` lines too.
  `### BATCH 2026-11-24 ${RUN} — run-n-rounds N=1, dispatched 1, halt: count-complete`,
  '## [002] proj-builder TRK#11 — verifier PASS, ~500 tok worker / ~200 tok verifier, done',
  '## [003] guardian (chaos) — status: ok, verdict: clean, runaway=false, missedHalt=false, budgetGate=true, droppedFixRetest=false, ~100 tok', '',
  '## [004] Security (security) - 2026-11-24T16:00:00Z', '- Ticket: TRK#12', '- Status: completed', '',
  '## [005] Architect (architect) - 2026-11-24T17:00:00Z', '- Ticket: none', '- Status: running', '', '## Counter', '', 'Next NNN to assign: **006**', '']

test('lifecycle entries the PM opened outside a BATCH block are listed as attended work, so the owner can tell it from a batch', () => {
  const inst = instance()
  mkdirSync(join(inst, 'agents'))
  writeFileSync(join(inst, 'agents/lifecycle.md'), LIFECYCLE.join('\n'))
  const snap = collect(inst, OPTS)
  assert.equal(snap.attended.state, 'derived')
  assert.deepEqual(snap.attended.value, { afterBatch: true, entries: [
    { number: '004', title: 'Security (security) - 2026-11-24T16:00:00Z', ticket: 'TRK#12', status: 'completed' },
    { number: '005', title: 'Architect (architect) - 2026-11-24T17:00:00Z', ticket: 'none', status: 'running' }] })
  const html = render(snap)
  assert.match(html, /data-attended="2"/)
  assert.match(html, /Attended work since the last batch: 2 entries/)
  assert.match(html, /\[005\] Architect \(architect\) - 2026-11-24T17:00:00Z · none · running/)

  // A team marked live in Router/Worker mode with direct dispatches and no batch yet says so, entry by entry.
  rmSync(join(inst, 'batches'), { recursive: true })
  writeFileSync(join(inst, 'agents/lifecycle.md'), LIFECYCLE.filter(line => !/^### BATCH|^## \[00[23]\]/.test(line)).join('\n'))
  const none = collect(inst, OPTS)
  assert.equal(none.batch.state, 'unavailable')
  assert.deepEqual(none.attended.value.entries.map(entry => entry.number), ['001', '004', '005'])
  assert.match(render(none), /Attended work, no batch in the lifecycle: 3 entries/)

  rmSync(join(inst, 'agents/lifecycle.md'))
  const missing = collect(inst, OPTS)
  assert.equal(missing.attended.state, 'unavailable')
  assert.ok(!render(missing).includes('data-attended'))
})

const TODO_SCRIPT = fileURLToPath(new URL('../scripts/owner-todo.mjs', import.meta.url))
const todoCLI = (inst, args, input = '') => spawnSync(process.execPath, [TODO_SCRIPT, ...args, '--instance', inst], { input, encoding: 'utf8' })
const TODO = {
  kind: 'environment', title: 'Start the test database', why: 'The tests of T-1 need it, and starting it asks for a password.',
  blocks: [{ ticket: 'T-1', step: 'exec' }, { step: 'review' }, { note: 'T-9, next batch' }],
  steps: [{ text: 'Start it.', command: 'sudo service <db> start', expect: 'started' }, { text: 'Tell nobody the password.' }],
  message: 'T-1 cannot go on.',
}
const addTodo = (inst, todo = TODO) => todoCLI(inst, ['add'], JSON.stringify(todo))
const todoButton = html => /<button class="todo-button[^>]*>(?:(?!<\/button>)[^])*<\/button>/.exec(html)[0]
const todoHead = html => html.slice(html.indexOf('class="todo-top"'), html.indexOf('class="todo-body"'))

test('the PM records an owner to-do, closes it by number, and the record never holds a half-written file', () => {
  const inst = instance()
  assert.match(addTodo(inst).stdout, /Owner to-do 1 recorded: Start the test database/)
  assert.match(addTodo(inst, { ...TODO, kind: 'password', title: 'Second' }).stdout, /Owner to-do 2 recorded/)
  const [first] = readJSON(join(inst, 'owner-todo.json')).items
  assert.deepEqual({ ...first, askedAt: null }, { id: 1, ...TODO, askedAt: null, doneAt: null })
  assert.ok(Math.abs(Date.parse(first.askedAt) - Date.now()) < 60000)
  assert.equal(todoCLI(inst, ['list']).stdout, '1  environment  Start the test database\n2  password  Second\n')
  assert.match(todoCLI(inst, ['done', '1']).stdout, /Owner to-do 1 closed/)
  assert.match(todoCLI(inst, ['done', '1']).stdout, /already closed/, 'closing twice changes nothing')
  assert.equal(todoCLI(inst, ['list']).stdout, '2  password  Second\n')
  assert.match(addTodo(inst, { ...TODO, title: 'Third' }).stdout, /Owner to-do 3 recorded/, 'a closed number is not given again')
  const missing = todoCLI(inst, ['done', '9'])
  assert.deepEqual([missing.status, /no to-do 9; open ones: 2, 3/.test(missing.stderr)], [2, true])
  assert.deepEqual(readdirSync(inst).filter(name => name.includes('.tmp') || name.includes('.lock')), [])
})

test('to-dos recorded at the same moment each get their own number and none is lost', async () => {
  const inst = instance(), count = 8
  const add = n => new Promise(done => {
    const child = spawn(process.execPath, [TODO_SCRIPT, 'add', '--instance', inst], { stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('close', done)
    child.stdin.end(JSON.stringify({ ...TODO, title: `To-do ${n}` }))
  })
  assert.deepEqual(await Promise.all(Array.from({ length: count }, (_, n) => add(n))), Array(count).fill(0))
  const items = readJSON(join(inst, 'owner-todo.json')).items
  assert.deepEqual(items.map(item => item.id), Array.from({ length: count }, (_, n) => n + 1))
  assert.equal(new Set(items.map(item => item.title)).size, count)
  assert.ok(!existsSync(join(inst, 'owner-todo.json.lock')))
})

test('a to-do the dashboard could not show is refused with the field that is wrong, and nothing is written', () => {
  const inst = instance()
  const refused = [
    [{ ...TODO, kind: 'chore' }, /kind must be one of environment, security, password, other/],
    [{ ...TODO, title: ' ' }, /title must be text/],
    [{ ...TODO, blocks: [] }, /blocks must be a list with at least one entry/],
    [{ ...TODO, blocks: [{ ticket: 'T-1', step: 'review' }] }, /blocks\[0\] must be one of/],
    [{ ...TODO, steps: [{ text: 'x', expect: 'y' }] }, /steps\[0\]\.expect needs a command/],
    [{ ...TODO, steps: [{ text: 'x', cmd: 'y' }] }, /steps\[0\] has an unknown key: cmd/],
    [{ ...TODO, password: 'x' }, /the to-do has an unknown key: password/],
  ]
  for (const [todo, message] of refused) {
    const r = addTodo(inst, todo)
    assert.equal(r.status, 2)
    assert.match(r.stderr, message)
  }
  assert.equal(todoCLI(inst, ['add'], 'not json').status, 2)
  assert.ok(!existsSync(join(inst, 'owner-todo.json')))
  assert.equal(spawnSync(process.execPath, [TODO_SCRIPT, 'list'], { encoding: 'utf8' }).status, 2, '--instance is required')
})

test('the snapshot holds the open to-dos only, and says so when the record cannot be read', () => {
  const inst = instance()
  assert.deepEqual([collect(inst, OPTS).todos.state, collect(inst, OPTS).todos.value], ['derived', []])
  assert.match(page(inst), /data-todo-empty>Nothing waits for the owner\./)
  assert.doesNotMatch(page(inst), /class="count"/, 'no count without a to-do')
  addTodo(inst)
  addTodo(inst, { ...TODO, title: 'Second' })
  todoCLI(inst, ['done', '1'])
  const snap = collect(inst, OPTS)
  assert.deepEqual([snap.todos.state, snap.todos.value.map(todo => todo.title)], ['available', ['Second']])
  assert.ok(snap.sources.find(source => source.name === 'owner to-do').found)
  for (const [bytes, wrong] of [['{', /not readable/], [JSON.stringify({ schemaVersion: 1 }), /no items list/]]) {
    writeFileSync(join(inst, 'owner-todo.json'), bytes)
    const broken = collect(inst, OPTS)
    assert.deepEqual([broken.todos.state, broken.todos.value], ['unavailable', null])
    assert.match(broken.todos.reason, wrong)
    assert.match(render(broken), /data-todo-state="unavailable"[^]*owner-todo\.json is not readable/)
    assert.equal(todoCLI(inst, ['done', '1']).status, 2, 'the script does not write over a record it cannot read')
  }
})

test('an item the page cannot read is named with its reason and the others stay; the script still refuses the whole record', () => {
  const inst = instance(), path = join(inst, 'owner-todo.json')
  const entry = (id, more) => ({ id, ...TODO, title: `To-do ${id}`, askedAt: NOW.toISOString(), doneAt: null, ...more })
  const write = items => writeFileSync(path, JSON.stringify({ schemaVersion: 1, items }))
  const leftOut = html => /<div data-todo-left-out>[^]*?<\/div>/.exec(html)?.[0] ?? ''
  write([entry(1), entry(2, { '<b>origin': 'x' }), entry(3), entry(4, { askedAt: '1', doneAt: NOW.toISOString() }), null])
  const html = page(inst), before = readFileSync(path, 'utf8')
  assert.deepEqual([...html.matchAll(/data-todo-item="(\d+)"/g)].map(found => found[1]), ['1', '3'])
  assert.match(leftOut(html), /3 items of the owner to-do record could not be read/)
  assert.match(leftOut(html), /owner-todo\.json items\[1\]: the to-do has an unknown key: &lt;b&gt;origin \(allowed: /)
  assert.match(leftOut(html), /owner-todo\.json items\[3\]: askedAt and doneAt must be ISO times/)
  assert.match(leftOut(html), /owner-todo\.json items\[4\]: id must be a whole number/)
  for (const part of [todoButton(html), todoHead(html)]) assert.match(part, /<span class="count" title="3 items of the owner to-do record could not be read[^"]*">2\+<\/span>/)
  for (const r of [addTodo(inst), todoCLI(inst, ['done', '1']), todoCLI(inst, ['list'])]) {
    assert.equal(r.status, 2)
    assert.match(r.stderr, /items\[1\]: the to-do has an unknown key/)
  }
  assert.equal(readFileSync(path, 'utf8'), before)

  write([entry(1, { steps: [] })])
  const alone = page(inst)
  assert.match(leftOut(alone), /1 item of the owner to-do record could not be read[^]*items\[0\]: steps must be a list/)
  assert.match(todoButton(alone), /<span class="count"[^>]*>\?<\/span>/)
  assert.doesNotMatch(alone, /data-todo-empty/, 'the panel does not say that nothing waits')

  write([entry(1)])
  assert.equal(leftOut(page(inst)), '')
  assert.match(todoButton(page(inst)), /<span class="count">1<\/span>/)
})

// Each record has one defect only, so that it alone makes the script refuse.
test('the script refuses the whole record for one item without steps, one bad time, or one number given twice', () => {
  const inst = instance(), path = join(inst, 'owner-todo.json')
  const entry = { id: 1, ...TODO, askedAt: NOW.toISOString(), doneAt: null }, { steps: _none, ...noSteps } = entry
  const refused = [
    [[noSteps], /items\[0\]: steps must be a list with at least one entry/],
    [[{ ...entry, askedAt: '1' }], /items\[0\]: askedAt and doneAt must be ISO times/],
    [[entry, { ...entry, id: 2, doneAt: '1' }], /items\[1\]: askedAt and doneAt must be ISO times/],
    [[entry, entry], /two to-dos have the number 1/],
    [[{ ...entry, id: null }, { ...entry, id: null }], /two to-dos have the number null/],
  ]
  for (const [items, message] of refused) {
    const bytes = JSON.stringify({ schemaVersion: 1, items })
    writeFileSync(path, bytes)
    for (const r of [todoCLI(inst, ['done', '1']), todoCLI(inst, ['list']), addTodo(inst)]) {
      assert.equal(r.status, 2)
      assert.match(r.stderr, message)
    }
    assert.equal(readFileSync(path, 'utf8'), bytes)
  }
})

test('the page leaves out an item whose number an earlier one has, and items without a number hide nothing else', () => {
  const inst = instance(), entry = (id, title) => ({ id, ...TODO, title, askedAt: NOW.toISOString(), doneAt: null })
  const read = items => {
    writeFileSync(join(inst, 'owner-todo.json'), JSON.stringify({ schemaVersion: 1, items }))
    const { value, leftOut } = collect(inst, OPTS).todos
    return { shown: value?.map(todo => todo.title), leftOut }
  }
  const noNumber = i => `owner-todo.json items[${i}]: id must be a whole number, 1 or more`
  assert.deepEqual(read([entry(undefined, 'a'), entry(undefined, 'b'), entry(2, 'c'), entry(3, 'd'), entry(2, 'e')]),
    { shown: ['c', 'd'], leftOut: [noNumber(0), noNumber(1), 'owner-todo.json items[4]: the number 2 is already that of items[2]'] })
  assert.deepEqual(read([entry(null, 'a'), entry(null, 'b'), entry(1, 'c')]), { shown: ['c'], leftOut: [noNumber(0), noNumber(1)] })
  assert.deepEqual(read([entry('1', 'a'), entry('1', 'b'), entry(1, 'c')]), { shown: ['c'], leftOut: [noNumber(0), noNumber(1)] })
})

test('the reason of an item left out is one short line, and only the first reasons are listed', () => {
  const inst = instance(), entry = (id, more) => ({ id, ...TODO, askedAt: NOW.toISOString(), doneAt: null, ...more })
  const write = value => writeFileSync(join(inst, 'owner-todo.json'), typeof value === 'string' ? value : JSON.stringify({ schemaVersion: 1, items: value }))
  const reasons = () => [.../<div data-todo-left-out>([^]*?)<\/div>/.exec(page(inst))[1].matchAll(/<p>([^]*?)<\/p>/g)].slice(1).map(found => found[1])
  write([entry(1, { [`one\r\ntwo\u001b\u2028three${'x'.repeat(50000)}`]: 1 })])
  const [long] = reasons()
  assert.match(long, /^owner-todo\.json items\[0\]: the to-do has an unknown key: one two threex+…$/)
  assert.equal(long.length, 200)
  write(Array.from({ length: 8 }, (_, i) => entry(i + 1, { origin: 'x' })))
  const listed = reasons()
  assert.equal(listed.length, 6)
  assert.match(listed[4], /items\[4\]/)
  assert.equal(listed[5], 'and 3 more')
  assert.match(page(inst), /8 items of the owner to-do record could not be read/)
  for (const whole of [`{"a":\n${'x'.repeat(50000)}`, JSON.stringify({ schemaVersion: `1\n${'x'.repeat(50000)}` })]) {
    write(whole)
    const { reason } = collect(inst, OPTS).todos
    assert.match(reason, /^owner-todo\.json is not readable: /)
    assert.ok(reason.length <= 200 && !/[\r\n]/.test(reason))
  }
})

test('a record of another version is shown as unavailable, and the script does not rewrite it as version 1', () => {
  const inst = instance(), path = join(inst, 'owner-todo.json')
  const entry = { id: 1, ...TODO, askedAt: NOW.toISOString(), doneAt: null }
  const bytes = JSON.stringify({ schemaVersion: 2, items: [entry], otherOwnerState: ['keep'] })
  writeFileSync(path, bytes)
  const todos = collect(inst, OPTS).todos
  assert.deepEqual([todos.state, /schemaVersion/.test(todos.reason)], ['unavailable', true])
  for (const r of [addTodo(inst), todoCLI(inst, ['done', '1'])]) {
    assert.equal(r.status, 2)
    assert.match(r.stderr, /schemaVersion/)
  }
  assert.equal(readFileSync(path, 'utf8'), bytes, 'the record is left byte for byte')
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, items: [entry] }))
  assert.equal(collect(inst, OPTS).todos.state, 'available')
  assert.match(addTodo(inst).stdout, /Owner to-do 2 recorded/)
})

test('a to-do whose source an open to-do has is not recorded again; once that one is closed it is', () => {
  const inst = instance(), kitMade = { ...TODO, source: { kind: 'limits-proposed', id: 'a1' } }, count = () => readJSON(join(inst, 'owner-todo.json')).items.length
  assert.match(addTodo(inst, kitMade).stdout, /Owner to-do 1 recorded/)
  const again = addTodo(inst, { ...kitMade, title: 'Said another way' })
  assert.equal(again.status, 0); assert.match(again.stdout, /Owner to-do 1 is open for the same source: nothing was recorded/); assert.equal(count(), 1)
  assert.match(addTodo(inst, { ...kitMade, source: { kind: 'limits-proposed', id: 'b2' } }).stdout, /Owner to-do 2 recorded/)
  addTodo(inst); assert.match(addTodo(inst).stdout, /Owner to-do 4 recorded/, 'a to-do without a source is always recorded')
  todoCLI(inst, ['done', '1']); assert.match(addTodo(inst, kitMade).stdout, /Owner to-do 5 recorded/)
  assert.equal(collect(inst, OPTS).todos.state, 'available')
  for (const [source, wrong] of [['a1', /source must be an object/], [{ kind: 'x' }, /source\.id must be text/], [{ kind: 'x', id: 'y', run: 'z' }, /source has an unknown key: run/]]) {
    const refused = addTodo(inst, { ...TODO, source }); assert.equal(refused.status, 2); assert.match(refused.stderr, wrong)
  }
  const decision = { ...DECISION, source: { kind: 'limits-proposed', id: 'c3' } }; addTodo(inst, decision)
  todoCLI(inst, ['done', '6', '--quote', 'wait with the first', '--accept', '--answer', '1=wait'])
  assert.match(addTodo(inst, decision).stdout, /Owner to-do 7 is open for the same source/, 'an item that waits keeps its source')
})

test('the page lists each to-do with its commands in order, and marks the step that waits for the owner', () => {
  const inst = instance(), evil = '<img src=x onerror=alert(1)>'
  addTodo(inst, { ...TODO, title: evil, steps: [{ text: 'Run it.', command: `echo "${evil}" && true` }] })
  addTodo(inst, { ...TODO, title: 'Registry login', blocks: [{ step: 'delivery' }] })
  addTodo(inst, { ...TODO, title: 'Later', blocks: [{ note: 'T-9, next batch' }, { ticket: 'T-1', step: 'check' }] })
  const html = page(inst), card = id => html.slice(html.lastIndexOf('<button', html.indexOf(`data-select-node="${id}"`)), html.indexOf('</button>', html.indexOf(`data-select-node="${id}"`)))
  assert.match(todoButton(html), /<span class="count">3<\/span>/)
  assert.match(todoHead(html), /<span class="count">3<\/span>/)
  assert.match(card('0.exec'), /class="node amber selected"[^>]*data-open-todo="1"[^]*Awaiting owner[^]*To do 1/)
  assert.match(card('delivery'), /class="node amber"[^>]*data-open-todo="2"/)
  assert.doesNotMatch(card('0.check'), /data-open-todo/, 'only the first thing a to-do blocks waits now')
  const item = html.slice(html.indexOf('data-todo-item="1"'), html.indexOf('data-todo-item="2"'))
  assert.match(item, /class="pill">Environment<[^]*Blocks T-1 · Implement/)
  assert.match(item, /<span class="chip now">T-1 · Implement<\/span><span class="chip">Review<\/span><span class="chip">T-9, next batch<\/span>/)
  assert.match(item, /<code>echo &quot;&lt;img src=x onerror=alert\(1\)&gt;&quot; &amp;&amp; true<\/code><button class="copy" data-copy/)
  assert.match(item, /2\.<\/strong> Tell the PM\. Send this in the PM session as a message of its own\.<\/span><span class="cmd"><code>todo 1: done<\/code>/, 'the last step is how the to-do gets closed')
  assert.match(item, /Show the PM&#39;s message|Show the PM's message/)
  assert.ok(!html.includes('<img src=x'))
  assert.match(html, /class="todo-item" data-todo-item="3"/, 'a to-do that blocks nothing of this batch is not marked as waiting now')
  assert.match(html, /class="todo-item now" data-todo-item="2"/)

  // A step that is done no longer waits, whatever the record says: neither its card nor the to-do is marked.
  const done = secondRun(instance())
  addTodo(done)
  assert.doesNotMatch(page(done), /data-open-todo/)
  assert.match(page(done), /class="todo-item" data-todo-item="1"/)

  // Two to-dos on one step: the card names the oldest, both are marked.
  const two = instance()
  addTodo(two)
  addTodo(two, { ...TODO, title: 'Also needed' })
  assert.match(page(two), /data-select-node="0\.exec"[^>]*data-open-todo="1"/)
  assert.equal((page(two).match(/class="todo-item now"/g) ?? []).length, 2)
})

const DECISION = {
  kind: 'decision', title: 'Decide three rule changes', why: 'The coach review proposes them; each changes how the team works.',
  blocks: [{ note: 'next batch' }],
  decisions: [
    { title: 'Raise the ticket cap', now: 'The cap is 60k tokens, set after a runaway ticket.', change: 'The cap becomes 80k; touches the roster.', recommend: 'yes', reason: 'Three tickets stopped just under the cap.', source: 'Coach review [3]', ifRejected: 'Large tickets keep being split.', files: ['agents/roster.md'] },
    { title: 'Which writes need a lock', now: 'Every write takes the lock.', change: 'Only some writes take it.', recommend: 'change', reason: 'Single writes never collided.', options: ['all writes', 'bulk writes only'] },
    { title: 'Drop the weekly summary', now: 'The PM writes it every Friday.', change: 'No summary.', recommend: 'wait', reason: 'Too early to judge.' },
  ],
}

test('a decision to-do is refused with the path of the field that is wrong, and no other kind holds decisions', () => {
  const inst = instance()
  const item = (at, edit) => ({ ...DECISION, decisions: DECISION.decisions.map((d, i) => (i === at ? edit(d) : d)) })
  const without = key => d => Object.fromEntries(Object.entries(d).filter(([k]) => k !== key))
  const refused = [
    ...['title', 'now', 'change', 'reason'].map(key => [item(2, without(key)), new RegExp(`decisions\\[2\\]\\.${key} must be text`)]),
    [item(1, d => ({ ...d, reason: ' ' })), /decisions\[1\]\.reason must be text/],
    [item(0, without('recommend')), /decisions\[0\]\.recommend must be one of yes, no, wait, change/],
    [item(0, d => ({ ...d, recommend: 'maybe' })), /decisions\[0\]\.recommend must be one of yes, no, wait, change/],
    [item(0, d => ({ ...d, files: [] })), /decisions\[0\]\.files must be a list of paths, at least one/],
    [item(1, d => ({ ...d, options: ['all writes'] })), /decisions\[1\]\.options must be a list of at least two choices/],
    [item(0, d => ({ ...d, source: '' })), /decisions\[0\]\.source must be text when given/],
    [item(0, d => ({ ...d, vote: 'yes' })), /decisions\[0\] has an unknown key: vote/],
    [{ ...DECISION, decisions: [] }, /decisions must be a list with at least one item/],
    [without('decisions')(DECISION), /decisions must be a list with at least one item/],
    [{ ...TODO, decisions: DECISION.decisions }, /only a decision to-do has decisions/],
  ]
  for (const [todo, message] of refused) {
    const r = addTodo(inst, todo)
    assert.equal(r.status, 2, String(message))
    assert.match(r.stderr, message)
  }
  assert.ok(!existsSync(join(inst, 'owner-todo.json')))
  assert.match(addTodo(inst, DECISION).stdout, /Owner to-do 1 recorded: Decide three rule changes/, 'a decision needs no steps')
  assert.deepEqual(readJSON(join(inst, 'owner-todo.json')).items[0].decisions, DECISION.decisions)
})

test('a decision to-do shows each decision as a numbered block with its recommendation, and how to answer', () => {
  const inst = instance(), evil = '<img src=x onerror=alert(1)>'
  addTodo(inst, { ...DECISION, decisions: [{ ...DECISION.decisions[0], reason: evil }, ...DECISION.decisions.slice(1)] })
  addTodo(inst, { ...DECISION, title: 'One decision', decisions: [DECISION.decisions[2]] })
  const html = page(inst), item = html.slice(html.indexOf('data-todo-item="1"'), html.indexOf('data-todo-item="2"'))
  const blocks = item.slice(item.indexOf('class="decisions"')).split('class="decision"').slice(1)
  assert.equal(blocks.length, 3)
  assert.match(item, /class="pill">Decision</)
  assert.match(blocks[0], /<strong class="num">1\.<\/strong>[^]*Raise the ticket cap/)
  assert.match(blocks[0], /Today<\/dt><dd>The cap is 60k tokens, set after a runaway ticket\.<\/dd>/)
  assert.match(blocks[0], /Change<\/dt><dd>The cap becomes 80k; touches the roster\.<\/dd>/)
  assert.match(blocks[0], /Recommendation<\/dt><dd><span class="verdict yes">Yes<\/span> &lt;img src=x onerror=alert\(1\)&gt;<\/dd>/)
  assert.match(blocks[0], /Source<\/dt><dd>Coach review \[3\]<\/dd>/)
  assert.match(blocks[0], /If rejected<\/dt><dd>Large tickets keep being split\.<\/dd>/)
  assert.match(blocks[0], /Files<\/dt><dd><code>agents\/roster\.md<\/code><\/dd>/)
  assert.match(blocks[1], /<strong class="num">2\.<\/strong>[^]*<span class="verdict change">Change<\/span> Single writes never collided\./)
  assert.match(blocks[1], /Options<\/dt><dd><span class="chips"><span class="chip">all writes<\/span><span class="chip">bulk writes only<\/span><\/span><\/dd>/)
  assert.match(blocks[2], /<span class="verdict wait">Wait<\/span>/)
  assert.doesNotMatch(blocks[2], /Source|If rejected|Files|Options/, 'an optional field not given is not shown')
  // The owner types either line in the PM session; the owner-todo hook closes the to-do from it.
  assert.match(item, /1\.<\/strong> Accept the recommendations\. Send this in the PM session as a message of its own\.<\/span><span class="cmd"><code>todo 1: accept<\/code><button class="copy" data-copy/)
  assert.match(item, /2\.<\/strong> Or answer each number with yes, no, wait or change: edit this line, then send it as a message of its own\.<\/span><span class="cmd"><code>todo 1: 1=yes 2=change 3=wait<\/code><button class="copy" data-copy/)
  assert.ok(!html.includes('<img src=x'))
  const single = html.slice(html.indexOf('data-todo-item="2"'))
  assert.equal(single.slice(single.indexOf('class="decisions"')).split('class="decision"').length - 1, 1)
})

test('closing a decision to-do needs the owner\'s words and an outcome for every item', () => {
  const inst = instance()
  addTodo(inst, DECISION)
  addTodo(inst)
  const refused = [
    [['done', '1', '--accept'], /a decision is closed with --quote "<the owner's words>"/],
    [['done', '1', '--quote', 'ok'], /no outcome for items 1, 2, 3: give --accept or --answer <number>=<answer>/],
    [['done', '1', '--quote', 'ok', '--answer', '1=yes'], /no outcome for items 2, 3/],
    [['done', '1', '--quote', 'ok', '--answer', '4=yes', '--accept'], /there is no item 4; this decision has 3/],
    [['done', '1', '--quote', 'ok', '--answer', '1=maybe', '--accept'], /item 1 takes yes, no, wait or change/],
    [['done', '1', '--quote', 'ok', '--answer', '1=yes', '--answer', '1=no'], /item 1 is answered twice/],
    [['done', '1', '--quote', 'ok', '--answer', 'yes', '--accept'], /--answer takes <number>=<answer>/],
    [['done', '2', '--quote', 'ok'], /only a decision to-do takes --quote, --accept or --answer/],
  ]
  for (const [args, message] of refused) {
    const r = todoCLI(inst, args)
    assert.equal(r.status, 2, args.join(' '))
    assert.match(r.stderr, message)
  }
  assert.equal(readJSON(join(inst, 'owner-todo.json')).items[0].doneAt, null, 'a refused close writes nothing')
  const r = todoCLI(inst, ['done', '1', '--quote', 'Take your advice on all three.', '--accept'])
  assert.equal(r.status, 0, r.stderr)
  const [closed, , again] = readJSON(join(inst, 'owner-todo.json')).items
  assert.equal(closed.quote, 'Take your advice on all three.')
  assert.deepEqual(closed.outcomes, [
    { number: 1, answer: 'yes', from: 'recommendation' }, { number: 2, answer: 'change', from: 'recommendation' }, { number: 3, answer: 'wait', from: 'recommendation' },
  ])
  assert.ok(closed.doneAt)
  assert.match(r.stdout, /Owner to-do 1 closed[^]*item 3 waits: recorded again as owner to-do 3/)
  assert.deepEqual({ ...again, askedAt: null }, { id: 3, kind: 'decision', title: DECISION.title, why: DECISION.why, blocks: DECISION.blocks, decisions: [DECISION.decisions[2]], askedAt: null, doneAt: null })
  assert.deepEqual(collect(inst, OPTS).todos.value.map(todo => todo.id), [2, 3], 'the record with outcomes still reads')
  assert.match(todoCLI(inst, ['done', '2']).stdout, /Owner to-do 2 closed/, 'other kinds close as before')
})

test('--answer overrides a recommendation and takes free text, commas included, for an item with options', () => {
  const inst = instance()
  addTodo(inst, DECISION)
  const r = todoCLI(inst, ['done', '1', '--quote', 'Yes to 1, lock bulk writes, and no summary.', '--answer', '1=yes,2=bulk writes, then audit', '--answer', '3=no'])
  assert.equal(r.status, 0, r.stderr)
  const [closed] = readJSON(join(inst, 'owner-todo.json')).items
  assert.deepEqual(closed.outcomes, [
    { number: 1, answer: 'yes', from: 'owner' }, { number: 2, answer: 'bulk writes, then audit', from: 'owner' }, { number: 3, answer: 'no', from: 'owner' },
  ])
  assert.doesNotMatch(r.stdout, /waits/, 'no item waits, no to-do is added')
  assert.equal(readJSON(join(inst, 'owner-todo.json')).items.length, 1)
  addTodo(inst, DECISION)
  todoCLI(inst, ['done', '2', '--quote', 'Wait on the first two.', '--accept', '--answer', '1=wait', '--answer', '2=wait'])
  assert.deepEqual(readJSON(join(inst, 'owner-todo.json')).items[2].decisions, DECISION.decisions, 'every waiting item comes back, in order')
  addTodo(inst, DECISION)
  const capital = todoCLI(inst, ['done', '4', '--quote', 'Yes, wait, no.', '--answer', '1=Yes,2=Wait,3=No'])
  assert.equal(capital.status, 0, capital.stderr)
  assert.deepEqual(readJSON(join(inst, 'owner-todo.json')).items.find(item => item.id === 4).outcomes.map(outcome => outcome.answer), ['yes', 'wait', 'no'], 'an answer is read as the page spells it, Yes or yes')
  assert.match(capital.stdout, /item 2 waits/, 'Wait on an item with options is a wait, not free text')
})

test('stored outcomes are checked when the record is read, and old records without them still read', () => {
  const inst = instance(), path = join(inst, 'owner-todo.json')
  const old = { id: 1, ...TODO, askedAt: NOW.toISOString(), doneAt: null }
  const done = { id: 2, ...DECISION, askedAt: NOW.toISOString(), doneAt: NOW.toISOString(), quote: 'ok', outcomes: DECISION.decisions.map((d, i) => ({ number: i + 1, answer: d.recommend, from: 'recommendation' })) }
  const write = items => writeFileSync(path, JSON.stringify({ schemaVersion: 1, items }))
  write([old, done])
  assert.deepEqual(collect(inst, OPTS).todos.value.map(todo => todo.id), [1])
  const wrong = [
    [{ ...done, quote: undefined }, /items\[1\]: a closed decision needs quote and outcomes/],
    [{ ...done, outcomes: done.outcomes.slice(1) }, /items\[1\]: outcomes must give items 1 to 3 in order/],
    [{ ...done, outcomes: [{ ...done.outcomes[0], number: '1' }, ...done.outcomes.slice(1)] }, /items\[1\]: outcomes must give items 1 to 3 in order/],
    [{ ...done, outcomes: [{ ...done.outcomes[0], answer: 'maybe' }, ...done.outcomes.slice(1)] }, /items\[1\]: outcomes\[0\]\.answer must be yes, no, wait or change/],
    [{ ...done, outcomes: [{ ...done.outcomes[0], from: 'pm' }, ...done.outcomes.slice(1)] }, /items\[1\]: outcomes\[0\]\.from must be recommendation or owner/],
    [{ ...done, doneAt: null }, /items\[1\]: only a closed decision has quote and outcomes/],
    [{ ...old, quote: 'ok', doneAt: NOW.toISOString() }, /items\[0\]: only a closed decision has quote and outcomes/],
  ]
  for (const [entry, message] of wrong) {
    write(entry.id === 1 ? [entry, done] : [old, entry])
    assert.match(collect(inst, OPTS).todos.leftOut.join(), message)
    assert.match(todoCLI(inst, ['list']).stderr, message)
  }
  write([old, { ...done, outcomes: [done.outcomes[0], { ...done.outcomes[1], answer: 'bulk writes only', from: 'owner' }, done.outcomes[2]] }])
  assert.equal(collect(inst, OPTS).todos.state, 'available', 'free text is kept for an item with options')
})

test('review, closing commit and delivery are steps of the batch, each with its own state', () => {
  const steps = html => Object.fromEntries(['review', 'commit', 'delivery'].map(key => [key, /data-node-state="([a-z]+)"/.exec(html.slice(html.indexOf(`data-select-node="${key}"`)))[1]]))
  assert.deepEqual(steps(page(instance())), { review: 'skipped', commit: 'archived', delivery: 'pending' }, 'a batch archived without commit, no reviewer required')
  assert.deepEqual(steps(page(openBatch(instance()))), { review: 'pending', commit: 'pending', delivery: 'pending' })
  const inst = secondRun(instance()), html = page(inst)
  assert.deepEqual(steps(html), { review: 'waiting', commit: 'done', delivery: 'pending' }, 'one verdict is still awaited')
  assert.match(stepPanel(html, 'review'), /T-1: security: passed · architect: awaiting verdict/)
  assert.match(stepPanel(html, 'commit'), /T-1: <span class="field" data-state="available">Committed bbbbbbbb<[^]*<dt>Commits<\/dt><dd>1 of 1 tickets<\/dd>/)
  assert.match(stepPanel(html, 'delivery'), /no delivery recorded yet: rw-batch\.mjs deliver/)
  const verdict = (reviewer, value) => ({ reviewer, attempt: 3, outcome: 'accepted', tickets: [{ id: 'T-1', verdict: value }] })
  editJSON(join(inst, 'batches', RUN2, 'reviews.json'), r => ({ ...r, entries: [...r.entries, verdict('architect', 'passed')] }))
  writeFileSync(join(inst, 'batches', RUN2, 'delivery.jsonl'), deliveryLine(RUN2, 'pushed', 'origin/work'))
  assert.deepEqual(steps(page(inst)), { review: 'done', commit: 'done', delivery: 'running' })
  assert.match(page(inst), /data-select-node="delivery"[^]*?<span class="node-state">pushed<\/span>/, 'the node says the state deliver recorded')
  editJSON(join(inst, 'batches', RUN2, 'reviews.json'), r => ({ ...r, entries: [...r.entries, { reviewer: 'architect', attempt: 4, outcome: 'refused', tickets: [] }] }))
  assert.equal(steps(page(inst)).review, 'waiting', 'a refused attempt can be retried: the verdict is still awaited')
  for (const final of ['rejected', 'not-obtained']) {
    editJSON(join(inst, 'batches', RUN2, 'reviews.json'), r => ({ ...r, entries: [...r.entries, verdict('architect', final)] }))
    assert.equal(steps(page(inst)).review, 'failed', final)
  }
  writeFileSync(join(inst, 'batches', RUN2, 'delivery.jsonl'), deliveryLine(RUN2, 'merged', '!7'))
  assert.equal(steps(page(inst)).delivery, 'done')
})

test('the page keeps one script, in the head, and two panes that scroll on their own', () => {
  const html = page(instance())
  assert.ok(html.indexOf('<script>') < html.indexOf('</head>'), 'the theme is set before the body is drawn')
  assert.match(html, new RegExp(`class="dash" data-run="${RUN}"`), 'a selected step is kept for its own batch only')
  assert.deepEqual([...html.matchAll(/data-scroll="(\w+)"/g)].map(m => m[1]), ['y', 'ty'])
  for (const control of ['data-theme-switch', 'data-todo-toggle', 'data-todo-mode="full"', 'data-todo-mode="panel"', 'data-todo-mode="hidden"']) assert.ok(html.includes(control), control)
  const sections = [...html.matchAll(/data-more="(\w+)" aria-expanded="false"/g)].map(m => m[1])
  assert.deepEqual(sections, ['review', 'batch', 'quota'], 'closed until asked for; no history with one batch, no attended work without a lifecycle')
  for (const key of sections) assert.match(html, new RegExp(`data-more-panel="${key}" hidden`))
})


test('an open escalation is an owner to-do the kit raises itself, until the owner lifts it', () => {
  const inst = instance(), evil = '<img src=x onerror=alert(1)>'
  assert.deepEqual([collect(inst, OPTS).escalations.state, collect(inst, OPTS).escalations.value], ['derived', []])
  const rejected = { id: 'ESC-T-7-rw-b', kind: 'second-rejection', ticket: 'T-7', reviewer: 'security', runIds: ['rw-a', 'rw-b'], paths: ['src/a.mjs'], at: '2026-11-24T17:00:00.000Z',
    findings: [{ ticket: 'T-7', runId: 'rw-a', reviewer: 'security', outcome: 'rejected', finding: evil }, { ticket: 'T-7', runId: 'rw-b', reviewer: 'security', outcome: 'rejected', finding: 'The token is still logged.' }] }
  const spent = { id: 'ESC-T-8-exhausted-rw-c', kind: 'attempts-exhausted', ticket: 'T-8', tickets: ['T-8'], runIds: ['rw-a', 'rw-b', 'rw-c'], paths: [], at: 'yesterday' }
  mkdirSync(join(inst, 'reviews'))
  writeFileSync(join(inst, 'reviews/escalations.jsonl'), [JSON.stringify(rejected), 'not json', JSON.stringify({ kind: 'no id' }), JSON.stringify(spent)].join('\n') + '\n')
  addTodo(inst)

  const snap = collect(inst, OPTS)
  assert.deepEqual([snap.escalations.state, snap.escalations.value.map(todo => [todo.id, todo.kind, todo.askedAt])], ['available', [['E1', 'escalation', rejected.at], ['E3', 'escalation', null]]])
  const html = render(snap), item = id => html.slice(html.indexOf(`data-todo-item="${id}"`), html.indexOf('data-todo-item="', html.indexOf(`data-todo-item="${id}"`) + 1))
  assert.match(todoButton(html), /<span class="count">3<\/span>/)
  assert.match(todoHead(html), /<span class="count">3<\/span>/)
  assert.deepEqual([...html.matchAll(/data-todo-item="(\w+)"/g)].map(found => found[1]), ['1', 'E1', 'E3'], 'the to-do that holds a step now comes first')
  assert.match(item('E1'), /class="pill">Escalation<[^]*asked 24 Nov, 17:00[^]*Review rejected T-7 again[^]*Blocks T-7 in later batches/)
  assert.match(item('E1'), /T-7 was rejected in batches rw-a and rw-b\./)
  assert.match(item('E1'), /<code>node kit\/scripts\/team-mode\.mjs acknowledge ESC-T-7-rw-b --instance \.<\/code><button class="copy" data-copy/)
  assert.match(item('E1'), /rw-a · T-7 · security · rejected: &lt;img src=x onerror=alert\(1\)&gt;\nrw-b · T-7 · security · rejected: The token is still logged\./)
  assert.doesNotMatch(item('E1'), /todo E1|Tell the PM\. Send this/, 'the owner lifts an escalation; no PM command closes it')
  assert.match(item('E3'), /T-8 ran 3 times without a commit/)
  assert.doesNotMatch(item('E3'), /asked /, 'a time that is not a time is left out')
  assert.match(item('1'), /<code>todo 1: done<\/code>/)
  assert.ok(!html.includes('<img src=x'))

  // Only a line written at a terminal for the escalation as it stands lifts it; it then leaves the list, and the other keeps its number.
  const ack = line => appendFileSync(join(inst, 'reviews/acknowledged.jsonl'), JSON.stringify({ id: rejected.id, escalationDigest: digest(rejected), atTerminal: true, ...line }) + '\n')
  ack({ atTerminal: false })
  ack({ escalationDigest: digest({ ...rejected, ticket: 'T-9' }) })
  assert.deepEqual(collect(inst, OPTS).escalations.value.map(todo => todo.id), ['E1', 'E3'])
  ack({})
  assert.deepEqual(collect(inst, OPTS).escalations.value.map(todo => todo.id), ['E3'])

  // The PM's record cannot be read: the page says so and still lists what the kit raised.
  writeFileSync(join(inst, 'owner-todo.json'), '{')
  const broken = page(inst)
  assert.match(broken, /owner-todo\.json is not readable/)
  assert.match(broken, /data-todo-item="E3"/)
  assert.match(todoButton(broken), /<span class="count">1\+<\/span>/, 'at least one: the PM\'s to-dos are not counted')

  // An id is put in a command the owner copies: one that is not a plain word is quoted.
  writeFileSync(join(inst, 'reviews/escalations.jsonl'), JSON.stringify({ ...spent, id: "ESC-x; rm -rf ~ 'y'" }) + '\n')
  assert.match(page(inst), /acknowledge &#39;ESC-x; rm -rf ~ &#39;\\&#39;&#39;y&#39;\\&#39;&#39;&#39; --instance \./)
})

test('an escalation says what happened to its ticket, whatever its kind, and no line of the file stops the page', () => {
  const inst = instance(), entry = (n, more) => ({ id: `ESC-${n}`, ticket: `T-${n}`, runIds: ['rw-a', 'rw-b'], paths: [], at: '2026-11-24T17:00:00.000Z', ...more })
  const write = rows => { mkdirSync(join(inst, 'reviews'), { recursive: true }); writeFileSync(join(inst, 'reviews/escalations.jsonl'), rows.map(row => JSON.stringify(row) + '\n').join('')) }
  const todos = () => collect(inst, OPTS).escalations.value
  write([
    entry(1, { kind: 'review-not-obtained-again' }),
    entry(2, { kind: 'repeated-adverse' }),
    entry(3, { kind: 'second-rejection', runIds: ['rw-a', 'rw-b', 'rw-c'] }),
    entry(4, { kind: 'second-rejection', findings: [{ ticket: 'T-0', runId: 'rw-a', reviewer: 'security', outcome: 'rejected', finding: 'First.' }, { ticket: 'T-4', runId: 'rw-b', reviewer: 'security', outcome: 'rejected', finding: 'Second.' }] }),
    entry(5, { kind: 'constructor' }),
    entry(6, { kind: 'attempts-exhausted', ticket: 6, runIds: ['rw-a', 'rw-b', 'rw-c'] }),
    5, [], { id: 'ESC-7' }, { ticket: 'T-8' }, { id: true, ticket: {} },
    entry(12, { id: 12, kind: 'second-rejection', runIds: ['rw-a', { toString: 1 }, 'rw-b'], findings: [{ ticket: 'T-0', runId: 'rw-a', reviewer: 'security', outcome: 'rejected', finding: null }, { ticket: { toString: 1 }, runId: 'rw-b', reviewer: null, outcome: 'rejected', finding: 'Second.' }] }),
    entry(13, { kind: 'third-rejection', runIds: ['rw-a', 'rw-b', 'rw-c'] }),
    entry(14, { kind: 'tokens-exhausted', spentTokens: 210000, boundTokens: 200000 }),
    entry(15, { kind: 'tokens-exhausted' }),
  ])
  assert.deepEqual(todos().map(todo => [todo.id, todo.title]), [
    ['E1', 'T-1 could not be reviewed again'], ['E2', 'T-2 was rejected or could not be reviewed again'], ['E3', 'Review rejected T-3 again'],
    ['E4', 'Review rejected T-4 again'], ['E5', 'T-5 was escalated'], ['E6', '6 ran 3 times without a commit'], ['E12', 'Review rejected T-12 again'],
    ['E13', 'Review rejected T-13 in 3 batches'], ['E14', 'T-14 spent 210000 tokens without a commit'], ['E15', 'T-15 spent ? tokens without a commit'],
  ])
  assert.match(todos()[7].why, /^T-13 was rejected in batches rw-a, rw-b and rw-c\. /)
  assert.match(todos()[8].why, /^T-14 spent 210000 tokens without a commit in batches rw-a and rw-b\. /)
  assert.equal(todos()[8].blocks[1].note, 'Tickets that continue its work or depend on it')
  // A line written by hand is shown as far as it can be read: what is not a word or a number is a question mark.
  assert.match(todos()[6].why, /^T-12 \(resuming the work of T-0\) was rejected in batches rw-a and rw-b\. /, 'the resumed ticket is named even when its finding has no text')
  assert.equal(todos()[6].message, 'rw-b · ? · ? · rejected: Second.')
  assert.match(todos()[6].steps[1].command, /acknowledge 12 --instance \.$/)
  assert.match(todos()[0].why, /^T-1 could not be reviewed in batches rw-a and rw-b\. /)
  assert.match(todos()[2].why, /^T-3 was rejected in batches rw-a, rw-b and rw-c\. /)
  assert.match(todos()[3].why, /^T-4 \(resuming the work of T-0\) was rejected in batches rw-a and rw-b\. /)
  assert.equal(todos()[3].message, 'rw-a · T-0 · security · rejected: First.\nrw-b · T-4 · security · rejected: Second.')
  assert.match(todos()[4].why, /^T-5 was escalated in batches rw-a and rw-b\. /)
  assert.match(todos()[4].steps[0].text, /Read the line of ESC-5 in pm-decisions\.md\./)
  assert.doesNotThrow(() => page(inst))

  // A line the kit cannot compare with its acknowledgement: the page says the escalations are not readable and keeps the PM's to-dos.
  addTodo(inst)
  writeFileSync(join(inst, 'reviews/escalations.jsonl'), '{"id":"ESC-1","ticket":"T-1","x":1e400}\n')
  writeFileSync(join(inst, 'reviews/acknowledged.jsonl'), '{"id":"ESC-1","atTerminal":true,"escalationDigest":"x"}\n')
  const snap = collect(inst, OPTS)
  assert.equal(snap.escalations.state, 'unavailable')
  assert.match(snap.escalations.reason, /^reviews\/escalations\.jsonl is not readable: /)
  assert.match(render(snap), /reviews\/escalations\.jsonl is not readable[^]*data-todo-item="1"/)
  // The button never says "nothing" or a full count while a source cannot be read.
  assert.match(todoButton(render(snap)), /^<button class="todo-button" data-todo-unread[^]*<span class="count">1\+<\/span>/)
  assert.match(todoHead(render(snap)), /<span class="count">1\+<\/span>/)
  assert.match(render(snap), /data-todo-state="unavailable"/)
  writeFileSync(join(inst, 'owner-todo.json'), '{')
  const neither = page(inst)
  assert.match(todoButton(neither), /^<button class="todo-button" data-todo-unread[^]*<span class="count">\?<\/span>/)
  assert.match(todoHead(neither), /<span class="count">\?<\/span>/)
  assert.match(neither, /reviews\/escalations\.jsonl is not readable[^]*owner-todo\.json is not readable/)
  assert.doesNotMatch(neither, /data-todo-empty/)
})

test('add keeps the record out of Git: its commands are those of one machine', () => {
  // Neither the machine's Git settings nor a Git hook running the suite decides what is ignored here.
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = homeEnv(userHome())
  const git = (dir, ...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env })
  const addTodo = (inst, todo = TODO) => spawnSync(process.execPath, [TODO_SCRIPT, 'add', '--instance', inst], { input: JSON.stringify(todo), encoding: 'utf8', env })
  const repo = () => { const dir = instance(); git(dir, 'init', '-q'); return dir }
  assert.match(readFileSync(new URL('../.gitignore', import.meta.url), 'utf8'), /^\/owner-todo\.json$/m, 'a single-root deployment ignores it from the kit\'s own .gitignore')

  const outside = instance()
  assert.doesNotMatch(addTodo(outside).stdout, /gitignore/)
  assert.ok(!existsSync(join(outside, '.gitignore')), 'no .gitignore outside a Git work tree')

  const inst = repo(), ignore = join(inst, '.gitignore')
  writeFileSync(ignore, 'node_modules/')
  const first = addTodo(inst)
  assert.match(first.stdout, /Owner to-do 1 recorded[^]*ignored: added \/owner-todo\.json to .*\.gitignore.*Commit that change/)
  assert.equal(readFileSync(ignore, 'utf8'), 'node_modules/\n/owner-todo.json\n')
  assert.equal(git(inst, 'status', '--porcelain', '--', 'owner-todo.json').stdout, '')
  assert.doesNotMatch(addTodo(inst).stdout, /gitignore/, 'the rule is added once')
  assert.equal(readFileSync(ignore, 'utf8'), 'node_modules/\n/owner-todo.json\n')

  const covered = repo()
  writeFileSync(join(covered, '.gitignore'), '*.json\n')
  addTodo(covered)
  assert.equal(readFileSync(join(covered, '.gitignore'), 'utf8'), '*.json\n', 'a wider rule already covers it')

  // An ignore line does not apply to a file Git already tracks: the script names the command that stops tracking it.
  const tracked = repo()
  addTodo(tracked)
  git(tracked, 'add', '-f', 'owner-todo.json')
  assert.match(addTodo(tracked).stdout, /tracked: Git already tracks owner-todo\.json[^]*rm --cached owner-todo\.json/)

  // The to-do matters more than the rule: a .gitignore the script will not write is named, and the to-do is recorded.
  if (process.platform !== 'win32') {
    const linked = repo(), target = join(mkdtempSync(join(tmpdir(), 'dashboard-target-')), 'ignore')
    writeFileSync(target, '')
    symlinkSync(target, join(linked, '.gitignore'))
    const r = addTodo(linked)
    assert.equal(r.status, 0)
    assert.match(r.stdout, /Owner to-do 1 recorded/)
    assert.match(r.stdout, /not ignored: .*\.gitignore is a symbolic link, which is not followed; add the line \/owner-todo\.json/)
    assert.equal(readFileSync(target, 'utf8'), '')
  }
  const folder = repo()
  mkdirSync(join(folder, '.gitignore'))
  assert.match(addTodo(folder).stdout, /Owner to-do 1 recorded[^]*not ignored: .*\.gitignore is not a regular file; add the line/)
})

test('the PM cannot record an escalation: the kit raises those', () => {
  const inst = instance()
  const refused = todoCLI(inst, ['add'], JSON.stringify({ ...TODO, kind: 'escalation' }))
  assert.equal(refused.status, 2)
  assert.match(refused.stderr, /kind must be one of environment, security, password, other/)
})

// client.js runs in a page; a stand-in for the few DOM calls the copy button makes is enough to drive it.
async function pressCopy({ writeText, execCommand }) {
  const handlers = {}, inPage = new Set()
  const button = { dataset: {}, previousElementSibling: { textContent: 'sudo service <db> start' }, closest: selector => (selector === '[data-copy]' ? button : null) }
  const document = {
    documentElement: { dataset: {} }, addEventListener: (name, fn) => { handlers[name] = fn },
    querySelectorAll: () => [], querySelector: () => ({ dataset: {} }),
    body: { append: node => inPage.add(node) },
    createElement: () => { const area = { select() {}, remove: () => inPage.delete(area) }; return area },
    execCommand,
  }
  runInNewContext(readFileSync(CLIENT, 'utf8'), {
    document, URLSearchParams, location: { hash: '' }, history: { replaceState() {} }, matchMedia: () => ({ matches: false }), setTimeout() {},
    navigator: { clipboard: { writeText } }, ResizeObserver: class { observe() {} },
  })
  handlers.DOMContentLoaded()
  await handlers.click({ target: button })
  return { copied: 'copied' in button.dataset, failed: 'copyFailed' in button.dataset, leftInPage: inPage.size }
}

// The wires from each ticket to the batch tail sit at --wire; a title on more lines moves them down with the steps.
function wiresFor(headHeights) {
  const props = el => ({ style: { props: {}, setProperty(name, value) { this.props[name] = value } }, ...el })
  const graph = props({})
  const lanes = headHeights.map(() => props({ closest: () => graph }))
  lanes.forEach((lane, i) => { lane.previousElementSibling = lanes[i - 1] ?? null })
  const heads = headHeights.map((offsetHeight, i) => ({ offsetHeight, parentElement: lanes[i] }))
  let report
  const handlers = {}
  runInNewContext(readFileSync(CLIENT, 'utf8'), {
    document: {
      documentElement: { dataset: {} }, addEventListener: (name, fn) => { handlers[name] = fn },
      querySelectorAll: selector => (selector === '.lane-head' ? heads : []), querySelector: () => ({ dataset: {} }),
    },
    URLSearchParams, location: { hash: '' }, history: { replaceState() {} }, matchMedia: () => ({ matches: false }), setTimeout() {},
    ResizeObserver: class { constructor(fn) { report = fn } observe() {} },
  })
  handlers.DOMContentLoaded()
  report(heads.map(target => ({ target })))
  return { lanes: lanes.map(lane => lane.style.props['--wire']), graph: graph.style.props['--wire'] }
}

test('a ticket title on two lines moves its wires down a line, and the tail follows the first ticket', () => {
  assert.deepEqual(wiresFor([44, 22, 66]), { lanes: ['126px', '104px', '148px'], graph: '126px' })
  assert.deepEqual(wiresFor([0]), { lanes: [undefined], graph: undefined })
})

test('the copy button says Copied only when the command reached the clipboard, and Copy failed otherwise', async () => {
  const denied = async () => { throw new Error('denied') }
  const cases = [
    ['clipboard API', { writeText: async () => {}, execCommand: () => assert.fail('no fallback needed') }, { copied: true, failed: false, leftInPage: 0 }],
    ['fallback copies', { writeText: denied, execCommand: () => true }, { copied: true, failed: false, leftInPage: 0 }],
    ['fallback refused', { writeText: denied, execCommand: () => false }, { copied: false, failed: true, leftInPage: 0 }],
    ['fallback throws', { writeText: denied, execCommand: () => { throw new Error('blocked') } }, { copied: false, failed: true, leftInPage: 0 }],
  ]
  for (const [name, clipboard, shown] of cases) assert.deepEqual(await pressCopy(clipboard), shown, name)
  const inst = instance()
  addTodo(inst)
  assert.match(page(inst), /<button class="copy" data-copy[^>]*>(?:(?!<\/button>)[^])*Copy failed/)
})

// Seven synthetic business runs: two baseline runs at 150 tokens per ticket, then five at 75.
const businessRuns = () => Array.from({ length: 7 }, (_, i) => archivedRun({ runId: `rw-fs-${i}`, openedAt: `2026-10-0${i + 1}T09:00:00.000Z`, tickets: [`T-${i}`],
  calls: i < 2 ? archiveCalls(`T-${i}`, 100, 50) : archiveCalls(`T-${i}`, 50, 25) }))
const firstScreenOf = html => /<section class="first-screen"[^]*?<\/section>/.exec(html)?.[0] ?? ''
const tileOf = (html, id) => new RegExp(`<div class="figure" data-figure="${id}">[^]*?(?=<div class="figure"|</section>)`).exec(firstScreenOf(html))?.[0] ?? ''

test('the first screen shows the five figures with their baseline, current value and trend, before the batch', () => {
  const inst = instance()
  writeArchive(inst, businessRuns())
  const html = page(inst)
  const section = firstScreenOf(html)
  assert.ok(section, 'the section is drawn')
  assert.ok(html.includes('<main class="main"><section class="first-screen"'), 'it is the first thing of the page body, before the batch')
  assert.deepEqual([...section.matchAll(/data-figure="([a-zA-Z]+)"/g)].map(match => match[1]), ['tokens', 'firstPass', 'systemShare', 'exceptions', 'todos'])
  assert.match(section, /Last 5 business runs/)
  const tokens = tileOf(html, 'tokens')
  assert.match(tokens, /<strong class="figure-value num">75<\/strong>/)
  assert.match(tokens, /was 150/)
  assert.match(tokens, /data-trend="better">better</)
  assert.match(tileOf(html, 'systemShare'), /Unknown/, 'no finding recorded: unknown, never 0%')
  assert.doesNotMatch(tileOf(html, 'systemShare'), /0%/)
})

test('a broken findings.json makes only the system share unknown, with its reason, and the page still draws', () => {
  const inst = instance()
  writeArchive(inst, businessRuns())
  writeFileSync(join(inst, 'findings.json'), '{ not json')
  const html = page(inst)
  assert.match(tileOf(html, 'systemShare'), /Unknown[^]*findings\.json is not readable/)
  assert.match(tileOf(html, 'tokens'), />75</)
})

test('an archive the measures cannot read makes the first screen say so, and the page still draws', () => {
  const inst = instance()
  writeArchive(inst, businessRuns())
  const damaged = join(inst, 'batches', 'rw-fs-3', 'batch.json')
  writeFileSync(damaged, readFileSync(damaged, 'utf8').replace(/\}$/, ',"n":1e400}'))
  const html = page(inst)
  assert.match(firstScreenOf(html), /could not be computed: batches\/rw-fs-3 cannot be shown: /)
  assert.doesNotMatch(firstScreenOf(html), /data-figure=/)
  assert.match(html, /class="more"/, 'the rest of the page is drawn')
  assert.match(/data-history="rw-fs-3"[^]*?<\/li>/.exec(html)[0], /Batch records: unknown \([^<]*batches\/rw-fs-3 cannot be shown: /)
})

test('an unknown exception count still shows what it was, and an unknown baseline carries its reason', () => {
  const inst = instance()
  writeArchive(inst, businessRuns().map((run, i) => (i >= 2 ? { ...run, records: { ...run.records, settlement: { state: 'missing' } } } : run)))
  const exceptions = tileOf(page(inst), 'exceptions')
  assert.match(exceptions, /Unknown[^]*no business run of the period has a settlement[^]*runs not metered[^]*was 0/)
  const flipped = instance()
  writeArchive(flipped, businessRuns().map((run, i) => (i < 2 ? { ...run, records: { ...run.records, settlement: { state: 'missing' } } } : run)))
  const html = page(flipped)
  assert.match(tileOf(html, 'tokens'), /title="[^"]+">was unknown/)
  assert.match(tileOf(html, 'exceptions'), /runs not metered[^]*title="no business run of the period has a settlement">was unknown/)
  const partial = instance()
  writeArchive(partial, businessRuns().map((run, i) => (i === 0 ? { ...run, records: { ...run.records, settlement: { state: 'missing' } } } : run)))
  assert.match(tileOf(page(partial), 'exceptions'), /runs not metered[^]*was 0[^<]*of 1 known, 2 in the period/, 'a baseline count over fewer runs says so')
})

test('an instance with no archived business run shows the first screen with one plain line', () => {
  const section = firstScreenOf(page(instance()))
  assert.match(section, /No business run archived yet\./)
  assert.doesNotMatch(section, /data-figure/)
})

// The page of a batch with no externalReviewer record and no external file. Record it again for another change of the page only when a diff of the two pages shows nothing of the external reviewer.
const NO_EXTERNAL_PAGE = 'sha256:9273b4cf80cba463699d46cfeb41a541489dcfb3b7fe2dd35690dc8bebef5153'
const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const cliPage = inst => [[inst, '<instance>'], [realpathSync(inst), '<instance>'], [KIT, '<kit>'], [realpathSync(KIT), '<kit>']].reduce((html, [dir, mark]) => html.split(dir).join(mark),
  execFileSync(process.execPath, [SCRIPT, '--instance', inst, '--now', NOW.toISOString()], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }))
const pageDigest = html => `sha256:${createHash('sha256').update(html).digest('hex')}`

test('The page for a batch with no externalReviewer record and no external file is byte for byte the page before the change', () => {
  assert.equal(pageDigest(cliPage(secondRun(instance()))), NO_EXTERNAL_PAGE)
})

// A synthetic batch routed to the external reviewer: security answered by codex, provisional; architect fell back on a timeout and is final.
const SETTING = (enabled, released) => {
  const setting = { schemaVersion: 1, enabled, roles: ['security', 'architect'], timeoutSeconds: 900, maxPromptBytes: 400000, released, profiled: true }
  return { setting, digest: digest(setting) }
}
const usage = (input, output) => ({ unit: 'codex-tokens', input, cachedInput: 'unavailable', cacheWriteInput: 'unavailable', output, reasoningOutput: 'unavailable' })
const TIMEOUT = { failure: 'timeout', reviewer: 'architect', attempt: 1 }
const firstAnswer = (reviewer, verdict, extra = {}) => ({ reviewer, attempt: 1, briefAttempt: 1, outcome: 'accepted', provisional: true, ...extra, tickets: [{ id: 'T-1', verdict }] })
const finalization = (reviewer, verdict) => ({ reviewer, attempt: 1, briefAttempt: 1, outcome: 'accepted', finalizes: 'resolve', tickets: [{ id: 'T-1', verdict }] })
function externalRun(inst) {
  const dir = join(secondRun(inst), 'batches', RUN2)
  editJSON(join(dir, 'batch.json'), b => ({ ...b, externalReviewer: SETTING(true, true) }))
  writeFileSync(join(dir, 'reviews.json'), JSON.stringify({ schemaVersion: 1, runId: RUN2, entries: [
    firstAnswer('security', 'rejected', { provider: 'codex' }), firstAnswer('architect', 'passed'), finalization('architect', 'passed'),
  ] }))
  writeFileSync(join(dir, 'external.json'), JSON.stringify({ schemaVersion: 1, runId: RUN2, failure: TIMEOUT,
    calls: { 'security-1-first': { result: { outcome: 'answered', usage: usage(1200, 'unavailable') } }, 'architect-1-first': { result: { outcome: 'internal', usage: usage(800, 40) } } },
    claims: { 'security-1': [{ seq: 1, route: 'external', provider: 'codex' }],
      'architect-1': [{ seq: 1, route: 'external', provider: 'codex' }, { seq: 2, route: 'internal', provider: 'internal', supersedes: 1, reason: { row: 'Timeout reached or process stalls', code: 'timeout', detail: 'no answer in 900 s' } }] } }))
  editJSON(join(dir, 'settlement.json'), s => ({ ...s, reviewCost: 5000, external: { failure: TIMEOUT, calls: [
    { reviewer: 'security', attempt: 1, call: 'first', outcome: 'answered', usage: usage(1200, 'unavailable') },
    { reviewer: 'architect', attempt: 1, call: 'first', outcome: 'internal', usage: usage(800, 40) },
  ] } }))
  return inst
}
const batchFact = (html, label) => new RegExp(`<dt>${label}</dt><dd>(.*?)</dd>`).exec(html)?.[1].replace(/<[^>]+>/g, '') ?? null

test('A provisional verdict shows as provisional and keeps the review step waiting until it is final', () => {
  const inst = externalRun(instance()), reviews = join(inst, 'batches', RUN2, 'reviews.json')
  const reviewState = html => /data-node-state="([a-z]+)"/.exec(html.slice(html.indexOf('data-select-node="review"')))[1]
  let html = page(inst)
  assert.deepEqual(ticket(collect(inst, OPTS)).review.reviewers.value.map(v => [v.name, v.verdict, v.provisional ?? false]), [['security', 'rejected', true], ['architect', 'passed', false]])
  assert.match(stepPanel(html, 'review'), /security \(codex\): rejected \(provisional\)/)
  assert.equal(reviewState(html), 'waiting', 'a provisional rejected is no failure while the objection window is open')
  rmSync(join(inst, 'batches', RUN2, 'external.json'))
  writeFileSync(reviews, JSON.stringify({ schemaVersion: 1, runId: RUN2, entries: [firstAnswer('security', 'passed'), firstAnswer('architect', 'passed')] }))
  html = page(inst)
  assert.match(stepPanel(html, 'review'), /security: passed \(provisional\) · architect: passed \(provisional\)/, 'an internal first answer is provisional too')
  assert.equal(reviewState(html), 'waiting')
  editJSON(reviews, r => ({ ...r, entries: [...r.entries, finalization('security', 'rejected'), finalization('architect', 'passed')] }))
  html = page(inst)
  assert.match(stepPanel(html, 'review'), /security: rejected · architect: passed/)
  assert.doesNotMatch(stepPanel(html, 'review'), /provisional/)
  assert.equal(reviewState(html), 'failed')
})

test('A review answered externally names codex, and a fallback names its reason', () => {
  const inst = externalRun(instance())
  editJSON(join(inst, 'batches', RUN2, 'reviews.json'), r => ({ ...r, entries: [...r.entries, finalization('security', 'passed')] }))
  const snap = collect(inst, OPTS)
  assert.deepEqual(ticket(snap).review.reviewers.value, [
    { name: 'security', verdict: 'passed', provider: 'codex' },
    { name: 'architect', verdict: 'passed', fallback: { code: 'timeout', row: 'Timeout reached or process stalls' } },
  ])
  const html = render(snap), panel = stepPanel(html, 'review'), evidence = html.slice(html.indexOf('class="review"'))
  for (const part of [panel, evidence]) {
    assert.match(part, /security \(codex\): passed · <span title="Timeout reached or process stalls">architect \(internal after fallback: timeout\): passed<\/span>/)
  }
})

test('External usage shows in its own unit, unavailable where the stream gave none, and is not added to Reviews tokens', () => {
  const html = page(externalRun(instance()))
  assert.equal(batchFact(html, 'External reviewer usage · codex-tokens'), 'in 2,000 · out unavailable')
  assert.equal(batchFact(html, 'Reviews tokens'), '5,000')
  assert.match(stepPanel(html, 'review'), /Reviews tokens · input \+ cache write<\/dt><dd><span class="field" data-state="available">5,000</)
  for (const summed of ['7,000', '6,200', '5,800', '5,040']) assert.ok(!html.includes(summed), `no figure ${summed} mixes the two units`)
  assert.doesNotMatch(firstScreenOf(html), /codex/, 'nothing new on the first screen')
})

test('an external file that cannot be read says so in the usage row', () => {
  const inst = openBatch(instance()), root = join(inst, 'rw-batch-external.json'), runId = readJSON(join(inst, 'rw-batch.json')).runId
  for (const file of [batchFile(inst, 'batch.json'), join(inst, 'rw-batch.json')]) editJSON(file, b => ({ ...b, externalReviewer: SETTING(true, true) }))
  assert.equal(batchFact(page(inst), 'External reviewer usage · codex-tokens'), null, 'no row without an external call')
  writeFileSync(root, 'not json')
  const row = batchFact(page(inst), 'External reviewer usage · codex-tokens')
  assert.match(row, /external reviewer records not read: rw-batch-external\.json is not JSON/)
  assert.doesNotMatch(row, /\b0\b/)
  writeFileSync(root, JSON.stringify({ schemaVersion: 1, runId, failure: null, calls: { 'security-1-first': { result: { outcome: 'answered', usage: usage(900, 'unavailable') } } } }))
  assert.equal(batchFact(page(inst), 'External reviewer usage · codex-tokens'), 'in 900 · out unavailable', 'an open batch reads the root file')
})

test('An open batch frozen without routing shows nothing from a root external file, which is not its own', () => {
  const inst = openBatch(instance()), runId = readJSON(join(inst, 'rw-batch.json')).runId
  const stray = { schemaVersion: 1, runId, failure: TIMEOUT, calls: { 'security-1-first': { result: { outcome: 'answered', usage: usage(900, 40) } } },
    claims: { 'security-1': [{ seq: 1, route: 'external', provider: 'codex' }, { seq: 2, route: 'internal', provider: 'internal', supersedes: 1, reason: { row: 'Timeout reached or process stalls', code: 'timeout', detail: 'no answer in 900 s' } }] } }
  for (const frozen of [undefined, SETTING(false, false), SETTING(true, false)]) {
    for (const file of [batchFile(inst, 'batch.json'), join(inst, 'rw-batch.json')]) editJSON(file, ({ externalReviewer, ...b }) => (frozen ? { ...b, externalReviewer: frozen } : b))
    for (const bytes of [JSON.stringify(stray), 'not json']) {
      writeFileSync(join(inst, 'rw-batch-external.json'), bytes)
      const html = page(inst)
      assert.equal(batchFact(html, 'External reviewer usage · codex-tokens'), null, `no usage row from the root file (${frozen ? JSON.stringify(frozen.setting.enabled) : 'no record'})`)
      assert.doesNotMatch(html, /rw-batch-external\.json|fallback: timeout|codex-tokens/)
    }
  }
})

test('A settlement whose codex verdict has no answered first call shows that problem in the usage row', () => {
  const inst = externalRun(instance()), problem = 'external.json holds no answered first call of security brief attempt 1, whose verdict the external reviewer gave'
  editJSON(join(inst, 'batches', RUN2, 'settlement.json'), s => ({ ...s, external: { problem } }))
  const row = batchFact(page(inst), 'External reviewer usage · codex-tokens')
  assert.ok(row.endsWith(`external reviewer records not read: ${problem}`), row)
})

test('A call settled with no result is listed as stopped and the usage row shows every count unavailable', () => {
  const inst = externalRun(instance()), none = usage('unavailable', 'unavailable')
  editJSON(join(inst, 'batches', RUN2, 'settlement.json'), s => ({ ...s, external: { failure: null, calls: [{ reviewer: 'architect', attempt: 1, call: 'first', outcome: 'stopped', usage: none }] } }))
  assert.equal(batchFact(page(inst), 'External reviewer usage · codex-tokens'), 'in unavailable · out unavailable')
  editJSON(join(inst, 'batches', RUN2, 'settlement.json'), s => ({ ...s, external: { failure: null, calls: [...s.external.calls, { reviewer: 'security', attempt: 1, call: 'first', outcome: 'answered', usage: usage(700, 30) }] } }))
  assert.equal(batchFact(page(inst), 'External reviewer usage · codex-tokens'), 'in unavailable · out unavailable', 'a stopped call makes the sum unavailable, never a partial figure')
})

test("A batch frozen with the reviewer on but not released shows 'external reviewer on, not released in this kit: all reviews internal'", () => {
  const inst = secondRun(instance())
  assert.equal(batchFact(page(inst), 'External reviewer'), null, 'no row without the record')
  editJSON(join(inst, 'batches', RUN2, 'batch.json'), b => ({ ...b, externalReviewer: SETTING(true, false) }))
  assert.equal(batchFact(page(inst), 'External reviewer'), 'external reviewer on, not released in this kit: all reviews internal')
  assert.match(batchFact(page(externalRun(instance())), 'External reviewer'), /^external reviewer on: the product snapshot may go to the external reviewer&#39;s service for the security and architect reviews of a batch/)
})

test('For a batch frozen off, the page differs from that one only by the External reviewer row', () => {
  const inst = secondRun(instance())
  editJSON(join(inst, 'batches', RUN2, 'batch.json'), b => ({ ...b, externalReviewer: SETTING(false, false) }))
  const html = cliPage(inst), row = '<div><dt>External reviewer</dt><dd><span class="field" data-state="available">external reviewer off (enabled is false in profiles/external-reviewer.json): all reviews internal</span></dd></div>'
  assert.equal(html.split(row).length, 2, 'the row is there once')
  assert.equal(pageDigest(html.replace(row, '')), NO_EXTERNAL_PAGE)
})

test('A fallback claim whose reason has no string code shows no fallback, and nothing reads undefined', () => {
  const inst = externalRun(instance()), file = join(inst, 'batches', RUN2, 'external.json')
  editJSON(join(inst, 'batches', RUN2, 'reviews.json'), r => ({ ...r, entries: [...r.entries, finalization('security', 'passed')] }))
  for (const reason of ['timeout', { code: 7 }, { row: 'Timeout reached or process stalls' }]) {
    editJSON(file, s => ({ ...s, claims: { ...s.claims, 'architect-1': [s.claims['architect-1'][0], { ...s.claims['architect-1'][1], reason }] } }))
    const snap = collect(inst, OPTS)
    assert.deepEqual(ticket(snap).review.reviewers.value.find(v => v.name === 'architect'), { name: 'architect', verdict: 'passed' }, JSON.stringify(reason))
    assert.doesNotMatch(render(snap), /undefined/, JSON.stringify(reason))
  }
})

test('A frozen setting whose digest does not match, or that holds no roles list, shows the External reviewer row as unavailable and the page still builds', () => {
  const inst = externalRun(instance()), batch = join(inst, 'batches', RUN2, 'batch.json')
  const noRoles = (({ roles, ...setting }) => setting)(SETTING(true, true).setting)
  for (const frozen of [{ ...SETTING(true, true), digest: digest({ other: true }) }, { setting: noRoles, digest: digest(noRoles) }]) {
    editJSON(batch, b => ({ ...b, externalReviewer: frozen }))
    const html = page(inst)
    assert.equal(batchFact(html, 'External reviewer'), 'Unavailable', JSON.stringify(frozen))
    assert.doesNotMatch(html, /external reviewer on: the product snapshot may go/)
  }
})

test('A malformed settlement external record shows the usage row as unavailable with a reason, and the page still builds', () => {
  const inst = externalRun(instance()), settlement = join(inst, 'batches', RUN2, 'settlement.json')
  for (const calls of ['two calls', [{ reviewer: 'security', attempt: 1, call: 'first', outcome: 'answered' }], [null], [{ usage: { unit: 'codex-tokens', input: '12', output: 3 } }], [{ usage: { unit: 'codex-tokens', input: -100, output: 3 } }]]) {
    editJSON(settlement, s => ({ ...s, external: { failure: null, calls } }))
    const row = batchFact(page(inst), 'External reviewer usage · codex-tokens')
    assert.match(row ?? '', /^Unavailable.*external reviewer records not read: settlement\.json external calls are not as the kit writes them/, JSON.stringify(calls))
  }
})
