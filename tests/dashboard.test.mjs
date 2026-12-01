// Tests for the read-only dashboard (scripts/dashboard.mjs, src/dashboard/).
// Fixture: a synthetic Router/Worker batch shaped like a real one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { collect } from '../src/dashboard/collect.mjs'
import { render } from '../src/dashboard/render.mjs'

const FIXTURES = fileURLToPath(new URL('./fixtures/dashboard/', import.meta.url))
const SCRIPT = fileURLToPath(new URL('../scripts/dashboard.mjs', import.meta.url))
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

test('no prototype sample value appears in the page', () => {
  const inst = instance()
  editJSON(join(inst, 'profiles/team-mode.json'), mode => ({ ...mode, staffing: {} }))
  const html = page(inst)
  for (const sample of ['US-19', 'US-20', 'US-21', 'US-22', 'US-23', 'OBS-04', '96.4k', '84.2k', '362.4k', '128.6k', '41%', '63%', '17:40', 'v0.4', '18 / 30', '60%', '2分18秒', '空列表恢复', 'Europe/Paris', 'Opus', 'opus', '示例', 'sample data']) {
    assert.ok(!html.includes(sample), `prototype sample "${sample}" must not appear`)
  }
  assert.equal(ticket(collect(inst, OPTS)).nodes[0].model.state, 'unavailable')
})

test('fields without a source render the unavailable state, never a zero or a bar', () => {
  const snap = collect(join(FIXTURES, 'rw-instance'), OPTS)
  const html = render(snap)
  assert.equal(snap.quota.state, 'unavailable')
  assert.match(html, /data-quota-state="unavailable"/)
  assert.match(html, /no quota source configured/)
  assert.ok(!html.includes('class="micro-fill"'), 'no quota bar without quota data')
  assert.ok(!/width:\s*0%/.test(html), 'no 0% bar')
  assert.equal(snap.milestone.state, 'unavailable')
  assert.match(html, /milestone not declared/)
  assert.equal(ticket(snap).nodes[0].elapsedMs.state, 'unavailable')
  assert.equal(ticket(snap).nodes[0].split.state, 'unavailable')
  assert.ok((html.match(/data-state="unavailable"/g) ?? []).length >= 5)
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

test('a specialist-mode instance gets the reduced view without crashing', () => {
  const snap = collect(join(FIXTURES, 'specialist-instance'), OPTS)
  assert.equal(snap.project.name.value, 'Sample Specialist Team')
  assert.equal(snap.project.mode.value, 'specialist')
  assert.equal(snap.batch.state, 'unavailable')
  assert.equal(snap.instanceTokens.state, 'unavailable')
  const html = render(snap)
  assert.match(html, /Batch view unavailable/)
  assert.match(html, /specialist mode/)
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

function ticketSection(html, id) {
  const from = html.indexOf(`<section class="ticket-view" data-ticket="${id}"`), next = html.indexOf('<section class="ticket-view"', from + 1)
  return html.slice(from, next < 0 ? undefined : next)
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
  const view = ticketSection(render(snap), 'T-2')
  const eyebrow = view.slice(view.indexOf('class="eyebrow"'), view.indexOf('class="hero"'))
  const execCard = view.slice(view.indexOf('data-select-node="0"'), view.indexOf('data-select-node="1"'))
  assert.match(eyebrow, /Attempt 1 of 1/)
  assert.ok(!eyebrow.includes('Not dispatched'), 'header')
  assert.match(execCard, /data-node-state="running"[^]*<span>Running<\/span><span>Attempt 1<\/span>/, 'step card')
  assert.match(view, /Worker at work/)
  assert.ok(!view.includes('Implement: Not started'))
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
  assert.match(page(openBatch(instance(), { calls })), /<strong>Round <span class="field" data-state="derived">2 <span class="muted">\(approx\.\)<\/span><\/span><\/strong>/)
  const empty = collect(openBatch(instance()), OPTS).batch.value
  assert.equal(empty.roundCurrent.value, 1)
  assert.ok(!page(openBatch(instance())).includes('Round <span class="field" data-state="unavailable"'))
  const retries = collect(openBatch(instance(), { maxAttempts: 2, calls }), OPTS).batch.value
  assert.equal(retries.roundCurrent.value, 1)
  assert.equal(retries.roundIsLowerBound, true)
  assert.equal(retries.activeTicketId, null, 'with retries a worker run may be a second attempt, so no ticket is named')
  assert.deepEqual(retries.tickets.map(t => t.status), ['unrecorded', 'unrecorded'])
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
  assert.match(stats, /data-stat="main-session">PM session · whole session<strong class="num"><span class="field" data-state="available">137,732/)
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
    assert.match(readFileSync(out, 'utf8'), /<meta http-equiv="refresh" content="1">/)
    editJSON(batchFile(inst, 'batch.json'), b => ({ ...b, tickets: b.tickets.map(t => ({ ...t, title: 'Retitled while watching' })) }))
    assert.ok(await until(() => readFileSync(out, 'utf8').includes('Retitled while watching')), 'page rewritten from the changed instance')
  } finally { child.kill() }
  const once = execFileSync(process.execPath, [SCRIPT, '--instance', inst, '--now', NOW.toISOString()], { encoding: 'utf8' })
  assert.ok(!once.includes('http-equiv="refresh"'), 'no reload tag unless asked')
  for (const [args, message] of [[['--watch', '1'], /--out/], [['--out', out, '--refresh'], /--watch/], [['--out', out, '--watch', '0'], /whole seconds/]]) {
    const r = spawnSync(process.execPath, [SCRIPT, '--instance', inst, ...args], { encoding: 'utf8' })
    assert.equal(r.status, 2)
    assert.match(r.stderr, message)
  }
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
