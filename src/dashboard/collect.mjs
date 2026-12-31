// Read-only collector: instance root -> dashboard snapshot (shape in model.mjs).
// It never writes; every missing source becomes an explicit Field state.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { RECORDS, BATCH_FILE, ARCHIVE } from '../router-worker/batch-files.mjs'
import { LOG_FILE } from '../router-worker/write-boundary.mjs'
import { available, derived, counting, isTime, notApplicable, timeOf, unavailable, hasValue, UNSETTLED } from './model.mjs'
import { factsOf, kitRunOf } from './batch-facts.mjs'
import { contain, unshownBatch, withProblem } from './contain.mjs'
import { deriveTicket, searchesUnrecorded } from './ticket.mjs'
import { roundsFromLog, liveProgress, runningTokens } from './live.mjs'
import { readQuota, QUOTA_FILE } from './quota.mjs'
import { readTodos, readRecord, TODO_FILE } from './todo.mjs'
import { escalationTodos } from './escalated.mjs'
import { readArchive, trusted } from '../router-worker/measures.mjs'
import { intact } from '../router-worker/batch-record.mjs'
import { linesByKind } from '../router-worker/review-periodic.mjs'
import { decisionsOf, DECISIONS_FILE } from '../router-worker/scan-decisions.mjs'
import { openConcerns, CONCERNS_FILE } from '../router-worker/amber-concerns.mjs'
import { batchStatus, readOpenBatch } from '../router-worker/batch-status.mjs'
import { METER_BYTES } from '../router-worker/settlement.mjs'
import { deliveryOf as deliveryRecord, DELIVERY_FILE, STATES } from '../router-worker/batch-deliver.mjs'
import { FINDINGS_FILE, readFindings } from '../findings/record.mjs'
import { firstScreen } from './first-screen.mjs'
import { externalOfBatch } from './external.mjs'
import { yieldRows, reviewsInParts } from './review-yield.mjs'
import { firstScreenSection } from './render-first-screen.mjs'
import { reviewYieldBlock } from './render-review-yield.mjs'

const MODE_FILE = 'profiles/team-mode.json'
const PROJECT_FILE = 'profiles/project.md'
const LIFECYCLE_FILE = 'agents/lifecycle.md'
const MEASURE_SPAWN = fileURLToPath(new URL('../../scripts/measure-spawn.mjs', import.meta.url))
const SETTLED_WHEN = 'figure exists at settlement, after the batch closes'
const ARTIFACTS = ['batch.json', 'return.json', 'after.json', 'settlement.json', 'commits.json', 'commit.json', 'reviews.json', 'abandoned.json']

// Only first and last tool-call times are read, so a replayed line changes nothing.
function readLog(inst, rel) {
  const path = join(inst, rel)
  if (!existsSync(path)) return { lines: [] }
  return readOr(() => ({ lines: jsonLines(readFileSync(path, 'utf8')) }), rel)
}
function jsonLines(text) {
  return text.split('\n').filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)] } catch { return [] }
  })
}

// A folder that has neither a batch record nor the name of a run is no batch.
const isBatchFolder = (archive, name) => Boolean(openedInName(name)) || ARTIFACTS.some(file => existsSync(join(archive, name, file)))

// The open batch lives at the root under rw-batch*.json; archived ones under batches/<runId>/.
// "Latest" is by closedAt (fallback openedAt, then placeOf), never by file mtime.
function batchLocations(inst) {
  const archive = join(inst, ARCHIVE)
  const archived = existsSync(archive)
    ? readdirSync(archive, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.') && isBatchFolder(archive, d.name)).map(d => ({
      kind: 'archived', runId: d.name, dir: join(ARCHIVE, d.name), file: name => join(ARCHIVE, d.name, name),
    }))
    : []
  const open = existsSync(join(inst, BATCH_FILE))
    ? [{ kind: 'open', dir: '.', file: name => (name === 'abandoned.json' ? null : RECORDS[name]) }]
    : []
  return { open, archived }
}

// A record that cannot be read is a problem of its one figure, never of the page.
function readOr(read, file) {
  try { return read() } catch (error) { return { problem: `${file} is not readable: ${error.message}` } }
}

const recordsOrNone = list => list === undefined || (Array.isArray(list) && list.every(entry => entry !== null && typeof entry === 'object'))

function checkedSettlement(settlement) {
  for (const key of ['tickets', 'calls', 'ticketRecords']) if (!recordsOrNone(settlement[key])) throw new Error(`${key} is not a list of records`)
  if (!(settlement.ticketRecords ?? []).every(entry => recordsOrNone(entry.journal?.events))) throw new Error('journal.events is not a list of records')
  return settlement
}

function parsedRecord(text) {
  const record = JSON.parse(text)
  if (record === null || typeof record !== 'object' || Array.isArray(record)) throw new Error('not a JSON object')
  return record
}

// The team mode and every batch record are read here: { rel, data }, data null when it is absent; one that cannot be read has a problem and no data.
function readRecordAt(inst, rel, checked = record => record) {
  const path = rel && join(inst, rel)
  return { rel, data: null, ...(path && existsSync(path) ? readOr(() => ({ data: checked(parsedRecord(readFileSync(path, 'utf8'))) }), rel) : {}) }
}
const readRecordOf = (inst, loc, name) => readRecordAt(inst, loc.file(name) ?? null, name === 'settlement.json' ? checkedSettlement : undefined)
const present = record => Boolean(record.data || record.problem)
const settlementOf = record => (record.problem ? { problem: record.problem } : record.data)

function readBatch(inst, loc) {
  const rec = Object.fromEntries(ARTIFACTS.map(name => [name, readRecordOf(inst, loc, name)]))
  // A close that died leaves its claim in after.json (batch-close.mjs): the batch has no close record yet.
  if (rec['after.json'].data?.stage === 'batch-closing') rec['after.json'].data = null
  rec.open = loc.kind === 'open'
  rec.folder = rec.open ? BATCH_FILE : loc.dir
  rec.externalPath = loc.file('external.json')
  const runIds = [rec['batch.json'].data?.runId, loc.runId].filter(runId => typeof runId === 'string'), { rel, data: settled } = rec['settlement.json']
  if (settled?.runId !== undefined && runIds.length && !runIds.includes(settled?.runId)) rec['settlement.json'] = { rel, data: null, problem: `${rel} gives the run id of another batch` }
  rec.runId = runIds[0] ?? BATCH_FILE
  return rec
}

// The kit ends a run id with the time it opened the batch, in base 36 (batch.mjs).
function openedInName(runId) {
  const at = /^rw-[a-f0-9]+-L\d+-([a-z0-9]{8})$/.exec(runId)?.[1]
  return at && new Date(parseInt(at, 36)).toISOString()
}
const firstTime = (...values) => values.find(isTime)
// Where a batch whose own times cannot be read stands among the others; the open batch is the latest.
const placeOf = rec => rec.open ? '9999' : openedInName(rec.runId) ?? firstTime(rec['abandoned.json'].data?.archivedAt, rec['commit.json'].data?.committedAt, rec['settlement.json'].data?.settledAt) ?? ''
const stamp = rec => firstTime(rec['after.json'].data?.closedAt, rec['batch.json'].data?.openedAt) ?? placeOf(rec)
// A batch with no time to place it by, or one that gives another's run id, may be a later one than the batch shown.
const unplaced = (recs, shown) => recs.filter(rec => !stamp(rec) || (rec.claims && stamp(rec) > stamp(shown))).map(rec => rec['batch.json'].problem ?? rec['after.json'].problem).find(Boolean)

const sameRecords = (a, b) => ARTIFACTS.every(name => !a[name].problem && isDeepStrictEqual(a[name].data, b[name].data))
// A folder whose run id names another folder is a whole copy of it, and left out, or its batch.json is wrong. Neither may take that batch's place.
function ownRun(rec, named) {
  const { rel, data } = rec['batch.json']
  if (!data) return [{ ...rec, 'batch.json': { rel, data, problem: rec['batch.json'].problem ?? `${rel} is missing` } }]
  if (!named || named === rec) return [rec]
  if (sameRecords(rec, named)) return []
  return [claiming(rec, named)]
}
const claiming = (rec, named) => ({ ...rec, runId: basename(rec.folder), claims: true, 'batch.json': { rel: rec['batch.json'].rel, data: null, problem: `${rec['batch.json'].rel} gives the run id of ${named.folder}` } })
// The kit copies the root's records into the archive before it removes them, so the same batch.json in both is one batch.
function openRun(rec, recs) {
  const { data } = rec['batch.json'], named = data && recs.find(other => other.folder === folderOf(rec.runId) && other['batch.json'].data)
  return named && !isDeepStrictEqual(data, named['batch.json'].data) ? claiming(rec, named) : rec
}

function archivedBatches(recs) {
  const byFolder = new Map(recs.map(rec => [rec.folder, rec]))
  return recs.flatMap(rec => ownRun(rec, byFolder.get(folderOf(rec.runId))))
    .sort((a, b) => stamp(a).localeCompare(stamp(b)))
}

// The settlement's own figures give its problem.
const unreadOf = rec => ARTIFACTS.filter(name => name !== 'settlement.json' && rec[name].problem).map(name => rec[name].problem)

const untimedOf = rec => {
  const { rel, data } = rec['batch.json'], { reason } = timeOf(data?.openedAt, `${rel} openedAt`)
  return data?.openedAt !== undefined && reason ? [reason] : []
}

// A batch settled with settle --not-metered has a settlement but no figure in it.
const settledFigure = (value, source, problem = 'not metered') => (Number.isFinite(value) ? available(value, source) : unavailable(problem, source))

const folderOf = runId => `${ARCHIVE}/${runId}`

// What rw-batch.mjs status reads of each batch from its sealed records, by runId. The archived run wins over the records a close leaves in the root.
function statusesOf(inst, report) {
  const runs = [readOpenBatch(inst), ...readArchive(inst)].filter(Boolean)
  return new Map(runs.map(run => [run.runId, contain(report, run.open ? BATCH_FILE : folderOf(run.runId), () => batchStatus(run), problem => ({ problem }))]))
}
const statusOf = (statuses, runId) => statuses.problem ? statuses : statuses.get(runId) ?? { problem: 'rw-batch.mjs status finds no sealed batch of this run' }

// Every batch of the instance, oldest first, one per runId, so a halted one stays visible after the next opens.
function historyOf(recs, statuses, leftOut, report) {
  const byRun = new Map(recs.map(rec => [rec.runId, rec])), stamp = rec => firstTime(rec['batch.json'].data?.openedAt, rec['after.json'].data?.closedAt) ?? placeOf(rec)
  return [...byRun.values()].sort((a, b) => stamp(a).localeCompare(stamp(b))).map(rec => {
    const { runId, folder } = rec, unread = [...unreadOf(rec), ...untimedOf(rec), ...(leftOut.has(folder) ? [leftOut.get(folder)] : [])]
    return contain(report, folder, () => ({ ...listedBatch(rec, statuses), unread }), problem => unshownBatch({ runId, folder, unread }, problem))
  })
}

function listedBatch(rec, statuses) {
  const batch = rec['batch.json'].data, ret = rec['return.json'].data, after = rec['after.json'].data, s = settlementOf(rec['settlement.json'])
  const { phase, made, problems } = factsOf(rec)
  const halt = ret?.haltReason && ret.haltReason !== 'count-complete' ? ret.haltReason.split(':')[0] : null
  return {
    runId: rec.runId, folder: rec.folder, phase, openedAt: isTime(batch?.openedAt) ? batch.openedAt : null, halt, haltProblem: problems.ret,
    tickets: batch ? (batch.tickets ?? []).length : null,
    passed: after ? after.tickets.filter(t => t.status === 'passed').length : null,
    commits: problems.commits ? null : made.length,
    tokens: s ? settledFigure(s.run?.totalTokens, `${rec['settlement.json'].rel} run.totalTokens`, s.problem) : counting('settlement.json', 'not settled yet'),
    status: statusOf(statuses, rec.runId),
  }
}

// Settled tokens per ticket over every batch it ran in, one figure per runId.
function ticketTotals(settlements) {
  const byRun = new Map(settlements.filter(s => s.runId).map(s => [s.runId, s]))
  const totals = new Map()
  for (const s of byRun.values()) for (const t of s.tickets ?? []) {
    if (!Number.isFinite(t.spentTokens)) continue
    const prev = totals.get(t.ticket) ?? { tokens: 0, runs: 0 }
    totals.set(t.ticket, { tokens: prev.tokens + t.spentTokens, runs: prev.runs + 1 })
  }
  return totals
}

function artifactsOf(inst, rec) {
  const after = rec['after.json'].data
  const version = { 'return.json': after?.returnDigest ?? null }
  return Object.fromEntries(ARTIFACTS.map(name => {
    const { rel, data } = rec[name], there = present(rec[name])
    const key = name.replace('.json', '')
    return [key, rel && {
      name, path: rel, available: there,
      href: there ? pathToFileURL(join(inst, rel)).href : null,
      version: data ? (data.digest ?? version[name] ?? null) : null,
    }]
  }))
}

function haltTicket(ret) {
  const iter = Number(/at iter (\d+)/.exec(ret.haltReason ?? '')?.[1])
  return ret.results?.find(r => r.iter === iter)?.ticket ?? ret.results?.at(-1)?.ticket ?? null
}

function readSplit(transcripts) {
  if (!transcripts) return null
  try {
    const out = JSON.parse(execFileSync(process.execPath, [MEASURE_SPAWN, transcripts, '--json'], { encoding: 'utf8', maxBuffer: METER_BYTES, stdio: ['ignore', 'pipe', 'pipe'] }))
    return { rows: new Map(out.subagents.map(r => [r.agentId, r])), session: out.session?.harnessEq ?? null }
  } catch (error) {
    return { error: (error.stderr || error.message || String(error)).trim().split('\n')[0] }
  }
}

// The kit's own reader: a line that was changed, torn or is another batch's leaves no state to show.
function readDelivery(inst, runId) {
  const rel = `${folderOf(runId)}/${DELIVERY_FILE}`, { lines, last, broken } = deliveryRecord(inst, runId)
  if (!broken && (!last || STATES.includes(last.state))) return { rel, last }
  return { rel, last: null, problem: `${rel} is not readable: ${lines.length ? 'a line is torn, was changed or is not of this batch' : 'the file cannot be opened'}` }
}

// The last step deliver recorded for the batch's commits (batch-reference.md, "Delivery after settle").
function deliveryOf(log, commits, problem) {
  if (problem) return unavailable(problem)
  if (log.problem) return unavailable(log.problem)
  if (!commits?.commits?.length) return notApplicable('no commit to deliver')
  const { last, rel } = log
  return last ? available(`${last.state}${last.ref ? ` · ${last.ref}` : ''}`, rel) : unavailable('no delivery recorded yet: rw-batch.mjs deliver')
}

function collectBatch(inst, rec, ctx) {
  const batch = rec['batch.json'].data, ret = rec['return.json'].data, after = rec['after.json'].data
  const settlement = settlementOf(rec['settlement.json']), abandoned = rec['abandoned.json'].data
  const { phase, list, problems, end, next } = factsOf(rec)
  const notClosed = unavailable(problems.after ?? 'batch not closed yet'), noResult = unavailable(problems.ret ?? 'no engine result yet')
  const closed = after?.closedAt !== undefined ? timeOf(after.closedAt, 'after.json closedAt') : notClosed, deliveryLog = readDelivery(inst, rec.runId)
  // The tool log is read from the opening to the end, so without either time it tells as little as an unreadable one.
  const opened = timeOf(batch.openedAt, 'batch.json openedAt'), logProblem = ctx.logProblem ?? opened.reason ?? end.problem
  // Without a readable end, neither the clocks nor the tool calls up to it can be told.
  const stopped = opened.reason ?? end.problem ?? (end.at ? undefined : problems.ret)
  const window = { from: batch.openedAt, to: end.at ?? ctx.now.toISOString(), problem: end.problem }
  const external = externalOfBatch(inst, { batch, settlement, path: rec.externalPath })
  const artifacts = artifactsOf(inst, rec)
  const plan = batch.args?.plan ?? [], maxAttempts = batch.args?.maxAttemptsPerTicket ?? 1
  const rounds = ret || problems.ret || logProblem ? null : roundsFromLog(ctx.log, plan, window)
  const progress = rounds && liveProgress(rounds, plan, maxAttempts)
  const measured = settlement || end.problem || opened.reason ? null : runningTokens(ctx.split, batch, window)
  const running = measured && { ...measured, label: phase === 'open' ? '(running, approx.)' : UNSETTLED }
  const run = {
    batch, ret, after, settlement, abandoned, commits: list, phase, progress, running, problems,
    verdicts: rec['reviews.json'].data?.entries ?? [], claims: external.claims, totals: ctx.totals,
    teamMode: ctx.teamMode, log: ctx.log, logProblem, split: ctx.split, window: { ...window, problem: end.problem ?? logProblem }, artifacts,
  }
  const tickets = (batch.tickets ?? []).map(spec => deriveTicket(spec, run))
  const guardCalls = new Map((settlement?.calls ?? []).filter(c => c.ticket === null).map(c => [c.agentId, c]))
  const settledOr = (value, source) => (settlement ? settledFigure(value, source, settlement.problem) : counting('settlement.json', SETTLED_WHEN))
  const waitingMs = problems.ret ? noResult : !ret?.haltRequiresAcknowledgement ? notApplicable('no halt waits for the PM')
    : abandoned ? unavailable('batch archived; no record says when the halt was acknowledged')
    : problems.outcome ? unavailable(problems.outcome)
    : hasValue(closed) ? derived(ctx.now - Date.parse(closed.value), 'now - after.json closedAt')
    : closed
  const activeTicketId = ret ? haltTicket(ret) : progress?.activeId ?? null
  return {
    runId: batch.runId, folder: rec.folder,
    phase,
    branch: batch.branch ? available(batch.branch, 'batch.json branch') : unavailable('no branch recorded'),
    openedAt: opened,
    closedAt: closed,
    delivery: deliveryOf(deliveryLog, run.commits, problems.commits),
    archivedAt: abandoned ? timeOf(abandoned.archivedAt, 'abandoned.json archivedAt') : problems.archive ? unavailable(problems.archive) : notApplicable('not archived without commit'),
    roundCurrent: ret ? available(ret.itersRun, 'return.json itersRun')
      : problems.ret ? noResult
      : logProblem ? unavailable(logProblem)
      : !rounds.length ? derived(1, 'no worker call logged yet: the engine is on round 1 at most')
      : derived(Math.min(Math.ceil(rounds.length / maxAttempts), plan.length || Infinity), `worker runs in ${LOG_FILE} (approx. from tool activity)`),
    roundIsLowerBound: Boolean(rounds?.length) && (maxAttempts > 1 || rounds.at(-1).unsure === true),
    roundCeiling: Number.isInteger(batch.args?.rounds) ? available(batch.args.rounds, 'batch.json args.rounds') : unavailable('no round count in batch.json args'),
    ticketTotal: available(tickets.length, 'batch.json tickets[]'),
    acceptedCount: after ? available(after.tickets.filter(t => t.status === 'passed').length, 'after.json tickets[].status == passed')
      : problems.after ? notClosed
      : ret ? derived(ret.results.filter(r => r.verificationStatus === 'passed').length, 'return.json results[].verificationStatus') : noResult,
    tokens: settlement ? settledFigure(settlement.run?.totalTokens, 'settlement.json run.totalTokens (input+cache_creation)', settlement.problem)
      : running ? derived(running.total, `measure-spawn.mjs --json: ${running.agents} agent(s) of this batch not settled yet ${running.label}`)
      : counting('settlement.json', SETTLED_WHEN),
    outputTokens: ret?.budgetStatus?.unmeasured || settlement?.run?.wholeOutput ? wholeOutput(settlement?.run?.wholeOutput)
      : ret?.budgetStatus ? available(ret.budgetStatus.loopSpent, 'return.json budgetStatus.loopSpent (engine output meter)')
      : problems.ret ? noResult : counting('return.json', 'the engine keeps its output meter in the Claude Code session until it returns'),
    outputIsLowerBound: Number.isFinite(settlement?.run?.wholeOutput?.measuredTokens),
    outputCeiling: outputCeiling(batch, ret),
    mainSession: settlement ? settledFigure(settlement.mainSessionTokens, 'settlement.json mainSessionTokens: the whole PM session up to settlement', settlement.problem)
      : Number.isFinite(ctx.split?.session) ? derived(ctx.split.session, 'measure-spawn.mjs --json main session file: the whole PM session so far (approx.)')
      : counting('settlement.json', SETTLED_WHEN),
    unattributed: {
      guardian: settledOr(guardCalls.size ? [...guardCalls.values()].reduce((sum, c) => sum + c.tokens, 0) : null, 'settlement.json calls[] with ticket null'),
      reviews: settledOr(settlement?.reviewCost, 'settlement.json reviewCost'),
    },
    external: { setting: external.setting, usage: external.usage },
    runElapsedMs: stopped ? unavailable(stopped)
      : end.at ? derived(Date.parse(end.at) - Date.parse(batch.openedAt), `${end.from} - batch.json openedAt`)
      : derived(ctx.now - Date.parse(batch.openedAt), 'now - batch.json openedAt (still open)'),
    runSince: end.at ? notApplicable('the batch has ended') : stopped ? unavailable(stopped) : available(batch.openedAt, 'batch.json openedAt'),
    waitingMs,
    waitingSince: hasValue(waitingMs) ? closed : notApplicable('no wait is counted'),
    halt: ret ? available({ reason: ret.haltReason, requiresAck: Boolean(ret.haltRequiresAcknowledgement) }, 'return.json haltReason') : noResult,
    blockers: after ? available(after.account?.blockers ?? [], 'after.json account.blockers') : notClosed,
    next: next.problem ? unavailable(next.problem) : next.lines ? available(next.lines, next.from) : notApplicable('no record gives a next step yet'),
    verification: Array.isArray(after?.verification?.commands) && after.verification.commands.length
      ? available(after.verification.commands.map(c => ({ command: c.command, exit: (c.again ?? c).exit, timedOut: Boolean((c.again ?? c).timedOut) })), 'after.json verification.commands (the kit, on the tree it commits)')
      : after ? notApplicable(after.verification?.reason ?? 'the kit ran no verification for this batch') : notClosed,
    checkRuns: after?.checkRuns ? available(after.checkRuns.commands, 'after.json checkRuns (whole batch: the log does not say which ticket a run was for)')
      : problems.after ? notClosed : notApplicable('no checker run count in after.json'),
    searches: Array.isArray(after?.hook?.searches) ? available(after.hook.searches.reduce((sum, s) => sum + s.count, 0), 'after.json hook.searches[].count')
      : batch.hookLogsSearches === true && !after ? notClosed : searchesUnrecorded('after.json hook.searches'),
    kitRun: kitRunOf(statusOf(ctx.statuses, rec.runId), unreadOf(rec)),
    guardian: ret?.guardian ? available({ verdict: ret.guardian.verdict, findings: problems.after ? null : (after?.findings ?? []).map(f => f.code) }, 'return.json guardian.verdict, after.json findings[].code')
      : unavailable(problems.ret ?? 'no guardian result yet'),
    activeTicketId,
    activeKind: activeTicketId ? (phase === 'open' ? 'running' : 'last-executed') : null,
    tickets,
    problems: { ...problems, delivery: deliveryLog.problem }, latestProblem: ctx.latestProblem,
    artifacts: Object.values(artifacts).filter(a => a?.available),
  }
}

// The engine's meter missed calls of this run, so its loopSpent is a lower bound: the figure the settlement judged stands for it.
const wholeOutput = judged => Number.isFinite(judged?.spentTokens) ? available(judged.spentTokens, 'settlement.json run.wholeOutput.spentTokens (transcripts)')
  : Number.isFinite(judged?.measuredTokens) ? available(judged.measuredTokens, 'settlement.json run.wholeOutput.measuredTokens (transcripts, not every agent read whole)')
  : unavailable("the engine's meter did not count every call of this run; settlement.json holds no whole output", 'return.json budgetStatus.unmeasured')

// The 80% stop line is the engine's Q5 gate; older batch records carry only the ceiling.
function outputCeiling(batch, ret) {
  if (Number.isFinite(batch.ceiling?.outputTokens)) return available({ ceiling: batch.ceiling.outputTokens, stopLine: batch.ceiling.stopLine }, 'batch.json ceiling')
  const ceiling = ret?.budgetStatus?.ceiling
  return Number.isFinite(ceiling) ? derived({ ceiling, stopLine: Math.floor(ceiling * 0.8) }, 'return.json budgetStatus.ceiling, stop line at 80%') : unavailable('no output ceiling recorded')
}

const settlementsOf = recs => recs.map(rec => settlementOf(rec['settlement.json'])).filter(Boolean)

// Settled totals over every batch of the instance, one per runId, so a copied
// or replayed batch folder is not counted twice.
function instanceTokens(settlements) {
  const unread = settlements.find(s => s.problem)
  if (unread) return unavailable(unread.problem)
  const byRun = new Map()
  for (const s of settlements) if (s.runId && Number.isFinite(s.run?.totalTokens)) byRun.set(s.runId, s.run.totalTokens)
  if (!byRun.size) return unavailable('no settled batch in this instance')
  return derived([...byRun.values()].reduce((a, b) => a + b, 0), `settlement.json run.totalTokens over ${byRun.size} batch(es), one per runId (input+cache_creation)`)
}

const textOf = (value, key) => (typeof value === 'string' ? available(value, `${MODE_FILE} ${key}`) : unavailable(`${MODE_FILE}: ${key} is not text`))

const NO_TEAM = 'no Router/Worker team installed'
function checkedMode(record) {
  // team-mode.mjs takes a file without the field for no live Router/Worker team.
  if (Object.hasOwn(record, 'mode') && typeof record.mode !== 'string') throw new Error('mode is not text')
  return record
}
function modeField(mode, status) {
  return status && typeof status !== 'string' ? textOf(status, 'status') : available(`${mode}${status ? ` · ${status}` : ''}`, `${MODE_FILE} mode, status`)
}

function projectName(inst, teamMode) {
  const spec = teamMode?.spec?.project
  if (spec?.name) return { name: textOf(spec.name, 'spec.project.name'), slug: available(spec.slug ?? null, `${MODE_FILE} spec.project.slug`) }
  const { text, problem } = existsSync(join(inst, PROJECT_FILE)) ? readOr(() => ({ text: readFileSync(join(inst, PROJECT_FILE), 'utf8') }), PROJECT_FILE) : { text: '' }
  if (problem) return { name: unavailable(problem), slug: unavailable(problem) }
  const field = key => [...text.matchAll(/^\s+(\w+):\s*"?([^"\n]+?)"?\s*$/gm)].find(m => m[1] === key)?.[2] ?? null
  const name = field('name'), slug = field('slug')
  return {
    name: name ? available(name, `${PROJECT_FILE} project.name`) : unavailable(`no project name in ${PROJECT_FILE}`),
    slug: slug ? available(slug, `${PROJECT_FILE} project.slug`) : unavailable(`no project slug in ${PROJECT_FILE}`),
  }
}

// A batch's entries are the `## [NNN]` lines right under its `### BATCH` header, as reconcile-run.mjs writes and reads
// them. The `## [NNN]` entries after that run are work the PM did attended, outside any batch.
function attendedWork(inst) {
  const path = join(inst, LIFECYCLE_FILE)
  if (!existsSync(path)) return unavailable(`no ${LIFECYCLE_FILE} in this instance`)
  const read = readOr(() => ({ text: readFileSync(path, 'utf8') }), LIFECYCLE_FILE)
  if (read.problem) return { ...unavailable(read.problem), unread: true }
  const lines = read.text.split('\n'), last = lines.findLastIndex(line => line.startsWith('### BATCH '))
  let start = last + 1
  if (last !== -1) while (lines[start]?.startsWith('## [')) start++
  const entries = []
  for (const line of lines.slice(start)) {
    const head = /^## \[(\d+)\]\s*(.*?)\s*$/.exec(line), item = /^- (Ticket|Status):\s*(.*?)\s*$/.exec(line)
    if (head) entries.push({ number: head[1], title: head[2], ticket: null, status: null })
    else if (item && entries.length) entries.at(-1)[item[1].toLowerCase()] = item[2]
  }
  return derived({ afterBatch: last !== -1, entries }, `${LIFECYCLE_FILE}: ## [NNN] entries after the last ### BATCH header`)
}

const drawnReviews = (runs, lines, decided) => reviewYieldBlock({ rows: yieldRows({ runs, lines, decided }), inParts: reviewsInParts(lines), problems: [] })

// One archived run's reviews; none for a run without any, and for a smoke, which tests the kit.
function reviewedRun(inst, archived, report) {
  const file = `${folderOf(archived.runId)}/reviews.json`
  if (!existsSync(join(inst, file))) return []
  return contain(report, folderOf(archived.runId), () => {
    const run = trusted(archived), { data: kept } = readRecordOf(inst, { file: name => `${folderOf(archived.runId)}/${name}` }, 'reviews.json')
    if (run.kind === 'smoke') return []
    if (run.kind !== 'business') return [{ problem: `${folderOf(archived.runId)}/batch.json` }]
    const sealed = kept?.runId === archived.runId && kept.entries.every(entry => intact(entry, 'review-verdict') && entry.runId === archived.runId)
    const settlement = run.damaged.includes('settlement.json') ? [{ problem: `${folderOf(archived.runId)}/settlement.json` }] : []
    const reviews = { entries: kept?.entries, settlement: run.settlement }
    if (sealed) drawnReviews([reviews], [], null)
    return [sealed ? reviews : { problem: file }, ...settlement]
  }, () => [{ problem: file }])
}

function readReviewYield(inst, report) {
  let decided = null, concerns = null
  try { decided = decisionsOf(inst) } catch { /* named in problems */ }
  try { concerns = openConcerns(inst).map(({ runId, ticket, reviewer, finding }) => ({ runId, ticket, reviewer, finding })) } catch { /* named in problems */ }
  const runs = readArchive(inst).flatMap(run => reviewedRun(inst, run, report))
  const lines = []
  // Each line is tried against a time that sorts, so the file that holds a bad one is named; then all together, as the table takes them.
  const between = linesByKind(inst).map(found => (found.problem ? found : contain(report, found.file, () => { for (const line of found.lines) drawnReviews([], [{ ...line, at: '' }, line], decided); drawnReviews([], [...lines, ...found.lines], decided); lines.push(...found.lines); return found }, problem => ({ file: found.file, problem }))))
  return {
    rows: yieldRows({ runs: runs.filter(run => !run.problem), lines, decided }),
    inParts: reviewsInParts(lines),
    problems: [...runs.filter(run => run.problem).map(run => run.problem), ...between.filter(found => found.problem).map(found => found.file), ...(decided ? [] : [DECISIONS_FILE]), ...(concerns ? [] : [CONCERNS_FILE])],
    concerns: concerns ?? [],
  }
}

// The archived runs whose figures can be drawn, and by folder why each other run is left out of them.
function figuredRuns(inst, report) {
  const leftOut = new Map(), none = { items: [] }
  const runs = readArchive(inst).filter(run => contain(report, folderOf(run.runId), () => firstScreenSection(firstScreen({ archive: [run], findings: none, todos: none }), { rows: [], problems: [] }), problem => { leftOut.set(folderOf(run.runId), problem); return '' }))
  return { runs, leftOut }
}

// A run left out is more likely one that failed, so figures without it would read better than the truth.
// An archive whose only batches cannot be read is not one without a business run.
function readFirstScreen(archived, leftOut, inputs) {
  const [unshown] = leftOut.values()
  if (unshown) return { problem: unshown }
  const screen = firstScreen(inputs), problem = archived.map(rec => rec['batch.json'].problem).find(Boolean)
  return screen.periods || !problem ? screen : { problem }
}

export function collect(inst, opts = {}) {
  const now = opts.now ?? new Date(), { report } = opts
  const { data: teamMode, problem: modeProblem } = readRecordAt(inst, MODE_FILE, checkedMode)
  const mode = modeProblem ? null : teamMode?.mode ?? NO_TEAM
  const locs = batchLocations(inst)
  const recs = mode === 'router-worker' ? locs.archived.map(loc => readBatch(inst, loc)) : []
  const openRec = mode === 'router-worker' && locs.open.length ? openRun(readBatch(inst, locs.open[0]), recs) : null
  const settlements = settlementsOf(openRec ? [...recs, openRec] : recs), archived = archivedBatches(recs)
  const statuses = readOr(() => statusesOf(inst, report), 'the archive')
  const figured = readOr(() => figuredRuns(inst, report), 'the archive')
  const log = readLog(inst, LOG_FILE)
  const shown = archived.findLast(rec => !rec.claims) ?? archived.at(-1)
  const ctx = {
    teamMode, now, log: (log.lines ?? []).filter(line => isTime(line?.at)), logProblem: log.problem, split: readSplit(opts.transcripts),
    totals: settlements.find(s => s.problem) ?? ticketTotals(settlements), statuses, latestProblem: locs.open.length ? undefined : unplaced(archived, shown),
  }
  const rec = openRec ?? shown ?? null

  let unshown = null
  const batch = modeProblem ? unavailable(modeProblem)
    : mode !== 'router-worker' ? unavailable('No Router/Worker team is installed. Next: the owner installs one (docs/staffing.md) or switches an earlier team to it (docs/upgrade.md).')
    : rec?.['batch.json'].problem ? unavailable(rec['batch.json'].problem)
    : rec ? contain(report, rec.folder, () => derived(collectBatch(inst, rec, ctx), rec['batch.json'].rel), problem => { unshown = problem; return unavailable(problem) }) : unavailable('no batch recorded in this instance')

  const history = historyOf([...archived, ...(openRec && present(openRec['batch.json']) ? [openRec] : [])], statuses, figured.leftOut ?? new Map(), report)
  return {
    schemaVersion: 1,
    collectedAt: now.toISOString(),
    timezone: opts.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    project: {
      ...projectName(inst, teamMode),
      mode: modeProblem ? unavailable(modeProblem) : mode !== NO_TEAM ? modeField(mode, teamMode.status) : derived(NO_TEAM, teamMode ? `${MODE_FILE} names no mode` : `no ${MODE_FILE}`),
    },
    quota: readQuota(inst, opts.quota, now),
    milestone: notApplicable('the instance declares no milestone scope'),
    history: unshown ? withProblem(history, rec.folder, unshown) : history,
    instanceTokens: mode === 'router-worker' ? instanceTokens(settlements) : unavailable(modeProblem ?? 'no Router/Worker team is installed, so no batch is settled'),
    firstScreen: figured.problem ? figured : readOr(() => readFirstScreen(archived, figured.leftOut, { archive: figured.runs, findings: readOr(() => readFindings(inst), FINDINGS_FILE), todos: readOr(() => readRecord(inst), TODO_FILE) }), 'the archive'),
    reviewYield: mode === 'router-worker' ? readReviewYield(inst, report) : { rows: [], inParts: [], problems: [] },
    attended: attendedWork(inst),
    todos: readTodos(inst),
    escalations: escalationTodos(inst),
    batch,
    sources: [
      { name: 'team mode', path: MODE_FILE, found: Boolean(teamMode ?? modeProblem) },
      { name: 'lifecycle', path: LIFECYCLE_FILE, found: existsSync(join(inst, LIFECYCLE_FILE)) },
      // Without the mode no batch is looked for, so none is missing.
      ...(modeProblem ? [] : [
        { name: 'batch records', path: rec ? rec['batch.json'].rel : `${ARCHIVE}/`, found: Boolean(rec) },
        { name: 'settlement', path: rec?.['settlement.json'].rel ?? 'settlement.json', found: Boolean(rec && present(rec['settlement.json'])) },
      ]),
      { name: 'tool-activity log', path: LOG_FILE, found: Boolean(ctx.log.length || ctx.logProblem) },
      { name: 'quota', path: opts.quota ? 'quota file (--quota)' : QUOTA_FILE, found: Boolean(opts.quota) || existsSync(join(inst, QUOTA_FILE)) },
      { name: 'transcripts', path: opts.transcripts ? 'session dir (--transcripts)' : 'not given', found: Boolean(ctx.split?.rows) },
      { name: 'owner to-do', path: TODO_FILE, found: existsSync(join(inst, TODO_FILE)) },
      { name: 'milestone', path: 'not declared', found: false },
    ],
  }
}
