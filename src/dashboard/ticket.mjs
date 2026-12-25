// One batch ticket, derived from the batch records (spec §2.3 and default 5).
// Pure: every input is already parsed; `run` is built by collect.mjs.
import { available, derived, counting, notApplicable, timeOf, unavailable, hasValue } from './model.mjs'
import { checkerCalled } from '../router-worker/run-args.mjs'
import { answeredBy } from './external.mjs'

const WORKER = {
  succeeded: 'done', running: 'running',
  blocked: 'blocked', terminal_stop: 'blocked',
  error: 'failed', invalid_worker_result: 'failed', no_progress: 'failed', null_result: 'failed',
}
const VERIFIER = { passed: 'done', failed: 'failed', unproven: 'unproven', running: 'running' }

const LIVE_TEXT = {
  running: 'Worker at work. Its report is recorded when the engine returns.',
  checking: 'Checker at work. Its verdict is recorded when the engine returns.',
  returned: 'Finished. The outcome is recorded when the engine returns.',
}

const NOT_RUN = 'the engine did not run this ticket: one it depends on failed its check'
const CHECK_ONLY = 'no worker ran: the batch resumed work that passed its check in an earlier batch, and the engine ran the checker alone'

const lastResult = (ret, id) => (ret?.results ?? []).filter(r => r.ticket === id).at(-1) ?? null

const journalOf = (settlement, id) => settlement?.ticketRecords?.find(r => r.ticketId === id)?.journal?.events ?? []

// Calls are keyed by agentId so a replayed settlement row is counted once.
function settledCalls(settlement, id, duty) {
  const byAgent = new Map()
  for (const call of settlement?.calls ?? []) if (call.ticket === id && call.duty === duty) byAgent.set(call.agentId, call)
  return [...byAgent.values()]
}

const heldFor = afterTicket => (afterTicket?.waitsOn?.length ? 'waitsOn' : afterTicket?.ticketFiles === 'failed' ? 'files' : null)

// What each status rests on besides the records it was read from: with one of these unknown, so is the status.
const STATUS_NEEDS = { accepted: ['after', 'outcome', 'commits'], held: ['outcome', 'commits'], running: ['after'], checking: ['after'] }
const shownStatus = (status, problems) => (STATUS_NEEDS[status]?.some(fact => problems[fact]) ? 'unreadable' : status)

function statusOf({ result, afterTicket, committed, phase, exec, check }) {
  if (committed) return 'committed'
  if (result?.workerStatus === 'skipped') return 'skipped'
  // The close record has the last word: it holds a ticket that passed its own check when one it is delivered with did not.
  if (afterTicket ? afterTicket.status === 'passed' : result?.verificationStatus === 'passed') return 'accepted'
  if (heldFor(afterTicket)) return 'held'
  if (WORKER[result?.workerStatus] === 'blocked') return 'blocked'
  if (result?.verificationStatus === 'failed' || (WORKER[result?.workerStatus] === 'failed' && result.verificationStatus !== 'passed')) return 'failed'
  if (result?.verificationStatus === 'unproven') return 'unproven'
  if (afterTicket && result) return 'held'
  if (result) return result.verificationStatus === 'running' ? 'checking' : 'running'
  if (check === 'running') return 'checking'
  if (['running', 'blocked'].includes(exec)) return exec
  if (['failed', 'unproven'].includes(check)) return check
  if (check === 'done' || [exec, check].includes('unreadable')) return 'unreadable'
  return [exec, check].includes('returned') ? 'ran' : phase === 'open' ? 'unrecorded' : 'queued'
}

// Why a ticket that did not fail its own check is not committed, as the engine return and the close record give it.
function closeNoteOf(status, result, afterTicket) {
  if (status === 'skipped') return { kind: 'skipped', tickets: afterTicket?.skippedBecauseOf ?? result.skippedBecauseOf ?? [] }
  if (status !== 'held') return null
  return { kind: heldFor(afterTicket) ?? 'held', tickets: afterTicket.waitsOn ?? [] }
}

const SETTLED_WHEN = 'figure exists at settlement, after the batch closes'
const runningSrc = meter => `measure-spawn.mjs --json, agents of this ticket not settled yet ${meter.label}`

function tokensOf(calls, settlement, source, running, meter) {
  if (settlement?.problem) return unavailable(settlement.problem, source)
  if (!settlement) return Number.isFinite(running) ? derived(running, runningSrc(meter)) : counting(source, SETTLED_WHEN)
  if (!calls.length) return unavailable('no settled call for this step', source)
  return available(calls.reduce((sum, c) => sum + c.tokens, 0), source)
}

const SEARCHES_NOT_RECORDED = 'not recorded: the hook log of this batch does not count searches'
export const searchesUnrecorded = source => unavailable(SEARCHES_NOT_RECORDED, source)

function searchesOf(calls, run) {
  const source = 'settlement.json calls[].searches'
  if (run.settlement?.problem) return unavailable(run.settlement.problem, source)
  if (!run.settlement) return run.batch.hookLogsSearches === true && (!run.after || run.after.hook?.searches) ? counting(source, SETTLED_WHEN) : searchesUnrecorded(source)
  if (!calls.length) return unavailable('no settled call for this step', source)
  if (calls.some(c => !Number.isSafeInteger(c.searches))) return run.after?.hook?.searches ? unavailable('not recorded: a search in the log names no agent of a settled call', source) : searchesUnrecorded(source)
  return available(calls.reduce((sum, c) => sum + c.searches, 0), source)
}

function splitOf(calls, split, problem) {
  if (!split) return notApplicable('no session transcripts given')
  if (split.error) return unavailable(`measure-spawn could not read the transcripts: ${split.error}`)
  if (!calls.length) return unavailable(problem ?? 'no settled call to look up')
  const rows = calls.map(c => split.rows.get(c.agentId))
  if (rows.some(r => !r)) return unavailable('agent transcript not found in --transcripts')
  const sum = key => rows.reduce((acc, r) => acc + r[key], 0)
  const models = [...new Set(rows.map(r => r.model).filter(Boolean))]
  return derived({ input: sum('input'), output: sum('output'), cacheCreate: sum('cacheCreate'), cacheRead: sum('cacheRead'), model: models.join(' + ') || null },
    'measure-spawn.mjs --json, by agentId of settlement.calls')
}

// Step start/end is not recorded (journal events carry no time); the write-boundary
// log gives tool-call times per wrapper inside the batch window.
function activityOf(log, wrapper, window) {
  if (window.problem) return { at: unavailable(window.problem), elapsedMs: unavailable(window.problem) }
  const times = log.filter(l => l.agentType === wrapper && l.at >= window.from && l.at <= window.to).map(l => l.at).sort()
  const first = times[0] ?? null, last = times.at(-1) ?? null
  const source = '.claude/rw-write-boundary.log.jsonl (approx. from tool activity)'
  return {
    at: first ? derived(first, source) : unavailable('no tool call by this wrapper in the batch window'),
    elapsedMs: first && last > first ? derived(Date.parse(last) - Date.parse(first), source)
      : unavailable(first ? 'one tool-call record only; step times are not recorded' : 'step times are not recorded'),
  }
}

function eventText(events, assignmentId) {
  const own = events.filter(e => e.assignmentId === assignmentId)
  const last = own.at(-1)
  if (!last) return 'No journal event'
  if (last.type === 'close') return `Closed: ${last.outcome ?? 'outcome not recorded'}`
  if (last.type === 'start') return 'Started, not closed'
  return 'Prepared, not started'
}

// One label whether the step is open or settled: the staffing that dispatched it.
// The model the transcripts observed sits in the token split.
function modelOf(teamMode, duty, splitField) {
  const s = teamMode?.staffing?.[duty]
  if (s?.model) return available(`${s.model}${s.effort ? ` · ${s.effort}` : ''}`, `profiles/team-mode.json staffing.${duty}`)
  if (hasValue(splitField) && splitField.value.model) return derived(splitField.value.model, 'observed in transcripts')
  return unavailable('no staffing entry in profiles/team-mode.json')
}

const JOURNAL_SRC = 'settlement.json ticketRecords[].journal'
const lastEvent = (events, id, duty) => events.findLast(e => e.assignmentId?.startsWith(`${id}.${duty}.`))
const attemptIn = event => event.assignmentId.split('.').at(-1)
// A worker's close "candidate" says only that it did not report itself blocked.
const CLOSED = { exec: { blocked: 'blocked' }, check: { pass: 'done', fail: 'failed', blocked: 'unproven' } }

// The state of both engine steps, from the first of these that speaks of them: the engine's return, the step's last journal event, a settled call, the tool activity.
// `called`: the steps with a settled call, which ran whatever else is lost.
function stepStates({ result, last, live, plan, problems, unsettled, called, unlogged }) {
  if (result) return returnedStates(result)
  const stateOf = duty => {
    const event = last[duty]
    if (problems.ret ?? unsettled) return 'unreadable'
    if (event?.type === 'close') return CLOSED[duty][event.outcome] ?? 'unreadable'
    if (event?.type === 'start') return 'running'
    if (called[duty]) return 'unreadable'
    if (event || (last.exec ?? last.check)?.type === 'prepare') return 'pending'
    if (unlogged) return 'unreadable'
    return live?.windows[duty] ? (live.active && live.step === duty ? 'running' : 'returned') : 'pending'
  }
  const exec = plan.checkOnly === true ? 'notRun' : stateOf('exec')
  // The journal closes the check of a blocked worker with "fail" too: without the return it is not known whether it judged anything.
  return { exec, check: exec === 'blocked' && last.check?.outcome === 'fail' ? 'unreadable' : stateOf('check') }
}

function returnedStates(result) {
  if (result.workerStatus === 'skipped') return { exec: 'notRun', check: 'notRun' }
  const exec = result.workerStatus === 'check_only' ? 'notRun' : WORKER[result.workerStatus] ?? 'failed', state = VERIFIER[result.verificationStatus]
  // A verifier that stopped on "no candidate" ran no command: grey, not a red verdict.
  return { exec, check: exec === 'blocked' && state === 'failed' && !(result.verifier?.commandsRun ?? []).length ? 'stopped' : state ?? (checkerCalled(result) ? 'unreadable' : 'pending') }
}

function commitState(status, committed, planned, run) {
  if (committed) return 'done'
  if (run.problems.outcome || run.problems.commits) return 'unreadable'
  if (run.abandoned) return 'archived'
  if (run.problems.after) return 'unreadable'
  if (status === 'accepted' && (run.after?.holdAll || planned)) return 'waiting'
  return 'pending'
}

function focusOf(nodes) {
  const live = nodes.findIndex(n => ['running', 'failed', 'unproven', 'blocked'].includes(n.state))
  if (live >= 0) return live
  return Math.max(0, nodes.findLastIndex(n => !['pending', 'notRun', 'unreadable'].includes(n.state)))
}

function node(key, fields) {
  return { key, failures: [], unproven: [], files: notApplicable('no file list for this step'), split: notApplicable('kit step'), runningSince: notApplicable('kit step'), searches: notApplicable('kit step'), ...fields }
}

// A step of a live ticket that has not started has no calls of its own, though its wrapper served earlier tickets.
const NO_WINDOW = { from: '~', to: '' }
const SETTLE_SRC = 'settlement.json calls[] (input+cache_creation)'

// The engine records null for a call its meter did not count: a result a resumed run took from its log.
const engineOutput = (figures, source) => figures.includes(null) ? unavailable("the engine's meter did not count every call", source) : available(figures.reduce((total, n) => total + n, 0), source)

function engineStep(c, duty, wrapper, wrapperKey, outputKey) {
  const calls = settledCalls(c.run.settlement, c.id, duty)
  const split = splitOf(calls, c.run.split, c.run.settlement?.problem)
  const activity = activityOf(c.run.log, wrapper, c.live ? c.live.windows[duty] ?? NO_WINDOW : c.run.window)
  return {
    wrapper: wrapper ? available(wrapper, `batch.json args.plan[].${wrapperKey}`) : unavailable('no plan entry'),
    model: modelOf(c.run.teamMode, duty, split),
    event: { text: c.run.settlement?.problem ? 'Unavailable' : eventText(c.events, `${c.id}.${duty}.${c.result?.attempts ?? (c.last[duty] ? attemptIn(c.last[duty]) : 1)}`), at: activity.at, atKind: 'first-tool-call' },
    elapsedMs: activity.elapsedMs,
    runningSince: c.live && c[duty] === 'running' && c.run.phase === 'open' ? activity.at : notApplicable('the step is not running'),
    tokens: tokensOf(calls, c.run.settlement, SETTLE_SRC, c.running?.[duty], c.run.running),
    outputTokens: c.result ? engineOutput([c.result[outputKey]], `return.json results[].${outputKey} (engine output meter)`) : c.noResult,
    searches: searchesOf(calls, c.run),
    split,
  }
}

function execNode(c) {
  const { result } = c
  return node('exec', {
    ...engineStep(c, 'exec', c.plan.agentType, 'agentType', 'workerTokens'),
    state: c.exec,
    attempt: c.attempt,
    activity: result?.worker?.outcome ? available(result.worker.outcome, 'return.json results[].worker.outcome')
      : c.exec === 'running' ? derived(LIVE_TEXT.running, c.last.exec ? JOURNAL_SRC : c.live.source) : c.exec === 'returned' ? derived(LIVE_TEXT.returned, c.live.source)
      : c.exec === 'notRun' ? notApplicable(c.plan.checkOnly === true || result?.workerStatus === 'check_only' ? CHECK_ONLY : NOT_RUN) : unavailable(c.run.problems.ret ?? 'no worker result yet'),
    detail: result?.worker?.notes ? available(result.worker.notes, 'return.json results[].worker.notes') : unavailable(c.run.problems.ret ?? 'no worker notes'),
    files: result ? available(result.worker?.filesTouched ?? [], 'return.json results[].worker.filesTouched') : unavailable(c.run.problems.ret ?? 'no worker result yet'),
    artifacts: [c.run.artifacts.return, c.run.artifacts.batch].filter(Boolean),
  })
}

// The clauses the checker could prove neither way, each with the acceptance item it numbers and the checker's evidence line.
const unprovenOf = (verifier, acceptance) => (Array.isArray(verifier?.clauses) ? verifier.clauses : []).filter(entry => entry?.verdict === 'unproven')
  .map(entry => { const at = Number.isInteger(entry.clause) ? entry.clause : null, item = at && Array.isArray(acceptance) ? acceptance[at - 1] : null
    return `Clause ${at ?? 'not numbered'}${typeof item === 'string' ? ` (${item})` : ''}: ${typeof entry.evidence === 'string' && entry.evidence ? entry.evidence : 'no evidence given'}` })

function checkNode(c) {
  const verifier = c.result?.verifier
  const commands = (verifier?.commandsRun ?? []).map(cmd => `${cmd.command} -> exit ${cmd.exitCode}`).join('\n')
  return node('check', {
    ...engineStep(c, 'check', c.plan.verifierAgentType, 'verifierAgentType', 'verifierTokens'),
    state: c.check,
    attempt: c.check === 'unreadable' || (c.check !== 'pending' && hasValue(c.attempt)) ? c.attempt : unavailable('not dispatched'),
    activity: verifier?.summary ? available(verifier.summary, 'return.json results[].verifier.summary')
      : c.check === 'running' ? derived(LIVE_TEXT.checking, c.last.check ? JOURNAL_SRC : c.live.source) : c.check === 'returned' ? derived(LIVE_TEXT.returned, c.live.source)
      : c.check === 'notRun' ? notApplicable(NOT_RUN) : unavailable(c.run.problems.ret ?? 'no verifier result yet'),
    detail: verifier ? available(commands || 'No verification command was run.', 'return.json results[].verifier.commandsRun') : unavailable(c.run.problems.ret ?? 'no verifier result yet'),
    failures: verifier?.failures ?? [],
    unproven: unprovenOf(verifier, c.spec.acceptance ?? []),
    artifacts: [c.run.artifacts.return].filter(Boolean),
  })
}

function commitNode(c) {
  const { run, commit, afterTicket } = c
  return node('commit', {
    state: commitState(c.status, commit, c.planned, run),
    wrapper: notApplicable('kit step run by the PM (rw-batch.mjs commit)'),
    model: notApplicable('kit step, no model'),
    attempt: notApplicable('kit step'),
    activity: commit ? available(`Committed ${commit.sha.slice(0, 8)}`, 'commits.json')
      : run.abandoned ? available(run.abandoned.next, 'abandoned.json next')
      : c.commitProblem ? unavailable(c.commitProblem)
      : run.after ? available((run.after.next ?? []).join(' ') || 'No next step recorded.', 'after.json next[]')
      : c.notClosed,
    detail: afterTicket ? available(`Changed paths: ${afterTicket.changedPaths?.length ? afterTicket.changedPaths.join(', ') : 'none'}`, 'after.json tickets[].changedPaths') : c.notClosed,
    event: {
      atKind: 'record',
      text: commit ? 'Committed' : run.abandoned ? 'Batch archived' : c.commitProblem ? 'Unavailable' : run.after ? 'Batch closed' : 'No event',
      at: run.abandoned ? timeOf(run.abandoned.archivedAt, 'abandoned.json archivedAt') : run.after ? timeOf(run.after.closedAt, 'after.json closedAt') : c.notClosed,
    },
    elapsedMs: notApplicable('kit step'),
    tokens: notApplicable('kit step, no model call'), outputTokens: notApplicable('kit step, no model call'),
    artifacts: [run.artifacts.after, run.artifacts.commits, run.artifacts.abandoned].filter(Boolean),
  })
}

// Before the engine returns, the write-boundary log says which ticket's agents worked (live.mjs).
const ENDED = ['closed', 'committed', 'archived']
function liveOf(run, id, result) {
  const windows = !result && run.progress?.windows.get(id)
  if (!windows) return null
  return { active: run.progress.activeId === id && !ENDED.includes(run.phase), step: run.progress.step, windows, source: run.progress.source }
}

function context(spec, run) {
  const { id } = spec
  const result = lastResult(run.ret, id)
  const live = liveOf(run, id, result)
  const afterTicket = run.after?.tickets?.find(t => t.id === id) ?? null
  const commit = (run.commits?.commits ?? []).find(c => c.ticket === id && /^[a-f0-9]{40}$/.test(c.sha ?? '')) ?? null
  const events = journalOf(run.settlement, id)
  const plan = run.batch.args?.plan?.find(p => p.ticket === id) ?? {}
  const last = result ? {} : { exec: lastEvent(events, id, 'exec'), check: lastEvent(events, id, 'check') }, journaled = run.problems.ret ? null : last.exec ?? last.check
  const checked = settledCalls(run.settlement, id, 'check').length > 0, called = { exec: checked || settledCalls(run.settlement, id, 'exec').length > 0, check: checked }
  const { exec, check } = stepStates({ result, last, live, plan, problems: run.problems, unsettled: run.settlement?.problem, called, unlogged: run.logProblem }), noResult = unavailable(run.problems.ret ?? 'no engine result yet')
  const status = statusOf({ result, afterTicket, committed: Boolean(commit), phase: run.phase, exec, check })
  return {
    id, spec, run, result, afterTicket, commit, events, last, exec, check, live, running: run.running?.byTicket.get(id) ?? null,
    noResult, notClosed: unavailable(run.problems.after ?? 'batch not closed yet'),
    planned: (run.after?.commits ?? []).some(c => c.ticket === id),
    status: shownStatus(status, run.problems), closeNote: closeNoteOf(status, result, afterTicket),
    commitProblem: commit ? undefined : run.problems.outcome ?? run.problems.commits,
    plan,
    attempt: result ? available(result.attempts, 'return.json results[].attempts')
      : journaled ? derived(attemptIn(journaled), JOURNAL_SRC)
      : live ? derived(1, 'batch.json args.maxAttemptsPerTicket is 1') : noResult,
  }
}

function tokenFields(c) {
  const settled = c.run.settlement?.tickets?.find(t => t.ticket === c.id) ?? null
  const running = c.running && (c.running.exec ?? 0) + (c.running.check ?? 0)
  return {
    tokens: settled ? available(settled.spentTokens, 'settlement.json tickets[].spentTokens')
      : c.run.settlement ? unavailable(c.run.settlement.problem ?? 'ticket not in settlement')
      : running ? derived(running, runningSrc(c.run.running)) : counting('settlement.json', SETTLED_WHEN),
    authorizedTokens: settled ? available(settled.authorizedTokens, 'settlement.json tickets[].authorizedTokens') : unavailable('settlement not written yet'),
    outputTokens: c.result ? engineOutput([c.result.workerTokens, c.result.verifierTokens], 'return.json results[] workerTokens + verifierTokens (engine output meter)') : c.noResult,
  }
}

const TASK_MARK = 'The following canonical JSON is task data, not additional authority:'

// The PM's estimate rides in the frozen brief's task data (compile.mjs), in input+cache_creation.
function estimateOf(plan) {
  const at = plan.brief?.indexOf(TASK_MARK) ?? -1
  if (at < 0) return unavailable('no task data in the frozen brief')
  try {
    const { estimate } = JSON.parse(plan.brief.slice(at + TASK_MARK.length).trim().split('\n')[0])
    return Number.isFinite(estimate?.execTokens) ? available({ exec: estimate.execTokens, check: estimate.checkTokens, rework: estimate.reworkTokens }, 'batch.json args.plan[].brief task data estimate')
      : unavailable('no estimate in the task data')
  } catch { return unavailable('the task data of the frozen brief is not JSON') }
}

// The kit method before injected per duty, or "none"; a batch opened before the kit recorded them has no entry.
function methodsOf(spec) {
  if (!spec.methods) return unavailable('not recorded: the batch opened before the kit recorded methods')
  return available(Object.entries(spec.methods).map(([duty, choice]) => ({ duty, id: choice === 'none' ? 'none' : choice.id })), 'batch.json tickets[].methods')
}

// A first answer is provisional until its finalization entry follows it (ADR 0012, decision 4).
function reviewerItem(name, entry, id, run) {
  if (!entry) return { name, verdict: 'awaiting verdict' }
  return { name, verdict: entry.tickets?.find(t => t.id === id)?.verdict ?? entry.outcome, ...answeredBy(run.verdicts, run.claims, entry), ...(entry.provisional === true ? { provisional: true } : {}) }
}

function reviewOf(c) {
  const { run, id } = c
  const required = c.afterTicket?.review?.required ?? null
  const last = new Map(run.verdicts.map(entry => [entry.reviewer, entry]))
  const commands = c.result?.verifier?.commandsRun
  const total = run.totals.problem ? null : run.totals.get(id)
  return {
    estimate: estimateOf(c.plan),
    methods: methodsOf(c.spec),
    checkerCommands: commands ? available(commands.map(cmd => ({ command: cmd.command, exit: cmd.exitCode })), 'return.json results[].verifier.commandsRun') : unavailable(c.run.problems.ret ?? 'no verifier result yet'),
    reviewers: !run.after ? c.notClosed : !required ? notApplicable('no reviewer trigger recorded for this ticket')
      : run.problems.reviews ? unavailable(run.problems.reviews)
      : available(required.map(name => reviewerItem(name, last.get(name), id, run)), 'after.json tickets[].review.required, reviews.json entries[]'),
    commits: (run.commits?.commits ?? []).filter(cm => cm.ticket === id && /^[a-f0-9]{40}$/.test(cm.sha ?? '')).map(cm => cm.sha), commitProblem: c.commitProblem,
    allRuns: total ? derived(total, 'settlement.json tickets[].spentTokens over every settled batch, one per runId') : unavailable(run.totals.problem ?? 'no settled run of this ticket yet'),
  }
}

export function deriveTicket(spec, run) {
  const c = context(spec, run)
  const nodes = [execNode(c), checkNode(c), commitNode(c)]
  const redispatched = (c.result?.priorAttempts ?? []).length > 0 || c.events.some(e => e.type === 'prepare' && e.continuationOf)
  const suggested = Boolean(c.result?.needsFixRetest) || (run.ret?.fixRetestQueue ?? []).some(q => q.ticket === c.id)
  const limit = run.batch.limits?.attemptsPerTicket
  return {
    id: c.id,
    title: spec.title,
    goal: spec.goal ? available(spec.goal, 'batch.json tickets[].goal') : unavailable('no goal in the batch record'),
    acceptance: spec.acceptance ?? [],
    status: c.status,
    closeNote: c.closeNote,
    pmPending: Boolean(run.ret?.haltRequiresAcknowledgement) && (['blocked', 'failed', 'unproven'].includes(c.status) || c.closeNote?.kind === 'held'),
    archivedWithoutCommit: Boolean(run.abandoned) && !c.commit,
    attempt: c.attempt,
    attemptCeiling: limit ? available(limit, 'batch.json limits.attemptsPerTicket') : unavailable('no attempt limit recorded'),
    ...tokenFields(c),
    rework: redispatched ? 'redispatched' : suggested ? 'suggested' : 'none',
    review: reviewOf(c),
    nodes,
    focusNode: focusOf(nodes),
  }
}
