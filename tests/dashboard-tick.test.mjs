// The dashboard's times that run in the page, and its first section, closed and open.
// The page's own script runs here against a stand-in for the few DOM calls it makes, built from the rendered page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { collect } from '../src/dashboard/collect.mjs'
import { render } from '../src/dashboard/render.mjs'
import { duration, tickText } from '../src/dashboard/tick.mjs'
import { archived as archivedRun, ticketCalls, writeArchive } from './fixtures/router-worker/archive.mjs'

const FIXTURE = fileURLToPath(new URL('./fixtures/dashboard/rw-instance', import.meta.url))
const RUN = 'rw-3c9e1a42-L101-n2k8q4vz'
const OPENED = '2026-11-24T16:57:54.330Z', CLOSED = '2026-11-24T17:01:33.404Z'
const EXEC = 'sample-project-worker-exec', CHECK = 'sample-project-worker-check'
const LOG = '.claude/rw-write-boundary.log.jsonl'
const at = iso => Date.parse(iso)
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE

function instance() {
  const dir = mkdtempSync(join(tmpdir(), 'dashboard-tick-'))
  cpSync(FIXTURE, dir, { recursive: true })
  return dir
}
const batchFile = (inst, file) => join(inst, 'batches', RUN, file)
const editJSON = (path, edit) => writeFileSync(path, JSON.stringify(edit(JSON.parse(readFileSync(path, 'utf8')))))
const page = (inst, now, opts = {}) => render(collect(inst, { now: new Date(now), timezone: 'UTC', ...opts }))

// The fixture's batch, open at the root, with the tool calls the hook logged so far.
function openInstance(calls = []) {
  const inst = instance()
  cpSync(batchFile(inst, 'batch.json'), join(inst, 'rw-batch.json'))
  writeFileSync(join(inst, LOG), calls.map(([agentType, time]) => `${JSON.stringify({ at: time, tool: 'Bash', agentType, judged: true, decision: 'approve' })}\n`).join(''))
  return inst
}
function withBusinessRuns(inst) {
  writeArchive(inst, Array.from({ length: 7 }, (_, i) => archivedRun({ runId: `rw-tick-${i}`, openedAt: `2026-10-0${i + 1}T09:00:00.000Z`, tickets: [`T-${i}`], calls: ticketCalls(`T-${i}`, i < 2 ? 100 : 50, 25) })))
  return inst
}

const TIME = /<time data-tick="(up|down)" data-at="(\d+)" aria-live="off"(?: data-passed="([^"]*)")?>([^<]*)<\/time>/g
const ticking = html => [...html.matchAll(TIME)].map(([, kind, start, passed, text]) => ({ kind, at: Number(start), text, ...(passed === undefined ? {} : { passed }) }))
const fact = (html, label) => new RegExp(`<dt>${label}</dt><dd>(.*?)</dd>`).exec(html)?.[1] ?? null
const card = (html, id) => new RegExp(`<button class="node[^>]*data-select-node="${id}"[^]*?</button>`).exec(html)[0]
const panel = (html, id) => new RegExp(`<section class="inspector" data-panel="${id}"[^]*?</section>`).exec(html)[0]
const resetOf = html => /<span class="muted reset"[^]*?<\/span>/.exec(html)[0]
const textOf = html => html.replace(/<[^>]*>/g, '')
const historyRow = (html, run) => new RegExp(`<li [^>]*data-history="${run}"[^]*?</li>`).exec(html)[0]
const footerOf = html => /<footer[^]*<\/footer>/.exec(html)[0]
const firstScreenOf = html => /<section class="first-screen"[^]*?<\/section>/.exec(html)[0]

function openPage(html, { now, hash = '' }) {
  let clock = now, wake = null
  const handlers = {}, address = { hash }
  const times = ticking(html).map(({ kind, at: start, text, passed }) => ({ dataset: { tick: kind, at: String(start), passed }, textContent: text }))
  const attributes = {}
  const section = { dataset: { figures: /<section class="first-screen"[^>]*data-figures="(\w+)"/.exec(html)?.[1] } }
  const toggle = { dataset: {}, getAttribute: name => attributes[name], setAttribute: (name, value) => { attributes[name] = value }, closest: selector => (selector === '[data-figures-toggle]' ? toggle : null) }
  const found = { '[data-tick]': times, '[data-figures]': [section], '[data-figures-toggle]': [toggle] }
  runInNewContext(/<script>([^]*?)<\/script>/.exec(html)[1], {
    document: { documentElement: { dataset: {} }, addEventListener: (name, fn) => { handlers[name] = fn }, querySelectorAll: selector => found[selector] ?? [], querySelector: () => ({ dataset: {} }) },
    URLSearchParams, location: address, history: { replaceState: (state, title, url) => { address.hash = url } }, matchMedia: () => ({ matches: false }),
    Date: { now: () => clock }, setTimeout: (fn, ms) => { wake = { fn, ms } }, clearTimeout() {}, ResizeObserver: class { observe() {} },
  })
  handlers.DOMContentLoaded()
  return {
    texts: () => times.map(time => time.textContent),
    pass: ms => { for (const end = clock + ms; clock + wake.ms <= end;) { clock += wake.ms; wake.fn() } },
    press: () => handlers.click({ target: toggle }),
    section: () => ({ figures: section.dataset.figures, expanded: attributes['aria-expanded'], hash: address.hash }),
  }
}

test('a ticking duration always shows its seconds, a finished one drops them above an hour', () => {
  const twoHours = 2 * HOUR + 5 * MINUTE + 7 * SECOND
  assert.equal(duration(twoHours), '2 h 5 min')
  assert.equal(tickText('up', 0, twoHours), '2 h 5 min 7 s')
  assert.equal(tickText('up', 0, twoHours + SECOND), '2 h 5 min 8 s')
  assert.equal(tickText('up', 0, 3 * MINUTE + 12 * SECOND), '3 min 12 s')
  assert.equal(tickText('up', 0, 9 * SECOND), '9 s')
  assert.equal(tickText('down', 41 * MINUTE + 3 * SECOND, 0), 'in 41 min 3 s')
})

test('a countdown gives the time it counted to once that is reached, and a clock behind the start shows zero', () => {
  assert.equal(tickText('down', 5 * SECOND, 4 * SECOND, '24 Nov, 18:41'), 'in 1 s')
  for (const now of [5 * SECOND, 9 * SECOND]) assert.equal(tickText('down', 5 * SECOND, now, '24 Nov, 18:41'), '24 Nov, 18:41')
  assert.equal(tickText('up', 9 * SECOND, 5 * SECOND), '0 s')
})

test('the page prints for a moment the text the server prints for it', () => {
  const inst = openInstance([[EXEC, '2026-11-24T17:10:00.000Z']]), quota = join(inst, 'limits.json')
  writeFileSync(quota, JSON.stringify({ sampled_at: '2026-11-24T17:29:00Z', windows: { five_hour: { used_percentage: 37, resets_at: '2026-11-24T20:00:00Z' } } }))
  const first = at('2026-11-24T17:30:00.000Z')
  for (const later of [0, 40 * SECOND, 31 * MINUTE + SECOND, 2 * HOUR]) {
    const opened = openPage(page(inst, first, { quota }), { now: first + later })
    const server = ticking(page(inst, first + later, { quota }))
    const starts = new Set(server.map(time => time.at)), shared = ticking(page(inst, first, { quota })).flatMap((time, i) => (starts.has(time.at) ? [[time, opened.texts()[i]]] : []))
    assert.ok(shared.length >= 4, 'run time, step card, step time and the limit reset')
    for (const [time, text] of shared) assert.equal(text, server.find(other => other.at === time.at && other.kind === time.kind).text)
  }
})

test('at the reset of the 5-hour limit, and after it, the open page reads as one generated then', () => {
  const inst = instance(), quota = join(inst, 'limits.json'), reset = at('2026-11-24T18:41:03.000Z'), generated = reset - 5 * SECOND
  writeFileSync(quota, JSON.stringify({ sampled_at: '2026-11-24T18:40:00Z', windows: { five_hour: { used_percentage: 37, resets_at: new Date(reset).toISOString() } } }))
  const html = page(inst, generated, { quota }), opened = openPage(html, { now: generated }), index = ticking(html).findIndex(time => time.kind === 'down')
  for (const [step, expected] of [[4 * SECOND, 'resets in 1 s'], [SECOND, 'resets 24 Nov, 18:41'], [SECOND, 'resets 24 Nov, 18:41']]) {
    opened.pass(step)
    assert.equal(`resets ${opened.texts()[index]}`, expected)
  }
  for (const [now, expected] of [[reset - SECOND, 'resets in 1 s'], [reset, 'resets 24 Nov, 18:41'], [reset + SECOND, 'resets 24 Nov, 18:41']]) assert.equal(textOf(resetOf(page(inst, now, { quota }))), expected)
})

test('every time in the page moves each second', () => {
  const now = at('2026-11-24T18:30:00.250Z')
  const opened = openPage(page(openInstance([[EXEC, '2026-11-24T17:10:00.000Z']]), now), { now })
  const seen = [opened.texts()]
  for (let i = 0; i < 3; i += 1) { opened.pass(SECOND); seen.push(opened.texts()) }
  assert.ok(seen[0].length >= 4)
  for (const [i] of seen[0].entries()) assert.equal(new Set(seen.map(texts => texts[i])).size, seen.length, `time ${i} stood still: ${seen.map(texts => texts[i])}`)
})

test('a running step counts from its first tool call, in its card and its detail', () => {
  const start = '2026-11-24T17:10:00.000Z'
  const html = page(openInstance([[EXEC, start], [EXEC, '2026-11-24T17:12:00.000Z']]), '2026-11-24T17:30:05.000Z')
  assert.deepEqual(ticking(card(html, '0.exec')), [{ kind: 'up', at: at(start), text: '20 min 5 s' }])
  assert.match(card(html, '0.exec'), /aria-label="Implement: Running"/, 'the name of the button does not hold a time that stands still')
  const stepTime = fact(html, 'Step time')
  assert.deepEqual(ticking(stepTime), [{ kind: 'up', at: at(start), text: '20 min 5 s' }])
  assert.match(stepTime, /\(approx\.\)/)
})

test('a finished step, and a step not started, hold no ticking time', () => {
  const html = page(openInstance([[EXEC, '2026-11-24T17:10:00.000Z'], [EXEC, '2026-11-24T17:12:00.000Z'], [CHECK, '2026-11-24T17:13:00.000Z']]), '2026-11-24T17:30:00.000Z')
  assert.deepEqual(ticking(card(html, '0.exec')), [])
  assert.match(fact(html, 'Step time'), /^<span class="field" data-state="derived">2 min 0 s /)
  assert.deepEqual(ticking(card(html, '0.check')).map(time => time.at), [at('2026-11-24T17:13:00.000Z')])
  assert.deepEqual(ticking(card(html, 'commit')), [])
})

test('a step whose start no record gives does not tick', () => {
  const inst = openInstance(), now = '2026-11-24T17:30:00.000Z', html = page(inst, now)
  const batch = collect(inst, { now: new Date(now) }).batch.value
  for (const node of batch.tickets[0].nodes) assert.equal(node.runningSince.value, null)
  assert.ok(batch.tickets[0].nodes[0].runningSince.reason)
  for (const id of ['0.exec', '0.check', 'commit']) {
    assert.doesNotMatch(card(html, id), /data-tick/)
    assert.doesNotMatch(panel(html, id), /data-tick/)
  }
})

test('the run time ticks while the batch is open and is plain text once it closed', () => {
  const open = fact(page(openInstance(), '2026-11-24T17:57:55.330Z'), 'Run time')
  assert.deepEqual(ticking(open), [{ kind: 'up', at: at(OPENED), text: '1 h 0 min 1 s' }])
  const closed = fact(page(instance(), '2026-11-24T18:00:00.000Z'), 'Run time')
  assert.deepEqual(ticking(closed), [])
  assert.match(closed, />3 min 39 s</)
})

test('a batch archived before it closed ran until it was archived, whatever the time now', () => {
  const inst = instance()
  rmSync(batchFile(inst, 'after.json'))
  editJSON(batchFile(inst, 'abandoned.json'), note => ({ ...note, archivedAt: '2026-11-24T17:07:54.330Z' }))
  for (const now of ['2026-11-24T18:00:00.000Z', '2026-11-25T18:00:00.000Z']) assert.match(fact(page(inst, now), 'Run time'), /^<span class="field" data-state="derived">10 min 0 s</)
})

// What a close that died leaves in after.json, as batch-close.mjs claims it.
const CLAIM = { stage: 'batch-closing', runId: RUN, claimedAt: '2026-11-24T17:01:00.000Z', pid: 4242 }
function claimedArchive() {
  const inst = instance()
  writeFileSync(batchFile(inst, 'after.json'), JSON.stringify(CLAIM))
  editJSON(batchFile(inst, 'abandoned.json'), note => ({ ...note, archivedAt: '2026-11-24T17:07:54.330Z' }))
  return inst
}

test('a batch archived while its close was claimed ran until it was archived, whatever the time now', () => {
  const inst = claimedArchive()
  for (const now of ['2026-11-24T18:00:00.000Z', '2026-11-25T18:00:00.000Z']) {
    const runTime = fact(page(inst, now), 'Run time')
    assert.match(runTime, /^<span class="field" data-state="derived">10 min 0 s</)
    assert.deepEqual(ticking(runTime), [])
  }
})

test('an archive left with a claimed close does not stop the page of a later batch, and its row counts no passed ticket', () => {
  const inst = claimedArchive(), LATER = 'rw-later-open'
  editJSON(batchFile(inst, 'return.json'), ret => ({ ...ret, haltReason: 'count-complete', haltRequiresAcknowledgement: false }))
  cpSync(batchFile(inst, 'batch.json'), join(inst, 'rw-batch.json'))
  editJSON(join(inst, 'rw-batch.json'), batch => ({ ...batch, runId: LATER, openedAt: '2026-11-24T17:20:00.000Z' }))
  const html = page(inst, '2026-11-24T17:30:01.000Z')
  assert.deepEqual(ticking(fact(html, 'Run time')).map(time => time.text), ['10 min 1 s'])
  assert.match(historyRow(html, RUN), /<span>\? of 1 passed/)
  assert.match(historyRow(html, LATER), /data-phase="open"/)
})

test('a current batch whose close is only claimed reads as not closed yet', () => {
  const inst = openInstance()
  cpSync(batchFile(inst, 'return.json'), join(inst, 'rw-batch-return.json'))
  writeFileSync(join(inst, 'rw-batch-after.json'), JSON.stringify(CLAIM))
  const now = '2026-11-24T17:57:55.330Z', html = page(inst, now), batch = collect(inst, { now: new Date(now) }).batch.value
  assert.equal(batch.phase, 'returned')
  assert.equal(batch.closedAt.reason, 'batch not closed yet')
  assert.match(html, /batch not closed yet/)
  assert.deepEqual(ticking(fact(html, 'Run time')).map(time => time.text), ['1 h 0 min 1 s'])
})

test('a step of a batch archived before it closed keeps its time when tool calls follow the archive', () => {
  for (const missing of [['after.json'], ['after.json', 'return.json']]) {
    const inst = claimedArchive()
    for (const file of missing) rmSync(batchFile(inst, file))
    writeFileSync(join(inst, LOG), ['2026-11-24T17:00:00.000Z', '2026-11-24T17:02:00.000Z', '2026-11-24T17:20:00.000Z'].map(time => `${JSON.stringify({ at: time, tool: 'Bash', agentType: EXEC })}\n`).join(''))
    for (const now of ['2026-11-24T17:10:00.000Z', '2026-11-24T17:30:00.000Z']) assert.match(fact(page(inst, now), 'Step time'), /^<span class="field" data-state="derived">2 min 0 s /, `without ${missing}, at ${now}`)
  }
})

test('the wait for the PM ticks from the close of a halted batch, and an archived batch has no such time', () => {
  const waits = instance()
  rmSync(batchFile(waits, 'abandoned.json'))
  assert.deepEqual(ticking(fact(page(waits, '2026-11-24T18:01:34.404Z'), 'Waiting for PM')), [{ kind: 'up', at: at(CLOSED), text: '1 h 0 min 1 s' }])
  assert.deepEqual(ticking(fact(page(instance(), '2026-11-24T18:01:34.404Z'), 'Waiting for PM')), [])
})

test('the app bar counts down to the reset of the 5-hour limit and keeps the time of it, and a passed reset is a plain time', () => {
  const inst = instance(), quota = join(inst, 'limits.json')
  const write = resets => writeFileSync(quota, JSON.stringify({ sampled_at: '2026-11-24T17:59:00Z', windows: { five_hour: { used_percentage: 37, resets_at: resets } } }))
  const now = '2026-11-24T18:00:00.000Z'
  write('2026-11-24T18:41:03Z')
  const ahead = resetOf(page(inst, now, { quota }))
  assert.deepEqual(ticking(ahead), [{ kind: 'down', at: at('2026-11-24T18:41:03Z'), text: 'in 41 min 3 s', passed: '24 Nov, 18:41' }])
  assert.match(ahead, /title="24 Nov, 18:41"/)
  write('2026-11-24T17:30:00Z')
  const passed = resetOf(page(inst, now, { quota }))
  assert.deepEqual(ticking(passed), [])
  assert.match(passed, /resets 24 Nov, 17:30/)
})

test('the footer says how old the picture is, and keeps counting', () => {
  const now = at('2026-11-24T18:00:00.000Z'), html = page(instance(), now)
  assert.match(footerOf(html), /<strong>Collected <time[^>]*>0 s<\/time> ago<\/strong> · 24 Nov, 18:00:00 · UTC/)
  const only = ticking(html)
  assert.deepEqual(only.map(time => time.at), [now], 'nothing else ticks when the batch has ended')
  assert.deepEqual(openPage(html, { now: now + 2 * MINUTE }).texts(), ['2 min 0 s'])
})

test('the first section comes full without the script, and its heading is the button that closes it', () => {
  const section = firstScreenOf(page(withBusinessRuns(instance()), '2026-11-24T18:00:00.000Z'))
  assert.match(section, /^<section class="first-screen" data-figures="open"/)
  assert.match(section, /<h2 class="section-label"><button [^>]*data-figures-toggle aria-expanded="true" aria-controls="figures">[^]*How the team is doing · Last 5 business runs[^]*?<\/button><\/h2>/)
  assert.equal(section.match(/data-figure="tokens"/g).length, 1, 'the figures are drawn once')
})

test('the first section is closed by default, opens on its heading and stays open after a reload', () => {
  const now = at('2026-11-24T18:00:00.000Z'), html = page(withBusinessRuns(instance()), now)
  const opened = openPage(html, { now })
  assert.deepEqual(opened.section(), { figures: 'closed', expanded: 'false', hash: '#' })
  opened.press()
  assert.deepEqual(opened.section(), { figures: 'open', expanded: 'true', hash: '#figures=open' })
  const reloaded = openPage(html, { now, hash: '#figures=open' })
  assert.equal(reloaded.section().figures, 'open')
  reloaded.press()
  assert.deepEqual(reloaded.section(), { figures: 'closed', expanded: 'false', hash: '#' })
})

test('closed, a figure keeps its label, value and trend; what it hides is marked, and an unknown value keeps its reason', () => {
  const html = page(withBusinessRuns(instance()), '2026-11-24T18:00:00.000Z'), section = firstScreenOf(html)
  const hidden = /\[data-figures=closed\] :is\(([^)]*)\)\{display:none\}/.exec(html)[1].split(',').map(selector => selector.slice(1))
  const tile = id => new RegExp(`<div class="figure" data-figure="${id}">[^]*?</div>`).exec(section)[0]
  // Spans that hold a hidden class are cut with everything in them, as the browser does.
  const visible = markup => {
    let depth = 0, cutAt = null, out = ''
    for (const [piece, close, , names = ''] of markup.matchAll(/<(\/?)(\w+)(?:[^>]*?class="([^"]*)")?[^>]*>|[^<]+/g)) {
      if (!piece.startsWith('<')) { if (cutAt === null) out += piece; continue }
      if (close) { depth -= 1; if (depth === cutAt) cutAt = null; continue }
      if (cutAt === null && names.split(' ').some(name => hidden.includes(name))) cutAt = depth
      depth += 1
    }
    return out
  }
  assert.equal(visible(tile('tokens')), 'Delivery tokens per committed ticket75better')
  assert.equal(visible(tile('systemShare')), 'Findings the system found firstUnknown')
  assert.match(tile('systemShare'), /<strong class="figure-value na" title="[^"]+">Unknown</)
  assert.equal(visible(tile('exceptions')), 'Exceptions0runs committed unverified 0runs not metered same')
})

test('a first section with no figures has nothing to open', () => {
  const section = firstScreenOf(page(instance(), '2026-11-24T18:00:00.000Z'))
  assert.doesNotMatch(section, /<button|data-figures/)
  assert.match(section, /No business run archived yet\./)
})
