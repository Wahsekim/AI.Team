// Snapshot (model.mjs) -> one self-contained HTML page. Every instance string
// goes through esc(); the page loads nothing from the network.
import { readFileSync } from 'node:fs'
import { NODE_STATES, hasValue, listedReasons, notApplicable, openCount, unavailable, UNSETTLED } from './model.mjs'
import { STRINGS as S } from './strings.mjs'
import { icon } from './icons.mjs'
import { batchSteps, focusStep } from './steps.mjs'
import { firstScreenSection } from './render-first-screen.mjs'
import { esc } from './escape.mjs'
import { USAGE_UNIT } from './external.mjs'
import { duration, tickText, TICK_SCRIPT } from './tick.mjs'
import { AREAS } from './todo.mjs'
import { areaOf, firstBlock, holdsWork, newestFirst, priorityFirst, waitingBlocks } from './todo-view.mjs'
import { contain, unshownBatch, withProblem } from './contain.mjs'

const CSS = readFileSync(new URL('./style.css', import.meta.url), 'utf8')
const CLIENT = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:"


const int = n => (Number.isNaN(Number(n)) ? 'not recorded' : new Intl.NumberFormat('en-US').format(n))
const count = n => (Number.isFinite(n) ? int(n) : n)

// clock 11:43:02 · date 4 Dec, 11:43:02 · short 4 Dec, 11:43
const timeFormat = (tz, kind) => new Intl.DateTimeFormat('en-GB', {
  timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  ...(kind === 'short' ? {} : { second: '2-digit' }),
  ...(kind === 'clock' ? {} : { day: 'numeric', month: 'short' }),
})

// One rendering per Field state, so "no source" can never look like a value.
// `markup`: fmt returns HTML that needs no escaping.
function field(f, fmt = String, { reason = false, markup = false } = {}) {
  const why = f.reason ? esc(f.reason) : ''
  const tail = reason && why ? ` <span class="na-reason">${why}</span>` : ''
  let body
  if (f.state === 'available' || f.state === 'derived') {
    const mark = f.source?.includes(UNSETTLED) ? UNSETTLED : f.source?.includes('approx') ? '(approx.)' : ''
    body = (markup ? fmt(f.value) : esc(fmt(f.value))) + (mark ? ` <span class="muted">${mark}</span>` : '')
  } else if (f.state === 'stale') {
    body = `${esc(fmt(f.value))} <span class="na">· ${S.stale}</span>${tail}`
  } else {
    const label = { counting: S.counting, 'not-applicable': S.notApplicable }[f.state] ?? S.unavailable
    body = `<span class="na" title="${why}">${label}</span>${tail}`
  }
  return `<span class="field" data-state="${f.state}">${body}</span>`
}

// A time the page's script keeps counting. Off for screen readers: it would be read out every second.
// `passed`: escaped text that a countdown reads once its instant is reached.
function ticking(kind, iso, t, passed) {
  const at = Date.parse(iso)
  return `<time data-tick="${kind}" data-at="${at}" aria-live="off"${passed ? ` data-passed="${passed}"` : ''}>${tickText(kind, at, t.now, passed)}</time>`
}
// A duration that still runs ticks from its start; one that has ended is plain text.
const elapsed = (since, ms, t, opts) => (hasValue(since) ? field(since, at => ticking('up', at, t), { ...opts, markup: true }) : field(ms, duration, opts))

const known = f => f.state !== 'not-applicable'
const rows = (list, pair = html => html) => list.filter(([, , f]) => !f || known(f)).map(([k, v]) => pair(`<dt>${k}</dt><dd>${v}</dd>`)).join('')
const plural = (n, word) => `${int(n)} ${word}${n === 1 ? '' : 's'}`

function resetNote(iso, t) {
  const time = esc(t.short.format(new Date(iso)))
  return Date.parse(iso) > t.now ? `<span class="muted reset" title="${time}">${S.resets} ${ticking('down', iso, t, time)}</span>` : `<span class="muted reset">${S.resets} ${time}</span>`
}

function quotaMeters(snap, t) {
  const q = snap.quota
  if (!known(q)) return ''
  if (!q.value) return `<button class="quota-setup" data-more-open="quota">${S.quotaTitle}: ${S.unavailable.toLowerCase()}</button>`
  const meter = w => `<div class="quota-item" data-window="${esc(w.key)}"><span class="muted">${esc(S.quotaWindow[w.key])}</span><div class="micro-track" role="img" aria-label="${esc(S.quotaWindow[w.key])}: ${esc(w.usedPercentage)}% used"><span class="micro-fill" style="width:${Number(w.usedPercentage)}%"></span></div><strong class="num">${esc(w.usedPercentage)}%</strong>${w.key === 'five_hour' && w.resetsAt ? resetNote(w.resetsAt, t) : ''}</div>`
  return `<div class="quota" aria-label="Account-wide subscription quota" data-quota-state="${q.state}">${q.value.windows.map(meter).join('')}${q.state === 'stale' ? `<span class="na">${S.stale}</span>` : ''}</div>`
}

function quotaDetail(snap, t) {
  const q = snap.quota
  const items = q.value
    ? q.value.windows.map(w => `<li>${esc(S.quotaWindow[w.key])}: <strong class="num">${esc(w.usedPercentage)}%</strong> · ${w.resetsAt ? `resets ${esc(t.date.format(new Date(w.resetsAt)))}` : 'reset time unknown'}</li>`).join('')
      + `<li data-per-model>${S.quotaPerModel}</li><li>sampled ${esc(t.clock.format(new Date(q.value.sampledAt)))}${q.state === 'stale' ? ` · <span class="na">${S.stale}</span>` : ''}</li>`
    : `<li>${field(q, String, { reason: true })}</li>`
  return `<div class="quota-detail" data-quota-state="${q.state}"><div class="flex">${icon('gauge')}<strong>${S.quotaTitle}</strong><span class="muted">${S.quotaScope} · ${S.quotaNote}</span></div><ul class="plain">${items}</ul></div>`
}

// What waits for the owner: the escalations the kit raised, then what the PM recorded.
const ownerTodos = snap => [...(snap.escalations.value ?? []), ...(snap.todos.value ?? [])]

const unreadTodos = snap => [snap.escalations, snap.todos].filter(source => !source.value)
const leftOutTodos = snap => snap.todos.leftOut ?? []
const partialTodos = snap => unreadTodos(snap).length + leftOutTodos(snap).length > 0
function todoCount(snap) {
  const { empty, label } = openCount([snap.escalations, snap.todos]), leftOut = leftOutTodos(snap).length
  return empty ? '' : `<span class="count"${leftOut ? ` title="${S.todo.leftOut(leftOut)}"` : ''}>${label}</span>`
}

function todoButton(snap) {
  const count = todoCount(snap)
  return `<button class="todo-button${count ? '' : ' empty'}"${partialTodos(snap) ? ' data-todo-unread' : ''} data-todo-toggle aria-expanded="false" aria-controls="todo">${icon('list-checks')}<span>${S.todo.button}</span>${count}</button>`
}

function appbar(snap, t) {
  return `<header class="appbar"><div class="flex"><span class="brandmark">${icon('network')}</span><span class="brand">AI.Team</span><span class="crumb">${S.crumb}</span></div>
<div class="appbar-tools">${quotaMeters(snap, t)}<div class="flex"><button class="icon-button" data-theme-switch aria-label="${S.theme}"><span class="to-light">${icon('sun')}</span><span class="to-dark">${icon('moon')}</span></button>${todoButton(snap)}</div></div></header>`
}

const stat = (label, value, unit = '', attrs = '') => `<div class="stat"${attrs}><span class="stat-label">${label}</span><span class="stat-value"><strong class="num">${value}</strong>${unit ? `<span class="muted">${unit}</span>` : ''}</span></div>`

function projectLine(snap, t) {
  const batch = snap.batch.value
  const run = batch ? ` · ${esc(batch.runId)} · opened ${field(batch.openedAt, v => t.short.format(new Date(v)))}` : ''
  const pill = batch ? `<span class="pill">${batch.phase === 'unknown' || batch.latestProblem ? S.unavailable : S.pill[batch.phase === 'open' ? 'running' : 'last-executed']}</span>` : ''
  const stats = batch ? [
    stat(S.batchTokens, field(batch.tokens, int), S.tokensUnit),
    stat(S.round, `${batch.roundIsLowerBound ? 'at least ' : ''}${field(batch.roundCurrent)}`, `at most ${field(batch.roundCeiling)} rounds`, ' data-stat="round"'),
    stat(S.mainSession, field(batch.mainSession, int), S.mainSessionUnit, ' data-stat="main-session"'),
    stat(S.batchBlockers, field(batch.blockers, v => v.length)),
  ].join('') : ''
  return `<div class="projectline"><div><h1>${field(snap.project.name)}</h1><div class="subline">${pill}<span>${field(snap.project.mode)}${run}</span></div>${known(snap.milestone) ? `<div class="milestone">${S.milestone}: ${field(snap.milestone, String, { reason: true })}</div>` : ''}</div>
<div class="project-stats">${stats}</div></div>`
}

const ATTENDED_SHOWN = 10

function attendedList(a) {
  const label = a.afterBatch ? S.attended.afterBatch : S.attended.noBatch, n = a.entries.length
  const shown = a.entries.slice(-ATTENDED_SHOWN).reverse().map(e => `<li>[${esc(e.number)}] ${esc(e.title)} · ${esc(e.ticket ?? '?')} · ${esc(e.status ?? '?')}</li>`).join('')
  const rest = n > ATTENDED_SHOWN ? `<span class="muted">and ${int(n - ATTENDED_SHOWN)} earlier</span>` : ''
  return `<div class="attended" data-attended="${n}"><strong>${label}: ${n ? `${int(n)} entr${n === 1 ? 'y' : 'ies'}` : S.attended.none}</strong>${n ? `<ol>${shown}</ol>${rest}` : ''}</div>`
}

function outputFact(batch) {
  const limit = batch.outputCeiling.value
  const ceiling = limit ? `<span class="muted small" data-ceiling>of ${int(limit.ceiling)} · stop line ${int(limit.stopLine)} (80%)</span>` : ''
  return `${batch.outputIsLowerBound ? 'at least ' : ''}${field(batch.outputTokens, int)}${ceiling ? `<br>${ceiling}` : ''}`
}

const guardianText = batch => (batch.guardian.value ? `${esc(batch.guardian.value.verdict)}${batch.guardian.value.findings === null ? ` · ${S.guardianFindings}` : batch.guardian.value.findings.length ? ` · ${batch.guardian.value.findings.map(esc).join(', ')}` : ''}` : field(batch.guardian))

function batchDetails(snap, batch, t) {
  const at = f => field(f, v => t.date.format(new Date(v)))
  const listed = snap.history.find(h => h.runId === batch.runId), made = madeOf(snap, batch)
  const facts = rows([
    ['Run', esc(batch.runId)],
    ['Branch', field(batch.branch)],
    ['Opened', at(batch.openedAt)],
    ['Closed', at(batch.closedAt)],
    ['Delivery', field(batch.delivery, String, { reason: true }), batch.delivery],
    ...(listed ? recordNotes(listed) : []),
    ...(made ? [[S.record.committed, S.record.ofTickets(made.n, made.of)]] : []),
    ...(batch.phase === 'archived' || batch.problems.archive ? [['Archived', at(batch.archivedAt)]] : []),
    ['Run time', elapsed(batch.runSince, batch.runElapsedMs, t)],
    ['Waiting for PM', elapsed(batch.waitingSince, batch.waitingMs, t), batch.waitingMs],
    [`${S.batchTokens} · ${S.tokensUnit}`, field(batch.tokens, int, { reason: true })],
    [`${S.mainSession} · ${S.mainSessionUnit}`, field(batch.mainSession, int, { reason: true })],
    ['Tickets', field(batch.ticketTotal)],
    ['Accepted', field(batch.acceptedCount)],
    ['Guardian verdict', guardianText(batch)],
    ['Guardian tokens', field(batch.unattributed.guardian, int)],
    ['Reviews tokens', field(batch.unattributed.reviews, int)],
    ['External reviewer', field(batch.external.setting), batch.external.setting],
    [`External reviewer usage · ${USAGE_UNIT}`, field(batch.external.usage, u => `in ${count(u.input)} · out ${count(u.output)}`, { reason: true }), batch.external.usage],
    [S.outputMeter, outputFact(batch)],
    [S.searches, field(batch.searches, int, { reason: true })],
    [S.instanceTokens, field(snap.instanceTokens, int)],
  ], html => `<div>${html}</div>`)
  return `<dl class="batch-facts num">${facts}</dl><p class="muted">Guardian and reviews tokens are not attributed to a ticket (${S.tokensUnit}); output is a separate meter.</p>`
}

// An aborted batch has no commit.json: what it committed is the abandoned record's own list, which holds when after.json cannot be read.
function abortedCommitted(status) {
  const n = status.delivery?.state === 'aborted' ? status.delivery.commitsMade.length : 0
  return n ? { n, of: status.tickets.state === 'known' ? status.tickets.outcomes.length : null } : null
}
const madeOf = (snap, batch) => { const status = snap.history.find(h => h.runId === batch.runId)?.status; return status ? abortedCommitted(status) : null }
// "Without commit" is false of a batch aborted after commits: it says what was committed instead.
const batchArchived = (made, problems) => (made ? S.record.archivedAfter(made.n, made.of) : problems.commits ? S.record.archivedUnknown : S.archivedNote)
const NOTES = {
  tree: { 'not-verified': p => S.record.notVerified(esc(p.reason), p.exception === undefined ? undefined : esc(p.exception)), unknown: p => S.record.unknown(esc(p.reason)) },
  metering: { 'not-metered': p => S.record.notMetered(esc(p.reason)), unknown: p => S.record.unknown(esc(p.reason)) },
}
// The parts of a batch's status a reader must know, as [label, html]; a verified, metered batch has none.
function recordNotes({ status, unread }) {
  const problems = [...new Set([...(status.problem ? [status.problem] : []), ...unread])], records = problems.length ? [[S.record.records, S.record.unknown(esc(problems.join('; ')))]] : []
  return status.problem ? records : [...records, ...Object.entries(NOTES).flatMap(([part, said]) => (said[status[part].state] ? [[S.record[part], said[status[part].state](status[part])]] : []))]
}

function historyList(history, currentId, t, report) {
  const item = h => {
    const outcome = h.phase === 'open' ? 'open' : h.haltProblem ? S.unavailable : h.halt ? `halted · ${esc(h.halt)}` : `${h.passed ?? '?'} of ${h.tickets ?? '?'} passed`
    const made = abortedCommitted(h.status), commits = made ? `committed ${S.record.ofTickets(made.n, made.of)}` : `${h.commits ?? '?'} commit${h.commits === 1 ? '' : 's'}`
    const notes = recordNotes(h).map(([label, text]) => `<span>${label}: ${text}</span>`).join('')
    return `<li class="${h.runId === currentId ? 'current' : ''}" data-history="${esc(h.runId)}" data-phase="${h.phase}"><span class="history-run">${esc(h.runId)}</span><span class="muted">${h.openedAt ? esc(t.date.format(new Date(h.openedAt))) : '?'} · ${esc(made ? S.record.archivedPhase : S.batchPhase[h.phase === 'archived' && h.commits === null ? 'unknown' : h.phase])}</span><span>${outcome} · ${commits}</span>${notes}<span class="num">${field(h.tokens, int, { reason: true })}</span></li>`
  }
  return `<ol class="history">${[...history].reverse().map(h => contain(report, h.folder, () => item(h), problem => item(unshownBatch(h, problem)))).join('')}</ol>`
}

const tone = state => NODE_STATES[state].tone

// One card of the path; every text argument is already escaped. `timer` is the running time, kept out of the button's name. `waits` is the number of the owner to-do that holds the step back.
function nodeCard({ id, key, state, label, timer = '', role, right, selected, waits }) {
  const meta = NODE_STATES[state], shown = waits ? S.awaitingOwner : label
  const symbol = meta.symbol && !waits ? `<span class="node-symbol" aria-hidden="true">${meta.symbol}</span>` : ''
  const corner = waits ? `<span class="todo-link">${S.todo.button} ${waits}</span>` : `<span>${right}</span>`
  return `<button class="node ${waits ? 'amber' : meta.tone}${selected ? ' selected' : ''}" data-select-node="${id}" data-node-state="${state}"${waits ? ` data-open-todo="${waits}"` : ''} aria-pressed="${selected}" aria-label="${S.nodeTitle[key]}: ${shown}">${symbol}<span class="node-title"><span class="node-icon">${icon(S.nodeIcon[key])}</span><span>${S.nodeTitle[key]}</span></span><span class="node-role">${role}</span><span class="node-footer"><span class="node-state">${shown}${waits ? '' : timer}</span>${corner}</span></button>`
}

// The first thing a to-do blocks is the step that waits now, while that step is in the batch shown and not done.
// `byStep` gives each such step its oldest to-do; `now` holds every to-do that waits on one.
function waiting(snap, batch, steps) {
  const open = new Set([
    ...batch.tickets.flatMap(tk => tk.nodes.slice(0, 2).filter(n => !['done', 'unreadable'].includes(n.state)).map(n => `${tk.id}.${n.key}`)),
    ...steps.filter(s => !['done', 'skipped', 'unreadable'].includes(s.state)).map(s => `.${s.key}`),
  ])
  const held = ownerTodos(snap).map(todo => [`${firstBlock(todo).ticket ?? ''}.${firstBlock(todo).step}`, todo.id]).filter(([key]) => open.has(key))
  return { byStep: new Map([...held].reverse()), now: new Set(held.map(([, id]) => id)) }
}

function rework(tk) {
  if (tk.rework === 'none') return { back: '', note: '' }
  if (tk.rework === 'suggested' && tk.nodes[0].state !== 'done') return { back: '', note: `<span class="rework-note" data-rework="suggested">${S.rework.suggestedNoCandidate}</span>` }
  return { back: `<span class="arrow back ${tk.rework}" aria-hidden="true"></span>`, note: `<span class="return-caption" data-rework="${tk.rework}">${S.rework[tk.rework]}</span>` }
}

function statusTone(status) {
  if (['failed', 'unproven', 'blocked', 'held'].includes(status)) return 'red'
  if (status === 'skipped') return 'grey'
  return ['accepted', 'committed'].includes(status) ? 'green' : ''
}

function lane(tk, at, selected, waits, t) {
  const cards = tk.nodes.slice(0, 2).map(n => nodeCard({
    id: `${at}.${n.key}`, key: n.key, state: n.state, selected: selected === `${at}.${n.key}`,
    label: S.nodeState[n.state],
    timer: hasValue(n.runningSince) ? ` · ${ticking('up', n.runningSince.value, t)}` : '',
    role: `${S.nodeRole[n.key]}${n.model.value ? ` · ${esc(n.model.value)}` : ''}`,
    right: n.attempt.value ? `Attempt ${esc(n.attempt.value)}` : n.state === 'unreadable' ? '' : S.notDispatched,
    waits: waits.get(`${tk.id}.${n.key}`),
  }))
  const { back, note } = rework(tk)
  return `<div class="lane" data-ticket="${esc(tk.id)}"><div class="lane-head"><span class="lane-id">${esc(tk.id)}</span>${tk.title ? `<span class="lane-title">· ${esc(tk.title)}</span>` : ''}</div>
<div class="lane-nodes">${cards[0]}<span class="link"><span class="arrow" aria-hidden="true"></span>${back}</span>${cards[1]}</div>
<div class="lane-foot"><span class="status-chip ${statusTone(tk.status)}" data-status="${tk.status}">${S.ticketStatus[tk.status]}</span>${tk.closeNote ? `<span class="rework-note" data-close-note>${esc(S.closeNote[tk.closeNote.kind](tk.closeNote.tickets.join(', ')))}</span>` : ''}${note}</div></div>`
}

function tail(steps, selected, waits) {
  const card = Object.fromEntries(steps.map(s => [s.key, nodeCard({
    id: s.key, key: s.key, state: s.state, selected: selected === s.key,
    label: esc(s.label ?? S.nodeState[s.state]), role: esc(s.who ?? S.nodeRole[s.key]), right: esc(s.count ?? (s.key === 'review' ? '' : S.kitStep)),
    waits: waits.get(`.${s.key}`),
  })]))
  return `<div class="tail"><span class="arrow in" aria-hidden="true"></span>${card.review}<span class="arrow turn" aria-hidden="true"></span>${card.commit}<span class="arrow down" aria-hidden="true"></span>${card.delivery}</div>`
}

function canvas(batch, steps, selected, waits, t) {
  const findings = batch.guardian.value?.findings?.length ? `<div class="canvas-bottom">Guardian: ${guardianText(batch)}</div>` : ''
  return `<section class="canvas" aria-label="Batch execution path"><div class="canvas-head"><span class="flex">${icon('git-branch')}${S.path} · ${plural(batch.tickets.length, 'ticket')}</span><span>${S.pathHint}</span></div>
<div class="graph-scroll"><div class="graph"><div class="lanes">${batch.tickets.map((tk, at) => lane(tk, at, selected, waits, t)).join('')}</div>${tail(steps, selected, waits)}</div></div>${findings}</section>`
}

function artifactChip(a) {
  const label = `${esc(a.name)}${a.version ? ` · ${esc(a.version.replace(/^sha256:/, '').slice(0, 8))}` : ''}`
  if (!a.available) return `<span class="artifact missing" title="${esc(a.path)}">${icon('file-text')}${label} · not written</span>`
  return `<a class="artifact" href="${esc(a.href)}" title="${esc(a.path)}">${icon('file-text')}${label}</a>`
}

const artifacts = list => `<div class="artifacts">${list.map(artifactChip).join('')}</div>`

function detailBlock(n) {
  const parts = []
  if (n.failures.length) parts.push(`<div class="section-label">Failure reasons</div><ul class="failures">${n.failures.map(f => `<li>${esc(f)}</li>`).join('')}</ul>`)
  if (n.unproven.length) parts.push(`<div class="section-label">${S.unprovenClauses}</div><ul class="failures" data-unproven>${n.unproven.map(u => `<li>${esc(u)}</li>`).join('')}</ul>`)
  if (n.detail.value) parts.push(`<details class="detail"><summary>${n.key === 'check' ? 'Commands run' : 'Worker notes'}</summary><pre>${esc(n.detail.value)}</pre></details>`)
  if (n.files.value) parts.push(`<div class="event-row">Files touched: ${n.files.value.length ? esc(n.files.value.join(', ')) : 'none'}</div>`)
  return parts.join('')
}

function split(f) {
  if (!f.value) return field(f, String, { reason: true })
  const s = f.value
  return `<span class="field" data-state="${f.state}">in ${int(s.input)} · out ${int(s.output)} · cache write ${int(s.cacheCreate)} · cache read ${int(s.cacheRead)}${s.model ? ` · model ${esc(s.model)}` : ''}</span>`
}

function eventRow(event, t) {
  const at = field(event.at, v => t.date.format(new Date(v)))
  if (event.atKind === 'record') return `<div class="event-row"><time>${at}</time><span>${esc(event.text)}</span></div>`
  return `<div class="event-row"><span>Last journal event: ${esc(event.text)}</span><span>First tool call: <time>${at}</time></span></div>`
}

function goalBlock(tk) {
  if (!tk.goal.value) return `<div class="goal">${field(tk.goal, String, { reason: true })}</div>`
  const acceptance = tk.acceptance.length ? `<ul>${tk.acceptance.map(a => `<li>${esc(a)}</li>`).join('')}</ul>` : ''
  return `<details class="detail goal"><summary>${S.goal}</summary><p>${esc(tk.goal.value)}</p>${acceptance}</details>`
}

function panel({ id, hidden, key, context = '', state, label = S.nodeState[state], body, facts }) {
  return `<section class="inspector" data-panel="${id}" ${hidden ? 'hidden' : ''} aria-label="Step detail"><div class="inspect-head"><div class="flex wrap">${icon('panel-bottom')}<h2 class="inspect-title">${S.nodeTitle[key]}</h2><span class="muted">${context}</span></div><span class="status-chip ${tone(state)}">${label}</span></div>
<div class="inspect-body" aria-live="polite"><div>${body}</div><dl class="inspect-facts">${facts}</dl></div></section>`
}

function stepPanel(tk, n, id, hidden, t) {
  const attempt = hasValue(n.attempt) ? `${esc(n.attempt.value)}${tk.attemptCeiling.value ? ` of ${esc(tk.attemptCeiling.value)}` : ''}` : field(n.attempt)
  const facts = rows([
    ['Executor', `${S.nodeRole[n.key]}${n.wrapper.value ? ` · ${esc(n.wrapper.value)}` : ''}`],
    ['Model', field(n.model), n.model],
    ['Attempt', attempt, n.attempt],
    ['Step time', elapsed(n.runningSince, n.elapsedMs, t, { reason: true }), n.elapsedMs],
    [`Tokens · ${S.tokensUnit}`, field(n.tokens, int), n.tokens],
    ['Output tokens · engine', field(n.outputTokens, int), n.outputTokens],
    ['Token split', split(n.split), n.split],
    [S.searches, field(n.searches, int, { reason: true }), n.searches],
    [`Ticket tokens · ${S.tokensUnit}`, field(tk.tokens, int, { reason: true })],
  ])
  const body = `<div class="section-label">Current activity</div><p class="activity">${field(n.activity, String, { reason: true })}</p>${detailBlock(n)}
${eventRow(n.event, t)}${goalBlock(tk)}${artifacts(n.artifacts)}`
  return panel({ id, hidden, key: n.key, context: esc(tk.title ? `${tk.id} · ${tk.title}` : tk.id), state: n.state, body, facts })
}

const answeredBy = v => (v.provider ? ` (${esc(v.provider)})` : v.fallback ? ` (internal after fallback: ${esc(v.fallback.code)})` : '')
const verdictItem = v => {
  const text = `${esc(v.name)}${answeredBy(v)}: ${esc(v.verdict)}${v.provisional ? ' (provisional)' : ''}`
  return v.fallback ? `<span title="${esc(v.fallback.row)}">${text}</span>` : text
}
const verdicts = tk => (tk.review.reviewers.value?.length ? tk.review.reviewers.value.map(verdictItem).join(' · ')
  : tk.review.reviewers.state === 'unavailable' ? field(tk.review.reviewers, String, { reason: true }) : 'none required')

function batchPanels(batch, steps, selected, t, made) {
  const [review, commit, delivery] = steps, last = batch.tickets.map(tk => tk.nodes[2])
  const perTicket = html => `<ul class="plain">${batch.tickets.map((tk, i) => `<li>${esc(tk.id)}: ${html(tk, last[i])}</li>`).join('')}</ul>`
  const closed = batch.phase === 'archived' ? eventRow({ atKind: 'record', text: batchArchived(made, batch.problems), at: batch.archivedAt }, t)
    : hasValue(batch.closedAt) && !batch.problems.archive ? eventRow({ atKind: 'record', text: 'Batch closed', at: batch.closedAt }, t) : ''
  const paths = last.map((n, i) => (n.detail.value ? `<details class="detail"><summary>${esc(batch.tickets[i].id)} · changed paths</summary><pre>${esc(n.detail.value)}</pre></details>` : '')).join('')
  return [
    panel({
      id: 'review', hidden: selected !== 'review', key: 'review', state: review.state,
      body: `<div class="section-label">Reviewers and verdicts</div>${perTicket(verdicts)}${artifacts(batch.artifacts.filter(a => ['after.json', 'reviews.json'].includes(a.name)))}`,
      facts: rows([['Executor', esc(review.who ?? S.nodeRole.review)], [`Reviews tokens · ${S.tokensUnit}`, field(batch.unattributed.reviews, int)]]),
    }),
    panel({
      id: 'commit', hidden: selected !== 'commit', key: 'commit', state: commit.state, label: esc(commit.label ?? S.nodeState[commit.state]),
      body: `<div class="section-label">Current activity</div>${perTicket((tk, n) => field(n.activity, String, { reason: true }))}${paths}${closed}${last[0] ? artifacts(last[0].artifacts) : ''}`,
      facts: rows([['Executor', S.nodeRole.commit], ['Commits', esc(commit.count ?? (batch.problems.commits ? S.unavailable : 'none'))]]),
    }),
    panel({
      id: 'delivery', hidden: selected !== 'delivery', key: 'delivery', state: delivery.state, label: esc(delivery.label ?? S.nodeState[delivery.state]),
      body: `<div class="section-label">Current activity</div><p class="activity">${known(batch.delivery) ? field(batch.delivery, String, { reason: true }) : esc(batch.delivery.reason)}</p>`,
      facts: rows([['Executor', S.nodeRole.delivery], ['Branch', field(batch.branch)]]),
    }),
  ].join('')
}

function pmBanner(batch, made) {
  const pending = batch.tickets.filter(tk => tk.pmPending), archived = batch.tickets.some(tk => tk.archivedWithoutCommit)
  if (!pending.length && !archived) return ''
  const lines = [
    ...(pending.length && batch.halt.value ? [`Halt: ${esc(batch.halt.value.reason)}`] : []),
    ...(batch.blockers.value?.length ? [`Blockers: ${batch.blockers.value.map(esc).join(', ')}`] : []),
    ...(batch.next.value ?? []).map(n => `Next: ${esc(n)}`),
    ...(batch.next.state === 'unavailable' ? [`Next: ${field(batch.next, String, { reason: true })}`] : []),
  ]
  const title = pending.length ? `${S.pmPending} · ${pending.map(tk => esc(tk.id)).join(', ')}` : batchArchived(made, batch.problems)
  return `<div class="pm-banner" role="status"><strong>${title}</strong>${pending.length && archived ? ` · ${batchArchived(made, batch.problems)}` : ''}<ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul></div>`
}

function allRuns(tk) {
  const f = tk.review.allRuns
  if (!f.value || f.value.runs < 2) return ''
  return ` · <span data-all-runs>all ${f.value.runs} settled runs ${int(f.value.tokens)}</span>`
}

const commandList = (list, exit) => `<ul class="commands">${list.map(c => `<li><code>${esc(c.command)}</code> <span class="${exit(c) === 'exit 0' ? 'ok' : 'bad'}">${esc(exit(c))}</span></li>`).join('')}</ul>`

// A9: what a reviewer checks before trusting the ticket, from the records alone.
function ticketEvidence(tk) {
  const r = tk.review, settled = key => tk.nodes.find(n => n.key === key).tokens
  const vs = (est, f) => `estimate ${est == null ? '?' : int(est)} · ${hasValue(f) ? `${f.state === 'derived' ? 'running' : 'settled'} ${int(f.value)}` : field(f, int)}`
  const estimate = r.estimate.value
    ? `<dt>Implement</dt><dd>${vs(r.estimate.value.exec, settled('exec'))}</dd><dt>Verification</dt><dd>${vs(r.estimate.value.check, settled('check'))}</dd><dt>Rework allowance</dt><dd>${int(r.estimate.value.rework ?? 0)}</dd>`
    : `<dt>Estimate</dt><dd>${field(r.estimate, String, { reason: true })}</dd>`
  const methods = r.methods ? `<dt>Method</dt><dd data-methods>${r.methods.value.map(m => `${esc(m.duty)}: ${m.id === 'none' ? 'none' : `<code>${esc(m.id)}</code>`}`).join(' · ')}</dd>` : ''
  const authorized = hasValue(tk.authorizedTokens) ? `<dt>Authorized</dt><dd>${int(tk.authorizedTokens.value)}</dd>` : ''
  const checker = r.checkerCommands.value
    ? (r.checkerCommands.value.length ? commandList(r.checkerCommands.value, c => `exit ${c.exit}`) : '<p class="muted">The checker ran no command.</p>')
    : `<p>${field(r.checkerCommands, String, { reason: true })}</p>`
  const reviewers = known(r.reviewers) ? `<dt>Reviewers</dt><dd>${verdicts(tk)}</dd>` : ''
  const commits = `<dt>Commit</dt><dd>${r.commits.length ? r.commits.map(sha => `<code>${esc(sha.slice(0, 12))}</code>`).join(', ') : r.commitProblem ? S.unavailable : 'none'}</dd>`
  return `<section class="review" data-ticket="${esc(tk.id)}"><div class="inspect-head"><div class="flex wrap">${icon('shield-check')}<h2 class="inspect-title">${esc(tk.id)}</h2>${tk.title ? `<span class="muted">${esc(tk.title)}</span>` : ''}</div><span class="muted num">ticket tokens ${field(tk.tokens, int, { reason: true })} · ${S.tokensUnit} · output ${field(tk.outputTokens, int)} · engine meter${allRuns(tk)}</span></div>
<div class="review-body"><dl class="review-facts">${estimate}${authorized}${methods}${reviewers}${commits}</dl><div><div class="section-label">Checker commands</div>${checker}</div></div></section>`
}

function reviewEvidence(batch) {
  const runs = batch.checkRuns.value ? `<p class="muted">Checker runs the hook logged, whole batch: ${batch.checkRuns.value.map(c => `${esc(c.command)} ${int(c.seen)} of ${int(c.needed)}`).join(' · ')}</p>` : ''
  const kit = known(batch.verification) ? `<div class="section-label">${S.record[batch.kitRun]}</div>${batch.verification.value ? commandList(batch.verification.value, c => (c.timedOut ? 'timed out' : `exit ${c.exit ?? 'unknown'}`)) : `<p>${field(batch.verification, String, { reason: true })}</p>`}` : ''
  return `${batch.tickets.map(ticketEvidence).join('')}<div class="evidence-batch">${runs}${kit}<p class="muted">${S.noLinks}</p></div>`
}

function more(snap, t, report) {
  const batch = snap.batch.value, a = snap.attended.value
  const panels = [
    batch && ['review', S.more.review, reviewEvidence(batch)],
    batch && ['batch', S.more.batch, batchDetails(snap, batch, t)],
    a ? ['attended', `${S.more.attended} · ${int(a.entries.length)}`, attendedList(a)] : snap.attended.unread && ['attended', S.more.attended, `<p>${field(snap.attended, String, { reason: true })}</p>`],
    snap.history.length > (batch ? 1 : 0) && ['history', `${S.more.history} · ${int(snap.history.length)}`, historyList(snap.history, batch?.runId, t, report)],
    known(snap.quota) && ['quota', S.more.quota, quotaDetail(snap, t)],
  ].filter(Boolean)
  const button = ([key, label]) => `<button class="more-button" data-more="${key}" aria-expanded="false" aria-controls="more-${key}">${icon('chevron-right')}${label}</button>`
  return `<div class="more"><div class="more-buttons">${panels.map(button).join('')}</div>${panels.map(([key, , body]) => `<section class="more-panel" id="more-${key}" data-more-panel="${key}" hidden>${body}</section>`).join('')}</div>`
}

function batchView(snap, batch, steps, waits, t) {
  const selected = focusStep(batch), made = madeOf(snap, batch), shown = made ? steps.map(s => (s.key === 'commit' ? { ...s, state: 'archived', label: S.record.archivedStep, count: S.record.ofTickets(made.n, made.of) } : s)) : steps
  const panels = batch.tickets.flatMap((tk, at) => tk.nodes.slice(0, 2).map(n => stepPanel(tk, n, `${at}.${n.key}`, selected !== `${at}.${n.key}`, t))).join('')
  return `${pmBanner(batch, made)}${canvas(batch, shown, selected, waits, t)}${panels}${batchPanels(batch, shown, selected, t, made)}`
}

const blockLabel = b => (b.note ? esc(b.note) : b.ticket ? `${esc(b.ticket)} · ${S.nodeTitle[b.step]}` : S.nodeTitle[b.step])

// One numbered block per decision; the optional fields only when given.
function decisionList(decisions) {
  const L = S.todo.decision, row = (label, value) => `<dt>${label}</dt><dd>${value}</dd>`
  const item = (d, i) => `<li class="decision"><div class="decision-title"><strong class="num">${i + 1}.</strong> ${esc(d.title)}</div><dl class="decision-facts">${[
    row(L.now, esc(d.now)), row(L.change, esc(d.change)),
    row(L.recommend, `<span class="verdict ${d.recommend}">${S.todo.answer[d.recommend]}</span> ${esc(d.reason)}`),
    d.source && row(L.source, esc(d.source)), d.ifRejected && row(L.ifRejected, esc(d.ifRejected)),
    d.files && row(L.files, d.files.map(file => `<code>${esc(file)}</code>`).join('<br>')),
    d.options && row(L.options, `<span class="chips">${d.options.map(option => `<span class="chip">${esc(option)}</span>`).join('')}</span>`),
  ].filter(Boolean).join('')}</dl></li>`
  return `<div><div class="section-label">${S.todo.decisions}</div><ol class="decisions">${decisions.map(item).join('')}</ol></div>`
}

function todoItem(todo, now, newest, t) {
  const decides = todo.kind === 'decision', area = areaOf(todo), areaName = S.todo.area[area]
  const lock = holdsWork(todo) ? `<span class="todo-lock" role="img" aria-label="${S.todo.locked}">${icon('lock')}</span>` : ''
  const meta = `<span class="todo-meta">${lock}<span class="pill">${S.todo.kind[todo.kind]}</span>${areaName === S.todo.kind[todo.kind] ? '' : `<span class="todo-area">${areaName}</span>`}${decides ? `<span class="muted">${S.todo.decisionCount(todo.decisions.length)}</span>` : ''}${todo.askedAt ? `<span class="muted">asked ${esc(t.short.format(new Date(todo.askedAt)))}</span>` : ''}</span>`
  const blocks = `<span class="todo-blocks">${holdsWork(todo) ? `${S.todo.blocks} ` : ''}${blockLabel(firstBlock(todo))}</span>`
  const step = (s, i) => `<li><span><strong class="num">${i + 1}.</strong> ${esc(s.text)}</span>${s.command ? `<span class="cmd"><code>${esc(s.command)}</code><button class="copy" data-copy aria-label="Copy command ${i + 1}">${icon('copy')}<span class="copy-label">${S.todo.copy}</span><span class="copied-label">${S.todo.copied}</span><span class="copy-failed-label">${S.todo.copyFailed}</span></button></span>` : ''}${s.expect ? `<span class="muted">${S.todo.expect}: <code>${esc(s.expect)}</code></span>` : ''}</li>`
  const raised = todo.kind === 'escalation'
  // The owner's line in the PM session closes the to-do: the owner-todo hook reads it.
  const close = decides
    ? [{ text: S.todo.answerStep, command: `todo ${todo.id}: accept` }, { text: S.todo.answerEach, command: `todo ${todo.id}: ${todo.decisions.map((d, i) => `${i + 1}=${d.recommend}`).join(' ')}` }]
    : [{ text: S.todo.tell, command: `todo ${todo.id}: done` }]
  const steps = [...(todo.steps ?? []), ...(raised ? [] : close)].map(step).join('')
  return `<div class="todo-item${now ? ' now' : ''}" data-todo-item="${todo.id}" data-area="${area}" data-newest="${newest}"><button class="todo-head" aria-expanded="false"><span class="todo-num">${todo.id}</span><span class="todo-summary">${meta}<span class="todo-title">${esc(todo.title)}</span>${blocks}</span><span class="todo-chevron">${icon('chevron-down')}</span></button>
<div class="todo-detail" hidden><div class="todo-detail-head"><span class="todo-num">${todo.id}</span><div class="todo-summary">${meta}<h3>${esc(todo.title)}</h3>${blocks}</div></div>
<div class="todo-detail-body"><div class="todo-facts"><div><div class="section-label">${S.todo.why}</div><p>${esc(todo.why)}</p></div>${holdsWork(todo) ? `<div><div class="section-label">${S.todo.blocked}</div><div class="chips">${waitingBlocks(todo).map((b, i) => `<span class="chip${i ? '' : ' now'}">${blockLabel(b)}</span>`).join('')}</div></div>` : ''}</div>
${decides ? decisionList(todo.decisions) : ''}<div><div class="section-label">${decides ? S.todo.answerLabel : S.todo.commands}</div><ol class="todo-steps">${steps}</ol></div>${todo.note ? `<div><div class="section-label">${S.todo.note}</div><p>${esc(todo.note)}</p></div>` : ''}${todo.message ? `<details class="detail"><summary>${raised ? S.todo.found : S.todo.message}</summary><pre>${esc(todo.message)}</pre></details>` : ''}</div></div></div>`
}

function todoControls(todos) {
  const areas = todos.map(areaOf), counts = [['all', todos.length], ...AREAS.map(area => [area, areas.filter(one => one === area).length])]
  const filters = counts.map(([area, n]) => `<button class="todo-filter${area === 'all' ? ' selected' : ''}" data-todo-area="${area}" aria-pressed="${area === 'all'}"${n ? '' : ' disabled'}>${S.todo.area[area]} <span class="num">${n}</span></button>`).join('')
  const orders = Object.entries(S.todo.order).map(([order, name]) => `<option value="${order}">${name}</option>`).join('')
  return `<div class="todo-controls"><div class="todo-filters" role="group" aria-label="${S.todo.areaLabel}">${filters}</div><span class="todo-sort"><select data-todo-sort aria-label="${S.todo.orderLabel}">${orders}</select>${icon('chevron-down')}</span></div>`
}

function todoPanel(snap, now, t) {
  const todos = priorityFirst(ownerTodos(snap), now), newest = newestFirst(todos), leftOut = leftOutTodos(snap)
  const unread = unreadTodos(snap).map(source => `<p>${field(source, String, { reason: true })}</p>`).join('')
    + (leftOut.length ? `<div data-todo-left-out><p>${S.todo.leftOut(leftOut.length)}</p>${listedReasons(leftOut).map(why => `<p>${esc(why)}</p>`).join('')}</div>` : '')
  const list = todos.length ? `<p class="muted todo-hint">${S.todo.hint}</p>${unread}${todos.length > 1 ? todoControls(todos) : ''}<div class="todo-list" style="--n:${todos.length}">${todos.map(todo => todoItem(todo, now.has(todo.id), newest.indexOf(todo), t)).join('')}</div>`
    : unread || `<p class="muted" data-todo-empty>${S.todo.none}</p>`
  const mode = (to, label) => `<button class="panel-button" data-todo-mode="${to}">${label}</button>`
  return `<aside class="todo" id="todo" aria-label="${S.todo.title}" data-scroll="ty" data-todo-state="${unreadTodos(snap).length ? 'unavailable' : snap.todos.state}"><div class="todo-inner"><div class="todo-top"><div class="flex">${icon('list-checks')}<h2>${S.todo.title}</h2>${todoCount(snap)}</div>
<div class="flex">${mode('full', `${icon('maximize-2')}${S.todo.expand}`)}${mode('panel', `${icon('panel-right')}${S.todo.side}`)}${mode('hidden', `${S.todo.hide}${icon('chevron-right')}`)}</div></div>
<div class="todo-body">${list}</div></div></aside>`
}

function footer(snap, t, refresh) {
  const found = snap.sources.filter(s => s.found).map(s => s.name), missing = snap.sources.filter(s => !s.found).map(s => s.name)
  const mode = refresh ? `reloads every ${int(refresh)} s` : 'static snapshot, regenerate to refresh'
  return `<footer class="footer"><span><strong>${S.collected} ${ticking('up', snap.collectedAt, t)} ${S.ago}</strong> · ${esc(t.date.format(new Date(snap.collectedAt)))} · ${esc(snap.timezone)} · ${mode}</span><span>Sources found: ${esc(found.join(', ') || 'none')} · missing: ${esc(missing.join(', ') || 'none')}</span></footer>`
}

// `refresh` (seconds) makes the page reload itself, for a file that --watch keeps rewriting. `kitChanged`: see kit-marker.mjs. `report`: see contain.mjs.
export function render(snap, { refresh = null, kitChanged = false, report } = {}) {
  const batch = snap.batch.value
  return batch ? contain(report, batch.folder, () => pageOf(snap, { refresh, kitChanged, report }), problem => pageOf({ ...snap, batch: unavailable(problem), history: withProblem(snap.history, batch.folder, problem) }, { refresh, kitChanged, report })) : pageOf(snap, { refresh, kitChanged, report })
}

// The page when nothing of the instance can be shown: it takes the reason alone.
export function unshownPage(problem, { now = new Date(), timezone = Intl.DateTimeFormat().resolvedOptions().timeZone, refresh = null, kitChanged = false }) {
  const none = unavailable(problem)
  return pageOf({
    collectedAt: now.toISOString(), timezone, project: { name: none, mode: none }, quota: notApplicable(null), milestone: notApplicable(null),
    history: [], firstScreen: { problem }, reviewYield: { rows: [], problems: [] }, attended: none, todos: none, escalations: none, batch: none, sources: [],
  }, { refresh, kitChanged })
}

// Above the panes: the to-do view and a narrow window hide the page pane.
const KIT_CHANGED = `<div class="projectline"><div class="pm-banner" role="status" data-kit-changed><strong>${S.kitChanged.what}</strong> ${S.kitChanged.next}</div></div>`

function pageOf(snap, { refresh, kitChanged, report }) {
  const t = { now: Date.parse(snap.collectedAt), clock: timeFormat(snap.timezone, 'clock'), date: timeFormat(snap.timezone, 'date'), short: timeFormat(snap.timezone, 'short') }
  const title = snap.project.name.value ? `AI.Team · ${snap.project.name.value}` : 'AI.Team dashboard'
  const batch = snap.batch.value, steps = batch ? batchSteps(batch) : []
  const waits = batch ? waiting(snap, batch, steps) : { byStep: new Map(), now: new Set() }
  const view = batch ? batchView(snap, batch, steps, waits.byStep, t) : `<div class="notice" data-batch-state="${snap.batch.state}"><h2>${S.noBatchView}</h2><p class="muted">${esc(snap.batch.reason)}</p></div>`
  return `<!doctype html>
<html lang="en"${refresh ? ` data-refresh="${Number(refresh)}"` : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${CSP}"><title>${esc(title)}</title><style>${CSS}</style><script>${TICK_SCRIPT}${CLIENT}</script></head>
<body><div class="dash" data-run="${esc(batch?.runId ?? '')}"><div class="top">${appbar(snap, t)}${projectLine(snap, t)}${kitChanged ? KIT_CHANGED : ''}</div>
<div class="panes"><div class="page" data-scroll="y"><div class="page-inner"><main class="main">${firstScreenSection(snap.firstScreen, snap.reviewYield)}${view}${more(snap, t, report)}</main>${footer(snap, t, refresh)}</div></div>${todoPanel(snap, waits.now, t)}</div></div></body></html>
`
}
