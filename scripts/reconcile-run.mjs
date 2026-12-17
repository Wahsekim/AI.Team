#!/usr/bin/env node
// reconcile-run.mjs — atomic, idempotent application of a run-n-rounds result
// to the audit ledgers (remediation N-09: manual multi-file pasting was
// non-atomic, idempotency looked only at lifecycle, and the counter drifted).
//
// Usage: node scripts/reconcile-run.mjs <engine-result.json | task output file> [TEAM_ROOT]
//
// What it does, per target, independently (so a crash between targets is
// repaired by simply re-running):
//   agents/lifecycle.md   append the BATCH block IF its runId is not present;
//                         then set 'Next NNN to assign' to nextLifecycleNumberAfter
//   messages/<date>.md    append the messages block IF its runId is not present
//
// Idempotency is checked in EVERY target file — a partial earlier write (e.g.
// lifecycle applied, then crash) is detected and only the missing targets are
// applied. "Already applied" means BLOCK IDENTITY, not marker presence (R6-08):
// an existing block for this runId that differs from the payload (truncated,
// different date, diverging content) fails closed before any write.
// Writes are tmp-file + rename (atomic on POSIX filesystems).
//
// NOT automated here (PM-authored, serial-PM-only): pm-decisions.md lines and
// tracker transitions — the tool prints reminders for both.

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { existsSync, rmSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { engineReturn } from '../src/loop/task-output.mjs'

const die = msg => { console.error(`FAIL - ${msg}`); process.exit(1) }

// --monitoring <attestation.json> (review 2026-09-25, I-18 / recommendation 17):
// the engine cannot observe Q3 (hardware) or Q4 (owner input); a pre-launch
// "I will watch" checkbox is not evidence either. The attestation binds an
// OBSERVER to the run's time interval, a coverage level, and the events seen,
// and is appended to agents/lifecycle.md as one idempotent line. Without it
// the ledger stays silent and coverage is UNKNOWN — never "no stop occurred".
const positional = []
let monitoringPath = null
const rawArgv = process.argv.slice(2)
for (let i = 0; i < rawArgv.length; i++) {
  if (rawArgv[i] === '--monitoring') monitoringPath = rawArgv[++i] ?? null
  else if (rawArgv[i].startsWith('--')) die(`unknown flag ${rawArgv[i]}`)
  else positional.push(rawArgv[i])
}
const [resultPath, rootArg] = positional
if (!resultPath) die('usage: node scripts/reconcile-run.mjs <engine-result.json> [TEAM_ROOT] [--monitoring <attestation.json>]')
const ROOT = resolve(rootArg || '.')

// Concurrency lock (R-06/F-06): two concurrent reconciles would each read->
// append->rename and the last writer would silently drop the other's block.
// mkdir is atomic; the lock carries owner metadata so a crash (SIGKILL, power
// loss) does not require manual cleanup: a lock whose PID is dead is stale
// and is taken over.
const LOCK_DIR = join(ROOT, '.reconcile-lock')
const LOCK_META = join(LOCK_DIR, 'owner.json')
async function acquireLock(retried = false) {
  try {
    await mkdir(LOCK_DIR)
    await writeFile(LOCK_META, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }))
    return
  } catch {
    let owner = null
    try { owner = JSON.parse(await readFile(LOCK_META, 'utf8')) } catch { /* no/corrupt metadata */ }
    if (!owner || !Number.isInteger(owner.pid)) {
      // R6-09: missing/corrupt metadata may just be a concurrent acquirer
      // inside its mkdir->writeFile init window — grace-wait and re-read
      // before judging, instead of reclaiming a lock that is being born.
      await new Promise(r => setTimeout(r, 300))
      try { owner = JSON.parse(await readFile(LOCK_META, 'utf8')) } catch { /* still ownerless */ }
      if (!owner || !Number.isInteger(owner.pid)) {
        // Still ownerless after the grace re-read: reclaim ONLY a demonstrably
        // old lock — a FRESH ownerless lock is treated as held (R6-09).
        let lockMtimeMs = null
        try { lockMtimeMs = statSync(LOCK_DIR).mtimeMs } catch { /* dir vanished — retry below */ }
        if (lockMtimeMs !== null && Date.now() - lockMtimeMs < 10_000) {
          die(`another reconcile appears to be in progress (${LOCK_DIR} is ownerless but fresh) — wait for it, or remove the lock manually if it persists`)
        }
      }
    }
    const ownerAlive = owner && Number.isInteger(owner.pid) && (() => {
      try { process.kill(owner.pid, 0); return true } catch { return false }
    })()
    if (ownerAlive) die(`another reconcile is in progress (pid ${owner.pid} since ${owner.startedAt}) — wait for it`)
    if (retried) die(`cannot acquire ${LOCK_DIR} even after clearing a stale lock — resolve manually`)
    // Stale lock (owner dead, or ownerless past the grace + age gate): recover
    // and retry once.
    try { rmSync(LOCK_DIR, { recursive: true, force: true }) } catch { /* fall through to retry */ }
    return acquireLock(true)
  }
}
await acquireLock()
// Ownership-verified release (R6-09): re-read the recorded pid at exit and
// delete the lock ONLY if it is our own — a process exiting after losing a
// race must never clean up someone else's live lock.
process.on('exit', () => {
  try {
    const owner = JSON.parse(readFileSync(LOCK_META, 'utf8'))
    if (owner.pid === process.pid) rmSync(LOCK_DIR, { recursive: true, force: true })
  } catch { /* not ours / unreadable / already gone — leave it */ }
})

let result
try {
  result = JSON.parse(await readFile(resultPath, 'utf8'))
} catch (e) {
  die(`cannot read/parse result JSON at ${resultPath}: ${e.message}`)
}
const unwrapped = engineReturn(result, resultPath)
if (unwrapped.refused) die(unwrapped.refused)
result = unwrapped.result

const runId = result.runId
const todo = result.mainSessionTodo
if (typeof runId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(runId)) die('result.runId missing or invalid')
if (!todo || !Array.isArray(todo.lifecycleEntries) || todo.lifecycleEntries.length === 0) die('result.mainSessionTodo.lifecycleEntries missing/empty')
if (typeof todo.messagesLogBlock !== 'string' || todo.messagesLogBlock.length === 0) die('result.mainSessionTodo.messagesLogBlock missing/empty')
if (!Number.isSafeInteger(todo.nextLifecycleNumberAfter) || todo.nextLifecycleNumberAfter < 1) die('result.mainSessionTodo.nextLifecycleNumberAfter missing/invalid')

// ---- payload invariants (F-06): the block must be internally consistent
// BEFORE anything is written — a malformed result must never corrupt ledgers.
// Single-line invariant (R6-08): every lifecycleEntries element is ONE ledger
// line — an element embedding '\n## [999] ...' would forge entries past every
// line-anchored check below. messagesLogBlock is multi-line by design, but
// its lines must not carry CRs (they would poison later line-anchored parsing).
todo.lifecycleEntries.forEach((l, i) => {
  if (typeof l !== 'string' || /[\r\n]/.test(l)) die(`lifecycleEntries[${i}] must be a single newline-free string — embedded line breaks forge ledger entries`)
})
if (/\r/.test(todo.messagesLogBlock)) die('messagesLogBlock contains CR characters — refusing to write them into the ledger')
const batchHeader = todo.lifecycleEntries[0]
const headerMatch = /^### BATCH (\d{4}-\d{2}-\d{2}) (\S+) /.exec(batchHeader)
if (!headerMatch) die(`lifecycleEntries[0] is not a '### BATCH <date> <runId> ...' header: ${batchHeader.slice(0, 80)}`)
if (headerMatch[2] !== runId) die(`BATCH header carries runId '${headerMatch[2]}' but result.runId is '${runId}' — refusing to apply a mismatched block`)
const date = headerMatch[1]
// Real CALENDAR date, not just the shape (R5-07): '2026-99-99' must never
// name a messages/<date>.md file.
const isRealDate = s => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const y = +m[1], mo = +m[2], d = +m[3]
  if (mo < 1 || mo > 12 || d < 1) return false
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
  return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]
}
if (!isRealDate(date)) die(`BATCH header date '${date}' is not a real calendar date — refusing to create ledger targets from it`)

// Entry numbers must be parsed from the ACTUAL '## [NNN]' lines — consecutive,
// ending exactly at nextLifecycleNumberAfter - 1 (never inferred from array length).
const entryNos = todo.lifecycleEntries.slice(1).map((l, i) => {
  const m = /^## \[(\d+)\] /.exec(l)
  if (!m) die(`lifecycleEntries[${i + 1}] is not a '## [NNN] ...' entry: ${l.slice(0, 80)}`)
  return parseInt(m[1], 10)
})
if (entryNos.length === 0) die('BATCH block has no entries')
entryNos.forEach((n, i) => {
  if (i > 0 && n !== entryNos[i - 1] + 1) die(`BATCH entry numbers are not consecutive: [${String(entryNos[i - 1]).padStart(3, '0')}] -> [${String(n).padStart(3, '0')}]`)
})
if (entryNos[entryNos.length - 1] !== todo.nextLifecycleNumberAfter - 1) {
  die(`last BATCH entry is [${String(entryNos[entryNos.length - 1]).padStart(3, '0')}] but nextLifecycleNumberAfter is ${todo.nextLifecycleNumberAfter} — inconsistent payload`)
}

// The messages block must belong to the SAME run: date + exact runId token.
const msgHeader = todo.messagesLogBlock.split('\n')[0] || ''
const msgMatch = /^## (\d{4}-\d{2}-\d{2}) .*run-n-rounds batch (\S+) \(/.exec(msgHeader)
if (!msgMatch) die(`messagesLogBlock does not start with '## <date> — run-n-rounds batch <runId> (...': ${msgHeader.slice(0, 80)}`)
if (msgMatch[1] !== date || msgMatch[2] !== runId) die(`messagesLogBlock is for ${msgMatch[1]}/${msgMatch[2]} but the lifecycle block is for ${date}/${runId} — inconsistent payload`)
// Canonical-header invariant (R6-08): the idempotency check anchors on this
// EXACT prefix (built from the validated date + runId), so a payload header in
// any other form could never be recognized as applied and would duplicate.
const msgCanonicalPrefix = `## ${date} — run-n-rounds batch ${runId} (`
if (!msgHeader.startsWith(msgCanonicalPrefix)) die(`messagesLogBlock header is not the canonical '${msgCanonicalPrefix}...)' form emitted by the engine — refusing a block the idempotency check could never re-recognize`)
// Replay-recognizability invariant (R7-06): the idempotency scan ends a block
// at the NEXT '## ' heading, so a payload whose BODY smuggles a '## ' line
// would be written whole today (RECONCILED) yet re-recognized only up to the
// injected heading on replay — and die DIVERGES. Canonical grammar: exactly
// ONE '## ' header line; body lines are blank lines and '- ' bullets in
// genuine engine output (other non-heading text is tolerated), never '## '.
todo.messagesLogBlock.split('\n').forEach((l, i) => {
  if (i > 0 && l.startsWith('## ')) die(`messagesLogBlock line ${i + 1} starts with '## ' — a second H2 would make the block not replay-recognizable (the idempotency scan stops at the next heading and would call the ledger DIVERGED on re-run); the engine never emits H2 body lines`)
})

// ---- monitoring attestation: validated BEFORE any write; one single line.
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
const noCtrl = s => typeof s === 'string' && !/[\x00-\x1F\x7F]/.test(s)
let monitoringLine = null
if (monitoringPath !== null) {
  if (!monitoringPath) die('--monitoring requires a file path')
  let m
  try { m = JSON.parse(await readFile(monitoringPath, 'utf8')) } catch (e) { die(`cannot read/parse monitoring attestation at ${monitoringPath}: ${e.message}`) }
  if (!m || typeof m !== 'object' || Array.isArray(m)) die('monitoring attestation must be a JSON object')
  const known = ['runId', 'observer', 'intervalStartUtc', 'intervalEndUtc', 'coverage', 'q3Events', 'q4Events', 'notes']
  for (const k of Object.keys(m)) if (!known.includes(k)) die(`monitoring attestation: unknown field '${k}'`)
  if (m.runId !== runId) die(`monitoring attestation is for runId '${m.runId}' but the result is '${runId}'`)
  if (!noCtrl(m.observer) || m.observer.trim().length === 0 || m.observer.length > 120) die('monitoring attestation: observer must be a non-empty string <= 120 chars without control characters')
  if (!ISO_UTC.test(m.intervalStartUtc) || !ISO_UTC.test(m.intervalEndUtc)) die("monitoring attestation: intervalStartUtc/intervalEndUtc must be ISO-8601 UTC instants ending in 'Z' (use scripts/now-utc.sh)")
  if (Date.parse(m.intervalEndUtc) < Date.parse(m.intervalStartUtc)) die('monitoring attestation: intervalEndUtc precedes intervalStartUtc')
  if (!['attended', 'partial', 'unknown'].includes(m.coverage)) die("monitoring attestation: coverage must be 'attended' | 'partial' | 'unknown'")
  for (const k of ['q3Events', 'q4Events']) {
    if (!Array.isArray(m[k]) || m[k].length > 50 || !m[k].every(e => noCtrl(e) && e.trim().length > 0 && e.length <= 200)) die(`monitoring attestation: ${k} must be an array (<= 50) of non-empty strings <= 200 chars without control characters`)
  }
  if (m.notes !== undefined && (!noCtrl(m.notes) || m.notes.length > 500)) die('monitoring attestation: notes must be a string <= 500 chars without control characters')
  const events = [...m.q3Events.map(e => `Q3:${e}`), ...m.q4Events.map(e => `Q4:${e}`)]
  monitoringLine = `- Monitoring attestation ${runId}: observer=${m.observer.trim()}; interval=${m.intervalStartUtc}/${m.intervalEndUtc}; coverage=${m.coverage}; q3Events=${m.q3Events.length}; q4Events=${m.q4Events.length}`
    + (events.length ? `; events: ${events.join(' | ')}` : '') + (m.notes ? `; notes: ${m.notes.trim()}` : '')
  if (/#/.test(monitoringLine)) die("monitoring attestation: '#' is not allowed (it would forge markdown headings in the ledger)")
}

const NNN = n => String(n).padStart(3, '0')
const lifecyclePath = join(ROOT, 'agents', 'lifecycle.md')
const messagesPath = join(ROOT, 'messages', `${date}.md`)

// Atomic write: same-directory tmp + rename.
async function atomicWrite(path, content) {
  const tmp = join(dirname(path), `.${Date.now()}-${process.pid}.reconcile-tmp`)
  await writeFile(tmp, content)
  await rename(tmp, path)
}

const actions = []

// Exact-token runId matching (R-06): includes() would let run-1 match run-10.
// "Already applied" means BLOCK IDENTITY (R6-08): each finder returns the
// existing on-disk block for this runId so it can be compared line-by-line
// with the payload BEFORE anything is written — a bare header, a truncated
// block, or a diverging one must fail closed, never SKIP.
// Both finders return ALL matches (R7-06): with duplicate blocks for one runId
// on disk, comparing against just the first match would bless whichever copy
// happens to come first — anything other than 0 or 1 match is a uniqueness
// violation the callers fail closed on.
// Lifecycle blocks: the '### BATCH <date> <runId> — ...' header plus all
// IMMEDIATELY following '## [' entry lines.
function findLifecycleBlocks(text, id) {
  const lines = text.split('\n')
  const found = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^### BATCH (\d{4}-\d{2}-\d{2}) (\S+) /.exec(lines[i])
    if (!m || m[2] !== id) continue
    const block = [lines[i]]
    for (let j = i + 1; j < lines.length && lines[j].startsWith('## ['); j++) block.push(lines[j])
    found.push({ block, headerDate: m[1] })
  }
  return found
}
// Messages blocks: anchored to the CANONICAL header prefix built from the
// validated date + runId (R6-08, supersedes the R5-07 regex): a prose H2 that
// merely mentions 'run-n-rounds batch <runId> (' must never count as the
// applied block. Each block runs from its header line to the line before the
// next '## ' heading, or EOF.
function findMessagesBlocks(text, prefix) {
  const lines = text.split('\n')
  const found = []
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith(prefix)) continue
    let end = i + 1
    while (end < lines.length && !lines[end].startsWith('## ')) end++
    found.push(lines.slice(i, end))
    i = end - 1
  }
  return found
}
const stripTrailingBlank = lines => {
  const out = [...lines]
  while (out.length && out[out.length - 1].trim() === '') out.pop()
  return out
}
const sameLines = (a, b) => a.length === b.length && a.every((l, i) => l === b[i])

// ---- read BOTH targets and settle block identity BEFORE any write (R6-08):
// a mismatch in either target must abort with the counter untouched.
if (!existsSync(lifecyclePath)) die(`missing ${lifecyclePath} — not a deployed AI.Team root? (pass TEAM_ROOT)`)
let lifecycle = await readFile(lifecyclePath, 'utf8')
const lcBlocks = findLifecycleBlocks(lifecycle, runId)
// Uniqueness (R7-06): two BATCH blocks for one runId is a corrupt ledger —
// never compare against just the first copy and call it applied.
if (lcBlocks.length > 1) {
  die(`agents/lifecycle.md carries ${lcBlocks.length} BATCH blocks for runId ${runId} — uniqueness violation; the ledger needs manual repair. Nothing was written.`)
}
const existingLc = lcBlocks[0] ?? null
if (existingLc) {
  if (existingLc.headerDate !== date) {
    die(`agents/lifecycle.md already carries a BATCH block for runId ${runId} dated ${existingLc.headerDate}, but this result is dated ${date} — same runId reused for a different date (runId collision). Nothing was written.`)
  }
  if (existingLc.block.length < todo.lifecycleEntries.length) {
    die(`agents/lifecycle.md BATCH block for runId ${runId} is TRUNCATED — ${existingLc.block.length - 1} entries on disk vs ${todo.lifecycleEntries.length - 1} in the payload (an earlier write was cut short); repair the ledger manually, then re-run. Nothing was written.`)
  }
  if (!sameLines(existingLc.block, todo.lifecycleEntries)) {
    die(`agents/lifecycle.md BATCH block for runId ${runId} DIVERGES from this result's block — refusing to treat it as applied; reconcile the ledger manually. Nothing was written.`)
  }
}
const msgBlocks = existsSync(messagesPath)
  ? findMessagesBlocks(await readFile(messagesPath, 'utf8'), msgCanonicalPrefix)
  : []
// Uniqueness (R7-06): two canonical headers for one runId is a corrupt ledger —
// never compare against just the first copy and call it applied.
if (msgBlocks.length > 1) {
  die(`messages/${date}.md carries ${msgBlocks.length} canonical blocks for runId ${runId} — uniqueness violation; the ledger needs manual repair. Nothing was written.`)
}
const existingMsg = msgBlocks[0] ?? null
if (existingMsg && !sameLines(stripTrailingBlank(existingMsg), stripTrailingBlank(todo.messagesLogBlock.split('\n')))) {
  die(`messages/${date}.md block for runId ${runId} DIVERGES from this result's block (truncated or altered earlier write) — refusing to treat it as applied; repair it manually. Nothing was written.`)
}

// ---- target 1: agents/lifecycle.md (block + counter, one atomic write) ----
const firstEntryNo = entryNos[0]   // parsed from the actual '## [NNN]' lines (F-06)
// Same line only: an emptied counter must not take a number from the line below it.
const counterRe = /(Next NNN to assign[^\d\n]*)(\d+)/
const counterMatch = counterRe.exec(lifecycle)
// Counter PRECONDITION (R-06/F-06, hoisted for R5-07): a MISSING counter is
// fail-closed on EVERY path — including a batch that was already applied
// earlier. The validator FAILs deployments without a counter; writing any
// target here (even just messages) and exiting 0 would contradict it.
if (!counterMatch) {
  die(`agents/lifecycle.md has no 'Next NNN to assign' counter line — required before reconciling (scripts/validate-team.sh flags this); add it, then re-run. Nothing was written.`)
}
// Counter UNIQUENESS (R7-06): with two counter lines the non-global replace
// below would advance one and leave the other stale at exit 0 — a silently
// forked source of truth. Anything other than exactly one is fail-closed.
const counterCount = (lifecycle.match(/Next NNN to assign[^\d\n]*\d+/g) || []).length
if (counterCount !== 1) {
  die(`agents/lifecycle.md has ${counterCount} 'Next NNN to assign' counter lines — duplicate counter lines make the ledger ambiguous; fix the ledger first. Nothing was written.`)
}
let lifecycleChanged = false
if (existingLc) {
  actions.push(`SKIP - lifecycle: runId ${runId} already applied (block identical)`)
} else {
  // Numbering PRECONDITION: appending an unapplied batch whose numbering does
  // not line up with the live counter would create duplicate or gapped [NNN]
  // entries — fail closed instead of writing a corrupt ledger.
  const current = parseInt(counterMatch[2], 10)
  if (current !== firstEntryNo) {
    die(`lifecycle counter is ${NNN(current)} but this batch's entries start at ${NNN(firstEntryNo)} — numbering conflict (another batch ran since this result was produced?). Re-invoke the engine with nextLifecycleNumber=${current}, or resolve the ledger manually. Nothing was written.`)
  }
  lifecycle = lifecycle.replace(/\n*$/, '\n\n') + todo.lifecycleEntries.join('\n') + '\n'
  lifecycleChanged = true
  actions.push(`APPLY - lifecycle: BATCH block (${entryNos.length} entries) appended`)
}
// Counter update (drift fix): the paste block never carried it; the tool owns it.
// (A missing counter already died above — R5-07.)
{
  const current = parseInt(counterRe.exec(lifecycle)[2], 10)
  const target = todo.nextLifecycleNumberAfter
  if (current === target) {
    actions.push(`OK   - lifecycle counter already ${NNN(target)}`)
  } else if (current > target) {
    // Reachable only when the batch was ALREADY applied earlier and later
    // batches advanced the counter — informational, never a rewind.
    actions.push(`WARN - lifecycle counter ${NNN(current)} is AHEAD of this run's ${NNN(target)} — a later batch already advanced it; left untouched`)
  } else {
    lifecycle = lifecycle.replace(counterRe, `$1${NNN(target)}`)
    lifecycleChanged = true
    actions.push(`APPLY - lifecycle counter ${NNN(current)} -> ${NNN(target)}`)
  }
}
// ---- monitoring attestation line (idempotent by exact line; diverging = fail closed)
if (monitoringLine !== null) {
  const prefix = `- Monitoring attestation ${runId}: `
  const existing = lifecycle.split('\n').filter(l => l.startsWith(prefix))
  if (existing.length > 1) die(`agents/lifecycle.md carries ${existing.length} monitoring attestation lines for runId ${runId} — uniqueness violation; repair the ledger manually. Nothing was written.`)
  if (existing.length === 1 && existing[0] !== monitoringLine) die(`agents/lifecycle.md already carries a DIFFERENT monitoring attestation for runId ${runId} — attestations are append-only evidence; record a dated correction instead of overwriting. Nothing was written.`)
  if (existing.length === 1) actions.push(`SKIP - monitoring: attestation for runId ${runId} already recorded (identical)`)
  else {
    lifecycle = lifecycle.replace(/\n*$/, '\n') + monitoringLine + '\n'
    lifecycleChanged = true
    actions.push(`APPLY - monitoring: Q3/Q4 attestation appended (coverage=${/coverage=([a-z]+)/.exec(monitoringLine)[1]})`)
  }
} else {
  actions.push(`WARN - monitoring: NO Q3/Q4 attestation recorded for runId ${runId} — coverage is UNKNOWN (re-run with --monitoring <attestation.json>; unknown is never "no stop occurred")`)
}
if (lifecycleChanged) await atomicWrite(lifecyclePath, lifecycle)

// ---- target 2: messages/<date>.md ----
// (identity of an existing block was already settled above — R6-08)
if (existingMsg) {
  actions.push(`SKIP - messages/${date}.md: runId ${runId} already applied (block identical)`)
} else {
  await mkdir(dirname(messagesPath), { recursive: true })
  const messages = existsSync(messagesPath) ? await readFile(messagesPath, 'utf8') : ''
  const next = (messages ? messages.replace(/\n*$/, '\n\n') : '') + todo.messagesLogBlock + '\n'
  await atomicWrite(messagesPath, next)
  actions.push(`APPLY - messages/${date}.md: batch block appended`)
}

for (const a of actions) console.log(a)
const applied = actions.filter(a => a.startsWith('APPLY')).length
const skipped = actions.filter(a => a.startsWith('SKIP')).length - actions.filter(a => a.startsWith('SKIP - monitoring')).length
console.log(applied === 0
  ? `RESULT: ALREADY-RECONCILED — runId ${runId} present in all targets, nothing written.`
  : skipped > 0
    ? `RESULT: PARTIAL-REPAIRED — ${applied} missing target(s) applied for runId ${runId} (earlier partial write detected).`
    : `RESULT: RECONCILED — runId ${runId} applied to all targets.`)
console.log('REMINDER: pm-decisions.md lines (one dispatch+close per iter from results[]) and tracker transitions stay PM-authored — do them now, attended.')
