// Tests for scripts/measure-spawn.mjs: per-subagent token
// totals read from Claude Code transcripts, deduplicated by message.id,
// joined to the main session's Agent-tool results, failing loudly on drift.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { refusalEntry } from './fixtures/router-worker/meter.mjs'

const exec = promisify(execFile)
const SCRIPT = fileURLToPath(new URL('../scripts/measure-spawn.mjs', import.meta.url))

const usage = (input, create, read, output, extra = {}) => ({
  input_tokens: input,
  cache_creation_input_tokens: create,
  cache_read_input_tokens: read,
  output_tokens: output,
  ...extra,
})

const assistant = (id, u, agentId, model = 'claude-opus-5-5') => ({
  type: 'assistant',
  isSidechain: Boolean(agentId),
  agentId,
  requestId: `req_${id}`,
  message: { id: `msg_${id}`, model, role: 'assistant', content: [], usage: u },
})

const jsonl = rows => rows.map(r => JSON.stringify(r)).join('\n') + '\n'

// Builds <tmp>/<sessionId>.jsonl + <tmp>/<sessionId>/subagents/... in the
// real on-disk layout (verified 2026-10-14: per-agent files, not sidechain
// entries in the main file).
function makeSession({ mainRows, agents, workflowAgents = [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'measure-spawn-'))
  const sessionId = 'sess-test'
  const sessionDir = join(dir, sessionId)
  const sub = join(sessionDir, 'subagents')
  mkdirSync(sub, { recursive: true })
  writeFileSync(join(dir, `${sessionId}.jsonl`), jsonl(mainRows))
  for (const a of agents) {
    writeFileSync(join(sub, `agent-${a.id}.jsonl`), jsonl(a.rows))
    if (a.meta) writeFileSync(join(sub, `agent-${a.id}.meta.json`), JSON.stringify(a.meta))
  }
  for (const a of workflowAgents) {
    const wf = join(sub, 'workflows', a.runId)
    mkdirSync(wf, { recursive: true })
    writeFileSync(join(wf, `agent-${a.id}.jsonl`), jsonl(a.rows))
    if (a.journal) writeFileSync(join(wf, 'journal.jsonl'), a.journal)
  }
  return { dir, sessionDir, mainFile: join(dir, `${sessionId}.jsonl`) }
}

const launched = (agentId, description, resolvedModel = 'claude-opus-5-5') => ({
  type: 'user',
  toolUseResult: { isAsync: true, status: 'async_launched', agentId, description, resolvedModel },
})

const baseSession = () => makeSession({
  mainRows: [
    assistant('m1', usage(10, 100, 1000, 5)),
    assistant('m1', usage(10, 100, 1000, 5)), // streamed duplicate of m1
    launched('a1', 'explore repo'),
    launched('a2', 'write tests', 'claude-sonnet-5-5'),
    assistant('m2', usage(20, 0, 2000, 7)),
  ],
  agents: [
    {
      id: 'a1',
      meta: { agentType: 'Explore', description: 'explore repo', toolUseId: 'toolu_1', finished: true },
      rows: [
        assistant('a1x', usage(2, 20000, 0, 8, { server_tool_use: {}, iterations: 1 }), 'a1'),
        assistant('a1x', usage(2, 20000, 0, 8), 'a1'), // duplicate id, identical usage
        assistant('a1x', usage(2, 20000, 0, 120), 'a1'), // later chunk: output grows
        assistant('a1x', usage(2, 20000, 0, 100), 'a1'), // later chunk smaller: max wins, not last
        assistant('a1y', usage(3, 0, 30000, 400), 'a1'),
        { type: 'user', isSidechain: true, agentId: 'a1', message: { role: 'user', content: 'x' } },
        { type: 'attachment', isSidechain: true, agentId: 'a1' },
      ],
    },
    {
      id: 'a2',
      rows: [assistant('a2x', usage(1, 500, 0, 50), 'a2', 'claude-sonnet-5-5')],
    },
  ],
  workflowAgents: [
    { runId: 'wf_abc123', id: 'w1', rows: [assistant('w1x', usage(4, 40, 400, 44), 'w1')] },
  ],
})

test('sums the four token classes per subagent, max per field across a duplicated message.id', async () => {
  const s = baseSession()
  const { stdout } = await exec('node', [SCRIPT, s.sessionDir, '--json'])
  const out = JSON.parse(stdout)
  const a1 = out.subagents.find(a => a.agentId === 'a1')
  assert.deepEqual(
    { input: a1.input, cacheCreate: a1.cacheCreate, cacheRead: a1.cacheRead, output: a1.output },
    { input: 5, cacheCreate: 20000, cacheRead: 30000, output: 520 },
  )
  assert.equal(a1.harnessEq, 20005) // input + cache_creation: the lifecycle Tokens: column
  assert.equal(a1.total, 50525)
  assert.equal(a1.entries, 5)
  assert.equal(a1.uniqueMessages, 2)
  assert.equal(a1.duplicates, 3)
})

test('joins subagent files to meta.json and the main file Agent-tool results', async () => {
  const s = baseSession()
  const { stdout } = await exec('node', [SCRIPT, s.sessionDir, '--json'])
  const out = JSON.parse(stdout)
  const a1 = out.subagents.find(a => a.agentId === 'a1')
  assert.equal(a1.agentType, 'Explore')
  assert.equal(a1.description, 'explore repo')
  assert.equal(a1.toolUseId, 'toolu_1')
  assert.equal(a1.model, 'claude-opus-5-5')
  const a2 = out.subagents.find(a => a.agentId === 'a2')
  assert.equal(a2.agentType, null) // no meta.json
  assert.equal(a2.description, 'write tests') // from the main file join
  assert.equal(a2.model, 'claude-sonnet-5-5')
})

test('walks subagents/workflows/wf_*/ engine agents and reports the run id', async () => {
  const s = baseSession()
  const { stdout } = await exec('node', [SCRIPT, s.sessionDir, '--json'])
  const out = JSON.parse(stdout)
  const w1 = out.subagents.find(a => a.agentId === 'w1')
  assert.equal(w1.workflowRunId, 'wf_abc123')
  assert.equal(w1.total, 488)
})

test('main-session totals deduplicate too and the transcript path form is accepted', async () => {
  const s = baseSession()
  const { stdout } = await exec('node', [SCRIPT, s.mainFile, '--json'])
  const out = JSON.parse(stdout)
  assert.equal(out.session.uniqueMessages, 2)
  assert.equal(out.session.total, 10 + 100 + 1000 + 5 + 20 + 2000 + 7)
  assert.equal(out.subagents.length, 3)
})

test('surfaces meta finished and warns on stderr for partial subagents', async () => {
  const s = baseSession()
  const { stdout, stderr } = await exec('node', [SCRIPT, s.sessionDir, '--json'])
  const out = JSON.parse(stdout)
  assert.equal(out.subagents.find(a => a.agentId === 'a1').finished, true)
  assert.equal(out.subagents.find(a => a.agentId === 'a2').finished, null)
  assert.doesNotMatch(stderr, /WARN - partial: agent a1 /)
  assert.doesNotMatch(stderr, /WARN - partial: agent a2 /) // no flag: not a per-row claim
  assert.match(stderr, /WARN - partial\?: 2 subagent\(s\) have no 'finished' flag/)
  const running = makeSession({ mainRows: [], agents: [{ id: 'r', meta: { finished: false }, rows: [assistant('rx', usage(1, 1, 1, 1), 'r')] }] })
  const r1 = await exec('node', [SCRIPT, running.sessionDir])
  assert.match(r1.stderr, /WARN - partial: agent r finished=false entries=1/)
  const empty = makeSession({ mainRows: [], agents: [{ id: 'e', meta: { finished: true }, rows: [] }] })
  const r2 = await exec('node', [SCRIPT, empty.sessionDir])
  assert.match(r2.stderr, /WARN - partial: agent e finished=true entries=0/)
  assert.match(r2.stdout, /\be\b.*\byes\b/)
})

test('--agent filters to one subagent', async () => {
  const s = baseSession()
  const { stdout } = await exec('node', [SCRIPT, s.sessionDir, '--agent', 'a2', '--json'])
  const out = JSON.parse(stdout)
  assert.deepEqual(out.subagents.map(a => a.agentId), ['a2'])
})

test('text output has one row per subagent and the four classes', async () => {
  const s = baseSession()
  const { stdout } = await exec('node', [SCRIPT, s.sessionDir])
  assert.match(stdout, /agentId\s+type\s+model/)
  assert.match(stdout, /harness_eq\s+total/)
  assert.match(stdout, /subagents: 3 file\(s\), harness_eq=20550 \(-> lifecycle Tokens:\)/)
  assert.match(stdout, /\ba1\b.*\bExplore\b.*\b50525\b/)
  assert.match(stdout, /\bw1\b.*wf_abc123/)
  assert.match(stdout, /session \(main file\).*3142/)
})

test('fails loudly when an assistant entry lacks one of the four token fields', async () => {
  const s = makeSession({
    mainRows: [],
    agents: [{
      id: 'bad',
      rows: [{ type: 'assistant', agentId: 'bad', message: { id: 'msg_b', usage: { input_tokens: 1, output_tokens: 2 } } }],
    }],
  })
  try {
    await exec('node', [SCRIPT, s.sessionDir])
    assert.fail('expected exit 2 on schema drift')
  } catch (e) {
    assert.equal(e.code, 2)
    assert.match(String(e.stderr), /FAIL - schema: .*agent-bad\.jsonl:1 missing cache_creation_input_tokens/)
  }
})

test('fails loudly when an assistant entry has no message.id and no requestId', async () => {
  const s = makeSession({
    mainRows: [],
    agents: [{
      id: 'noid',
      rows: [{ type: 'assistant', agentId: 'noid', message: { usage: usage(1, 1, 1, 1) } }],
    }],
  })
  try {
    await exec('node', [SCRIPT, s.sessionDir])
    assert.fail('expected exit 2 on missing dedup key')
  } catch (e) {
    assert.equal(e.code, 2)
    assert.match(String(e.stderr), /FAIL - schema: .*agent-noid\.jsonl:1 no message\.id or requestId/)
  }
})

test('prices rows when the model is in the pricing table and leaves others unpriced', async () => {
  const s = baseSession()
  const pricing = join(s.dir, 'pricing.json')
  writeFileSync(pricing, JSON.stringify({
    tableVersion: 'test-2026-11-05',
    usdPerMTok: { 'claude-opus-5-5': { input: 10, cacheCreate: 12.5, cacheRead: 1, output: 50 } },
  }))
  const { stdout } = await exec('node', [SCRIPT, s.sessionDir, '--pricing', pricing, '--json'])
  const out = JSON.parse(stdout)
  assert.equal(out.pricingTableVersion, 'test-2026-11-05')
  const a1 = out.subagents.find(a => a.agentId === 'a1')
  // 5*10 + 20000*12.5 + 30000*1 + 520*50 = 50 + 250000 + 30000 + 26000 micro-USD
  assert.equal(a1.microUsd, 306050)
  const a2 = out.subagents.find(a => a.agentId === 'a2')
  assert.equal(a2.microUsd, null)
})

test('rejects a pricing file without tableVersion', async () => {
  const s = baseSession()
  const pricing = join(s.dir, 'pricing.json')
  writeFileSync(pricing, JSON.stringify({ usdPerMTok: {} }))
  try {
    await exec('node', [SCRIPT, s.sessionDir, '--pricing', pricing])
    assert.fail('expected exit 1')
  } catch (e) {
    assert.equal(e.code, 1)
    assert.match(String(e.stderr), /FAIL - pricing: .*tableVersion/)
  }
})

test('rejects a session with no subagents directory and no transcript', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-spawn-empty-'))
  try {
    await exec('node', [SCRIPT, dir])
    assert.fail('expected exit 1')
  } catch (e) {
    assert.equal(e.code, 1)
    assert.match(String(e.stderr), /FAIL - args: .*no transcript or subagents/)
  }
})

test('unknown flag and missing path fail fast', async () => {
  for (const args of [[], ['--bogus']]) {
    try {
      await exec('node', [SCRIPT, ...args])
      assert.fail('expected exit 1')
    } catch (e) {
      assert.equal(e.code, 1)
      assert.match(String(e.stderr), /FAIL - args/)
    }
  }
})

test('workflow agents take finished from the run journal: result recorded = true, started only = false, no journal = unknown', async () => {
  const row = id => [assistant(`${id}-m`, usage(1, 2, 3, 4), id)]
  const journal = jsonl([{ type: 'launched' }, { type: 'started', agentId: 'done1' }, { type: 'result', agentId: 'done1', result: {} },
    { type: 'started', agentId: 'open1' }]) + '{"type":"result","agentId":"torn1"'
  const s = makeSession({ mainRows: [], agents: [], workflowAgents: [
    { id: 'done1', runId: 'wf_j', rows: row('done1'), journal }, { id: 'open1', runId: 'wf_j', rows: row('open1') },
    { id: 'torn1', runId: 'wf_j', rows: row('torn1') }, { id: 'nojournal', runId: 'wf_none', rows: row('nojournal') }] })
  const { stdout, stderr } = await exec('node', [SCRIPT, s.sessionDir, '--json'])
  const finished = Object.fromEntries(JSON.parse(stdout).subagents.map(a => [a.agentId, a.finished]))
  assert.deepEqual(finished, { done1: true, open1: false, torn1: null, nojournal: null }, 'a torn journal line proves nothing')
  assert.match(stderr, /WARN - partial: agent open1 finished=false/)
  assert.match(stderr, /WARN - partial\?: 2 subagent\(s\)/)
})

test('an agent whose every answer is a usage-limit refusal is marked refused; one that worked, or met another API error, is not', async () => {
  const worked = id => assistant(`${id}-m`, usage(1, 2, 3, 4), id)
  const other = (id, change) => ({ ...refusalEntry(id), ...change })
  const spent = id => ({ ...refusalEntry(id), message: { ...refusalEntry(id).message, usage: usage(0, 0, 0, 1) } })
  const named = id => ({ ...refusalEntry(id), message: { ...refusalEntry(id).message, model: 'claude-opus-5-5' } })
  const acted = id => ({ ...refusalEntry(id), message: { ...refusalEntry(id).message, content: [{ type: 'tool_use', id: 'tu_1', name: 'Bash', input: {} }] } })
  const rows = {
    acted: [acted('acted')], refused: [refusalEntry('refused')], twice: [refusalEntry('twice'), { ...refusalEntry('twice'), message: { ...refusalEntry('twice').message, id: 'msg_again' } }],
    workedfirst: [worked('workedfirst'), refusalEntry('workedfirst')], overloaded: [other('overloaded', { error: 'overloaded', apiErrorStatus: 529 })],
    otherstatus: [other('otherstatus', { apiErrorStatus: 500 })], unflagged: [other('unflagged', { isApiErrorMessage: false })],
    spent: [spent('spent')], named: [named('named')], plain: [worked('plain')], silent: [{ type: 'user', message: { role: 'user', content: 'x' } }],
  }
  const s = makeSession({ mainRows: [], agents: Object.entries(rows).map(([id, entries]) => ({ id, meta: { finished: false }, rows: entries })),
    workflowAgents: [{ id: 'inflow', runId: 'wf_r', rows: [refusalEntry('inflow')], journal: jsonl([{ type: 'started', agentId: 'inflow' }]) }] })
  const { subagents } = JSON.parse((await exec('node', [SCRIPT, s.sessionDir, '--json'])).stdout)
  const marked = Object.fromEntries(subagents.filter(a => 'refused' in a).map(a => [a.agentId, a.refused]))
  const refused = { error: 'rate_limit', status: 429 }
  assert.deepEqual(marked, { inflow: refused, refused, twice: refused })
  assert.equal(subagents.find(a => a.agentId === 'inflow').finished, false)
})

test('the first turn is the first message id, its four classes the max over its streamed entries; turns stay uniqueMessages', async () => {
  const s = baseSession()
  const { stdout } = await exec('node', [SCRIPT, s.sessionDir, '--json'])
  const out = JSON.parse(stdout)
  const a1 = out.subagents.find(a => a.agentId === 'a1')
  assert.deepEqual(a1.firstTurn, { input: 2, cacheCreate: 20000, cacheRead: 0, output: 120 })
  assert.equal(a1.uniqueMessages, 2)
  assert.equal(a1.harnessEq, 20005, 'the lifecycle figure is unchanged')
  const empty = makeSession({ mainRows: [], agents: [{ id: 'e', meta: { finished: true }, rows: [] }] })
  const r = JSON.parse((await exec('node', [SCRIPT, empty.sessionDir, '--json'])).stdout)
  assert.equal(r.subagents[0].firstTurn, null, 'no assistant entry: no first turn, not a turn of 0')
})

test('lastContext is the last turn that has usage, all four classes; cacheRebuilds counts the turns that read under half of the prompt before', async () => {
  const turns = (id, ...usages) => usages.map((u, i) => assistant(`${id}${i}`, usage(...u), id))
  const rows = {
    steady: turns('steady', [2, 10000, 0, 50], [3, 500, 10000, 60], [4, 700, 10500, 70]),
    twodrops: turns('twodrops', [2, 10000, 0, 50], [2, 10500, 0, 60], [2, 500, 10500, 60], [2, 11200, 100, 80]),
    onlyturn: turns('onlyturn', [2, 10000, 0, 50]),
    half: turns('half', [0, 6000, 4000, 9000], [0, 100, 5000, 1]),
    underhalf: turns('underhalf', [0, 6000, 4000, 9000], [0, 100, 4999, 1]),
    streamed: [...turns('streamed', [2, 10000, 0, 50]), assistant('s2', usage(3, 500, 10000, 1), 'streamed'), assistant('s2', usage(3, 500, 10000, 90), 'streamed')],
    noanswer: turns('noanswer', [2, 10000, 0, 50], [0, 0, 0, 0], [3, 500, 10000, 60], [0, 0, 0, 0]),
    dropafternoanswer: turns('dropafternoanswer', [2, 10000, 0, 50], [0, 0, 0, 0], [3, 10500, 0, 60]),
    refused: [refusalEntry('refused')],
    silent: [{ type: 'user', message: { role: 'user', content: 'x' } }],
  }
  const s = makeSession({ mainRows: [], agents: Object.entries(rows).map(([id, entries]) => ({ id, meta: { finished: true }, rows: entries })) })
  const { subagents } = JSON.parse((await exec('node', [SCRIPT, s.sessionDir, '--json'])).stdout)
  assert.deepEqual(Object.fromEntries(subagents.map(a => [a.agentId, [a.lastContext, a.cacheRebuilds]])), {
    steady: [11274, 0], twodrops: [11382, 2], onlyturn: [10052, 0], half: [5101, 0], underhalf: [5100, 1],
    streamed: [10593, 0], noanswer: [10563, 0], dropafternoanswer: [10563, 1], refused: [0, 0], silent: [0, 0],
  })
  assert.equal(subagents.find(a => a.agentId === 'twodrops').harnessEq, 32208, 'the lifecycle figure still counts every write')
})

const toolTurn = (id, u, agentId, blocks) => {
  const row = assistant(id, u, agentId)
  row.message.content = blocks.map(([blockId, name]) => ({ type: 'tool_use', id: blockId, name, input: {} }))
  return row
}

test('--by-type tables calls, turns, first-turn tokens and tool calls per agent type, MCP tools by server only', async () => {
  const s = makeSession({
    mainRows: [],
    agents: [
      { id: 'x1', meta: { agentType: 'sample-exec', finished: true }, rows: [
        toolTurn('x1a', usage(1, 100, 0, 5), 'x1', [['tu1', 'Read']]),
        toolTurn('x1a', usage(1, 100, 0, 9), 'x1', [['tu1', 'Read'], ['tu2', 'Grep']]), // streamed again: tu1 counted once
        toolTurn('x1b', usage(1, 10, 500, 7), 'x1', [['tu3', 'mcp__sample-server__do_thing'], ['tu4', 'Read']]),
        assistant('x1c', usage(1, 5, 600, 3), 'x1'),
      ] },
      { id: 'x2', meta: { agentType: 'sample-exec', finished: true }, rows: [
        toolTurn('x2a', usage(3, 300, 0, 2), 'x2', [['tu5', 'Bash']]),
      ] },
      { id: 'c1', meta: { agentType: 'sample-check', finished: true }, rows: [assistant('c1a', usage(2, 50, 0, 1), 'c1')] },
    ],
  })
  const { stdout } = await exec('node', [SCRIPT, s.sessionDir, '--by-type', '--json'])
  const out = JSON.parse(stdout)
  assert.deepEqual(out.byType, [
    { agentType: 'sample-check', calls: 1, turns: 1, firstTurnTokens: 52, toolCalls: {}, perCall: { turns: 1, firstTurnTokens: 52, toolCalls: {} } },
    { agentType: 'sample-exec', calls: 2, turns: 4, firstTurnTokens: 404, toolCalls: { Bash: 1, Grep: 1, Read: 2, 'mcp__sample-server': 1 },
      perCall: { turns: 2, firstTurnTokens: 202, toolCalls: { Bash: 0.5, Grep: 0.5, Read: 1, 'mcp__sample-server': 0.5 } } },
  ])
  assert.doesNotMatch(stdout, /do_thing/, 'an MCP tool is named by its server only')
  const text = (await exec('node', [SCRIPT, s.sessionDir, '--by-type'])).stdout
  assert.match(text, /sample-exec\s+2\s+2\s+202\b.*Read 1, Bash 0\.5/)
  assert.doesNotMatch(text, /do_thing/)
})

test('a tool name that is also a property of every object, and an MCP name with no server, are counted like any other', async () => {
  const s = makeSession({
    mainRows: [],
    agents: [{ id: 'y1', meta: { agentType: 'sample-exec', finished: true }, rows: [
      toolTurn('y1a', usage(1, 10, 0, 1), 'y1', [['tv1', '__proto__'], ['tv2', 'constructor'], ['tv3', 'constructor'], ['tv4', 'mcp__'], ['tv5', 'mcp____x']]),
    ] }],
  })
  const { stdout } = await exec('node', [SCRIPT, s.sessionDir, '--by-type', '--json'])
  const [row] = JSON.parse(stdout).byType
  assert.deepEqual(Object.entries(row.toolCalls), [['__proto__', 1], ['constructor', 2], ['mcp__', 2]])
  assert.deepEqual(Object.entries(row.perCall.toolCalls), [['__proto__', 1], ['constructor', 2], ['mcp__', 2]])
  const meter = JSON.parse((await exec('node', [SCRIPT, s.sessionDir, '--json'])).stdout)
  assert.deepEqual(Object.entries(meter.subagents[0].toolCalls).sort(), [['__proto__', 1], ['constructor', 2], ['mcp__', 2]])
})
