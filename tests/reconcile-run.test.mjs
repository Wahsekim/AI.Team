// Tests for scripts/reconcile-run.mjs (reassessment N-09): atomic multi-target
// reconciliation, per-target idempotency (partial-write repair), counter update.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, readFile, rm, utimes } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)
const SCRIPT = fileURLToPath(new URL('../scripts/reconcile-run.mjs', import.meta.url))

const RESULT = {
  runId: 'run-2026-07-16-002',
  mainSessionTodo: {
    nextLifecycleNumberAfter: 4,
    lifecycleEntries: [
      '### BATCH 2026-07-16 run-2026-07-16-002 — run-n-rounds N=1, dispatched 1, halt: count-complete',
      '## [002] proj-builder T-1 — verifier PASS, ~500 tok worker / ~200 tok verifier, done',
      '## [003] guardian (chaos) — status: ok, verdict: clean, runaway=false, missedHalt=false, budgetGate=true, droppedFixRetest=false, ~100 tok',
    ],
    messagesLogBlock: [
      '## 2026-07-16 — run-n-rounds batch run-2026-07-16-002 (N=1, dispatched 1, halt: count-complete)',
      '',
      '- [002] iter1 T-1 (proj-builder): verifier PASS — done',
      '- Halt reason: count-complete; fixRetestQueue=0; recoveryQueue=0; guardian=ok/clean',
    ].join('\n'),
  },
}

const LIFECYCLE = '# Lifecycle\n\n## [001] bootstrap — deployed\n\nNext NNN to assign: 002\n'

async function withDeployment(fn) {
  const root = await mkdtemp(join(tmpdir(), 'ai-team-reconcile-'))
  try {
    await mkdir(join(root, 'agents'), { recursive: true })
    await mkdir(join(root, 'messages'), { recursive: true })
    await writeFile(join(root, 'agents', 'lifecycle.md'), LIFECYCLE)
    const resultPath = join(root, 'result.json')
    await writeFile(resultPath, JSON.stringify(RESULT))
    return await fn(root, resultPath)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function runTool(resultPath, root) {
  try {
    const { stdout } = await exec('node', [SCRIPT, resultPath, root])
    return { code: 0, out: stdout }
  } catch (e) {
    return { code: e.code, out: (e.stdout || '') + (e.stderr || '') }
  }
}

test('fresh apply: blocks appended to lifecycle + messages, counter advanced', async () => {
  await withDeployment(async (root, resultPath) => {
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /RESULT: RECONCILED/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.match(lc, /### BATCH 2026-07-16 run-2026-07-16-002/)
    assert.match(lc, /## \[002\] proj-builder/)
    assert.match(lc, /## \[003\] guardian/)
    assert.match(lc, /Next NNN to assign: 004/, 'counter must advance to nextLifecycleNumberAfter (N-09 drift fix)')
    const msg = await readFile(join(root, 'messages', '2026-07-16.md'), 'utf8')
    assert.match(msg, /run-n-rounds batch run-2026-07-16-002/)
  })
})

test('the task output file of the harness is read as the engine return it holds', async () => {
  await withDeployment(async (root, resultPath) => {
    const output = { summary: 'done', agentCount: 2, logs: [], result: RESULT, workflowProgress: [], totalTokens: 1, totalToolCalls: 1 }
    await writeFile(resultPath, JSON.stringify(output))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out); assert.match(out, /RESULT: RECONCILED/)
    assert.match(await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8'), /### BATCH 2026-07-16 run-2026-07-16-002/)
    await writeFile(resultPath, JSON.stringify({ summary: 'done', result: RESULT }))
    const partial = await runTool(resultPath, root)
    assert.equal(partial.code, 1, partial.out); assert.match(partial.out, /neither the engine's return nor a whole task output file/)
  })
})

test('second run: fully idempotent, nothing duplicated', async () => {
  await withDeployment(async (root, resultPath) => {
    await runTool(resultPath, root)
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /ALREADY-RECONCILED/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.equal(lc.match(/### BATCH/g).length, 1, 'BATCH block must not duplicate')
    const msg = await readFile(join(root, 'messages', '2026-07-16.md'), 'utf8')
    assert.equal(msg.match(/run-n-rounds batch/g).length, 1)
  })
})

const LATER = '# Lifecycle\n\nNext NNN to assign: 012\n\n## [011] later — done\n'
const ARCHIVED = `${RESULT.mainSessionTodo.lifecycleEntries.join('\n')}\n`
// The run reconciled, then its block moved from the log to an archive.
async function afterRotation(root, resultPath, archived = { 'lifecycle-n000001_000010.md': ARCHIVED }) {
  await runTool(resultPath, root)
  await mkdir(join(root, 'agents', 'archive'), { recursive: true })
  for (const [name, text] of Object.entries(archived)) await writeFile(join(root, 'agents', 'archive', name), text)
  await writeFile(join(root, 'agents', 'lifecycle.md'), LATER)
}
const logsOf = async root => Promise.all([join('agents', 'lifecycle.md'), join('messages', '2026-07-16.md')].map(path => readFile(join(root, path), 'utf8')))

test('identical replay after a rotation succeeds and writes nothing', async () => {
  await withDeployment(async (root, resultPath) => {
    await afterRotation(root, resultPath)
    const before = await logsOf(root), { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /ALREADY-RECONCILED/)
    assert.deepEqual(await logsOf(root), before)
  })
})

test('an archived block is held to the conditions of a live one: truncated, diverging or duplicate fails closed', async () => {
  const cases = [[{ 'lifecycle-1.md': ARCHIVED.split('\n').slice(0, 2).join('\n') + '\n' }, /TRUNCATED/], [{ 'lifecycle-1.md': ARCHIVED.replace('T-1', 'T-9') }, /DIVERGES/], [{ 'lifecycle-1.md': ARCHIVED, 'lifecycle-2.md': ARCHIVED }, /2 BATCH blocks/]]
  for (const [archived, why] of cases) await withDeployment(async (root, resultPath) => {
    await afterRotation(root, resultPath, archived)
    const before = await logsOf(root), { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, why)
    assert.match(out, /agents\/archive/)
    assert.deepEqual(await logsOf(root), before)
  })
})

test('two blocks of one run that differ refuse the replay in one log, and still when a rotation has parted them', async () => {
  const other = ARCHIVED.replace('[002]', '[009]').replace('[003]', '[010]')
  const places = [['one log', `${LATER}\n${ARCHIVED}\n${other}`, {}, /agents\/lifecycle\.md carries 2 BATCH blocks/],
    ['the replayed block live', `${LATER}\n${ARCHIVED}`, { 'lifecycle-1.md': other }, /agents\/lifecycle\.md and agents\/archive\/lifecycle-\*\.md carr\S+ 2 BATCH blocks/],
    ['the replayed block archived', `${LATER}\n${other}`, { 'lifecycle-1.md': ARCHIVED }, /agents\/lifecycle\.md and agents\/archive\/lifecycle-\*\.md carr\S+ 2 BATCH blocks/]]
  for (const [name, live, archived, why] of places) await withDeployment(async (root, resultPath) => {
    await afterRotation(root, resultPath, archived)
    await writeFile(join(root, 'agents', 'lifecycle.md'), live)
    const before = await logsOf(root), { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, `${name}: ${out}`)
    assert.match(out, why, name); assert.match(out, /uniqueness violation/, name)
    assert.deepEqual(await logsOf(root), before, name)
  })
})

test('a rotation cut off after its archive was written leaves the replay the answer of the log before it', async () => {
  await withDeployment(async (root, resultPath) => {
    await runWithMonitoring(resultPath, root, ATTESTATION)
    const live = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8'), before = await logsOf(root), unrotated = await runWithMonitoring(resultPath, root, ATTESTATION)
    assert.equal(unrotated.code, 0, unrotated.out)
    await mkdir(join(root, 'agents', 'archive'), { recursive: true })
    await writeFile(join(root, 'agents', 'archive', 'lifecycle-n000002_000003.md'), live.slice(live.indexOf('### BATCH')))
    assert.deepEqual(await runWithMonitoring(resultPath, root, ATTESTATION), unrotated)
    assert.deepEqual(await logsOf(root), before)
  })
})

test('monitoring: attestations of one run that differ refuse the replay when a rotation has parted them', async () => {
  await withDeployment(async (root, resultPath) => {
    await runWithMonitoring(resultPath, root, ATTESTATION)
    const line = (await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')).split('\n').find(l => l.startsWith('- Monitoring attestation '))
    await mkdir(join(root, 'agents', 'archive'), { recursive: true })
    await writeFile(join(root, 'agents', 'archive', 'lifecycle-1.md'), `${line.replace('coverage=', 'coverage=un')}\n`)
    const before = await logsOf(root), { code, out } = await runWithMonitoring(resultPath, root, ATTESTATION)
    assert.equal(code, 1, out)
    assert.match(out, /2 monitoring attestation lines/)
    assert.deepEqual(await logsOf(root), before)
  })
})

test('two identical records of one run refuse the replay in one log, and still when a finished rotation has parted them', async () => {
  await withDeployment(async (root, resultPath) => {
    await runWithMonitoring(resultPath, root, ATTESTATION)
    const line = `${(await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')).split('\n').find(l => l.startsWith('- Monitoring attestation '))}\n`
    const older = `## [001] earlier — done\n${ARCHIVED}${line}`
    const places = [['attestations, one log', `${LATER}${ARCHIVED}${line}${line}`, '', /carries 2 monitoring attestation lines/],
      ['attestations, parted', `${LATER}${line}`, older, /carries 2 monitoring attestation lines/],
      ['blocks, one log', `${LATER}${ARCHIVED}\n${ARCHIVED}`, '', /2 BATCH blocks/],
      ['blocks, parted', `${LATER}${ARCHIVED}`, older, /2 BATCH blocks/]]
    const wrong = []
    for (const [name, live, archived, why] of places) {
      await afterRotation(root, resultPath, { 'lifecycle-n000001_000003.md': archived })
      await writeFile(join(root, 'agents', 'lifecycle.md'), live)
      const before = await logsOf(root), { code, out } = await runWithMonitoring(resultPath, root, ATTESTATION)
      if (code !== 1 || !why.test(out)) wrong.push(`${name}: exit ${code}, ${out.match(/RESULT: \S+/)?.[0] ?? out}`)
      assert.deepEqual(await logsOf(root), before, name)
    }
    assert.deepEqual(wrong, [])
  })
})

test('N-09: partial earlier write (lifecycle only) is detected and repaired, not masked', async () => {
  await withDeployment(async (root, resultPath) => {
    // Simulate: a previous manual paste reached lifecycle, then crashed before messages.
    const lc = LIFECYCLE + '\n' + RESULT.mainSessionTodo.lifecycleEntries.join('\n') + '\n'
    await writeFile(join(root, 'agents', 'lifecycle.md'), lc)
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /SKIP - lifecycle/)
    assert.match(out, /APPLY - messages/)
    assert.match(out, /PARTIAL-REPAIRED/)
    const msg = await readFile(join(root, 'messages', '2026-07-16.md'), 'utf8')
    assert.match(msg, /run-2026-07-16-002/)
  })
})

test('R-06: UNAPPLIED batch with a mismatched counter fails closed instead of corrupting numbering', async () => {
  await withDeployment(async (root, resultPath) => {
    // Counter says 009 but this batch's entries start at [002] and it is NOT
    // yet applied — appending would create out-of-sequence entries.
    await writeFile(join(root, 'agents', 'lifecycle.md'), LIFECYCLE.replace('002', '009'))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /numbering conflict/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.ok(!lc.includes('### BATCH'), 'nothing may be written on a counter conflict')
    assert.match(lc, /Next NNN to assign: 009/)
  })
})

test('counter ahead of an ALREADY-APPLIED batch is left untouched with a warning', async () => {
  await withDeployment(async (root, resultPath) => {
    // Batch applied earlier; later batches advanced the counter to 009.
    const lc = LIFECYCLE.replace('002', '009') + '\n' + RESULT.mainSessionTodo.lifecycleEntries.join('\n') + '\n'
    await writeFile(join(root, 'agents', 'lifecycle.md'), lc)
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /SKIP - lifecycle/)
    assert.match(out, /AHEAD/)
    const after = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.match(after, /Next NNN to assign: 009/)
  })
})

test('R-06: prefix runId (run-...-0020) does not false-skip this run (run-...-002)', async () => {
  await withDeployment(async (root, resultPath) => {
    const other = '### BATCH 2026-07-16 run-2026-07-16-0020 — run-n-rounds N=1, dispatched 1, halt: count-complete\n## [020] other worker — verifier PASS, ~1 tok worker, x\n'
    await writeFile(join(root, 'agents', 'lifecycle.md'), LIFECYCLE + '\n' + other)
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /APPLY - lifecycle/, `exact-token match must not treat run-...-0020 as run-...-002:\n${out}`)
  })
})

const LOCK = '.lifecycle.lock'
const claimOf = async (root, pid) => {
  await mkdir(join(root, LOCK))
  await writeFile(join(root, LOCK, `${pid}.00000000-0000-4000-8000-000000000000`), '')
}

test('R-06: a lock held by a LIVE process blocks a second reconcile', async () => {
  await withDeployment(async (root, resultPath) => {
    await claimOf(root, process.pid)
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, new RegExp(`^FAIL - Process ${process.pid} holds the lock \\.lifecycle\\.lock/`))
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.ok(!lc.includes('### BATCH'))
  })
})

test('F-06: a STALE lock (dead owner) is recovered automatically instead of demanding manual cleanup', async () => {
  await withDeployment(async (root, resultPath) => {
    await claimOf(root, 999999999)
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /RECONCILED/)
    assert.ok(!existsSync(join(root, LOCK)))
  })
})

test('F-06: non-consecutive BATCH entry numbers are rejected before any write', async () => {
  await withDeployment(async (root, resultPath) => {
    const bad = structuredClone(RESULT)
    bad.mainSessionTodo.lifecycleEntries[2] = bad.mainSessionTodo.lifecycleEntries[2].replace('## [003]', '## [007]')
    await writeFile(resultPath, JSON.stringify(bad))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /not consecutive|inconsistent payload/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.ok(!lc.includes('### BATCH'))
  })
})

test('F-06: messages block for a different runId/date is rejected (cross-field invariant)', async () => {
  await withDeployment(async (root, resultPath) => {
    const bad = structuredClone(RESULT)
    bad.mainSessionTodo.messagesLogBlock = bad.mainSessionTodo.messagesLogBlock.replace('batch run-2026-07-16-002', 'batch run-2026-07-16-999')
    await writeFile(resultPath, JSON.stringify(bad))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /inconsistent payload/)
  })
})

test('an emptied counter takes no number from the line below it: nothing is written', async () => {
  await withDeployment(async (root, resultPath) => {
    const emptied = '# Lifecycle\n\n## [001] bootstrap — deployed\n\nNext NNN to assign:\nMethod required from: [002]\n'
    await writeFile(join(root, 'agents', 'lifecycle.md'), emptied)
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /no 'Next NNN to assign' counter/)
    assert.equal(await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8'), emptied)
  })
})

test('F-06: missing lifecycle counter fails BEFORE any write (matches the validator contract)', async () => {
  await withDeployment(async (root, resultPath) => {
    await writeFile(join(root, 'agents', 'lifecycle.md'), '# Lifecycle\n\n## [001] bootstrap — deployed\n')
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /no 'Next NNN to assign' counter/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.ok(!lc.includes('### BATCH'), 'nothing may be appended without a counter')
  })
})

test('R5-07: a PROSE mention of the runId in messages does not false-skip the canonical block', async () => {
  await withDeployment(async (root, resultPath) => {
    await writeFile(join(root, 'messages', '2026-07-16.md'),
      'we expect run-n-rounds batch run-2026-07-16-002 (N=1) to land later\n')
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /APPLY - messages/, `prose mention must not count as an applied block:\n${out}`)
    const msg = await readFile(join(root, 'messages', '2026-07-16.md'), 'utf8')
    assert.match(msg, /^## 2026-07-16 — run-n-rounds batch run-2026-07-16-002 \(/m, 'canonical header must be written')
  })
})

test('R5-07: ALREADY-APPLIED batch with a missing counter fails closed instead of PARTIAL-REPAIRED', async () => {
  await withDeployment(async (root, resultPath) => {
    // Batch present in lifecycle, but the counter line is gone — the validator
    // calls this ledger invalid; the reconciler must not write messages + exit 0.
    const lc = '# Lifecycle\n\n## [001] bootstrap — deployed\n\n' + RESULT.mainSessionTodo.lifecycleEntries.join('\n') + '\n'
    await writeFile(join(root, 'agents', 'lifecycle.md'), lc)
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /no 'Next NNN to assign' counter/)
    assert.ok(!existsSync(join(root, 'messages', '2026-07-16.md')), 'nothing may be written without a counter')
  })
})

test('R5-07: a shape-valid but impossible calendar date (2026-99-99) is rejected before any write', async () => {
  await withDeployment(async (root, resultPath) => {
    const bad = structuredClone(RESULT)
    bad.mainSessionTodo.lifecycleEntries[0] = bad.mainSessionTodo.lifecycleEntries[0].replace('2026-07-16', '2026-99-99')
    bad.mainSessionTodo.messagesLogBlock = bad.mainSessionTodo.messagesLogBlock.replace('## 2026-07-16', '## 2026-99-99')
    await writeFile(resultPath, JSON.stringify(bad))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /not a real calendar date/)
    assert.ok(!existsSync(join(root, 'messages', '2026-99-99.md')), 'no ledger target may be created from a fake date')
  })
})

test('R6-08: a pre-existing header-only (truncated) BATCH block fails closed — counter not advanced, messages not created', async () => {
  await withDeployment(async (root, resultPath) => {
    // A bare header with zero entries used to count as "applied": the counter
    // advanced and the run exited PARTIAL-REPAIRED over a corrupt ledger.
    await writeFile(join(root, 'agents', 'lifecycle.md'),
      LIFECYCLE + '\n' + RESULT.mainSessionTodo.lifecycleEntries[0] + '\n')
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /TRUNCATED/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.match(lc, /Next NNN to assign: 002/, 'counter must not advance over a truncated block')
    assert.ok(!existsSync(join(root, 'messages', '2026-07-16.md')), 'messages must not be written over a truncated lifecycle block')
  })
})

test('R6-08: same runId reused for a DIFFERENT date fails closed as a collision', async () => {
  await withDeployment(async (root, resultPath) => {
    // The 2026-07-16 block for this runId is already on disk; a second result
    // reuses the runId under 2026-07-17.
    await writeFile(join(root, 'agents', 'lifecycle.md'),
      LIFECYCLE + '\n' + RESULT.mainSessionTodo.lifecycleEntries.join('\n') + '\n')
    const bad = structuredClone(RESULT)
    bad.mainSessionTodo.lifecycleEntries[0] = bad.mainSessionTodo.lifecycleEntries[0].replace('2026-07-16', '2026-07-17')
    bad.mainSessionTodo.messagesLogBlock = bad.mainSessionTodo.messagesLogBlock.replace('## 2026-07-16', '## 2026-07-17')
    await writeFile(resultPath, JSON.stringify(bad))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /different date|runId collision/)
    assert.ok(!existsSync(join(root, 'messages', '2026-07-17.md')), 'nothing may be written on a runId collision')
  })
})

test('R6-08: a lifecycleEntries element embedding a newline cannot forge extra entries', async () => {
  await withDeployment(async (root, resultPath) => {
    const bad = structuredClone(RESULT)
    bad.mainSessionTodo.lifecycleEntries[2] += '\n## [999] x'
    await writeFile(resultPath, JSON.stringify(bad))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /single newline-free|line breaks forge/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.ok(!lc.includes('### BATCH'), 'nothing may be written for a forged payload')
    assert.ok(!existsSync(join(root, 'messages', '2026-07-16.md')))
  })
})

test('R6-08: a prose H2 mentioning the runId in messages does not count as the block — canonical block still applied', async () => {
  await withDeployment(async (root, resultPath) => {
    // Old regex matched ANY '## <date> ... run-n-rounds batch <runId> (' line;
    // this prose heading satisfied it and false-skipped the canonical block.
    await writeFile(join(root, 'messages', '2026-07-16.md'),
      '## 2026-07-16 status note about run-n-rounds batch run-2026-07-16-002 (planning)\n')
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /APPLY - messages/, `prose H2 must not count as an applied block:\n${out}`)
    const msg = await readFile(join(root, 'messages', '2026-07-16.md'), 'utf8')
    assert.match(msg, /^## 2026-07-16 — run-n-rounds batch run-2026-07-16-002 \(/m, 'canonical header must be written')
  })
})

test('R7-06: a messagesLogBlock BODY line starting with "## " is rejected before any write (not replay-recognizable)', async () => {
  await withDeployment(async (root, resultPath) => {
    // Used to be written whole on the first run (RECONCILED); on replay the
    // idempotency scan stopped at the injected heading and died DIVERGES.
    const bad = structuredClone(RESULT)
    bad.mainSessionTodo.messagesLogBlock += '\n## injected heading\n- trailing bullet'
    await writeFile(resultPath, JSON.stringify(bad))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /replay-recognizable/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.ok(!lc.includes('### BATCH'), 'nothing may be written for a non-recognizable block')
    assert.ok(!existsSync(join(root, 'messages', '2026-07-16.md')))
  })
})

test('R7-06: duplicate "Next NNN to assign" counter lines fail closed — neither counter modified', async () => {
  await withDeployment(async (root, resultPath) => {
    // One counter used to be advanced and the other left stale, exit 0.
    await writeFile(join(root, 'agents', 'lifecycle.md'), LIFECYCLE + '\nNext NNN to assign: 007\n')
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /ambiguous/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.match(lc, /Next NNN to assign: 002/, 'first counter must stay untouched')
    assert.match(lc, /Next NNN to assign: 007/, 'second counter must stay untouched')
    assert.ok(!lc.includes('### BATCH'), 'nothing may be written over an ambiguous counter')
  })
})

test('R7-06: TWO pre-existing BATCH blocks for this runId fail closed as a uniqueness violation, not ALREADY-RECONCILED', async () => {
  await withDeployment(async (root, resultPath) => {
    const block = RESULT.mainSessionTodo.lifecycleEntries.join('\n')
    await writeFile(join(root, 'agents', 'lifecycle.md'), LIFECYCLE + '\n' + block + '\n\n' + block + '\n')
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /uniqueness violation/)
    assert.ok(!out.includes('ALREADY-RECONCILED'), 'duplicate blocks must never read as applied')
    assert.ok(!existsSync(join(root, 'messages', '2026-07-16.md')), 'nothing may be written over duplicate blocks')
  })
})

test('R7-06: TWO pre-existing canonical messages headers for this runId fail closed as a uniqueness violation', async () => {
  await withDeployment(async (root, resultPath) => {
    const block = RESULT.mainSessionTodo.messagesLogBlock
    await writeFile(join(root, 'messages', '2026-07-16.md'), block + '\n\n' + block + '\n')
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /uniqueness violation/)
    const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    assert.ok(!lc.includes('### BATCH'), 'lifecycle must stay untouched over duplicate messages blocks')
    assert.match(lc, /Next NNN to assign: 002/, 'counter must stay untouched')
  })
})

test('R6-09: the lock folder of an earlier kit is refused whatever its age and owner, and never removed', async () => {
  const old = new Date(Date.now() - 30_000)
  for (const pid of [null, process.pid, 999999999]) {
    await withDeployment(async (root, resultPath) => {
      const left = join(root, '.reconcile-lock')
      await mkdir(left)
      if (pid !== null) await writeFile(join(left, 'owner.json'), JSON.stringify({ pid, startedAt: 'earlier' }))
      await utimes(left, old, old)
      const { code, out } = await runTool(resultPath, root)
      assert.equal(code, 1, out)
      assert.match(out, /\.reconcile-lock exists.*remove that folder/)
      assert.ok(existsSync(left))
      const lc = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
      assert.ok(!lc.includes('### BATCH'))
    })
  }
})

test('lock is released after a successful run (second run proceeds)', async () => {
  await withDeployment(async (root, resultPath) => {
    await runTool(resultPath, root)
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 0, out)
    assert.match(out, /ALREADY-RECONCILED/)
  })
})

test('malformed result JSON -> exit 1', async () => {
  await withDeployment(async (root, resultPath) => {
    await writeFile(resultPath, '{broken')
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /FAIL/)
  })
})

test('result whose BATCH header lacks the runId is refused', async () => {
  await withDeployment(async (root, resultPath) => {
    const bad = structuredClone(RESULT)
    bad.mainSessionTodo.lifecycleEntries[0] = '### BATCH 2026-07-16 some-other-run — run-n-rounds N=1'
    await writeFile(resultPath, JSON.stringify(bad))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /mismatched/)
  })
})

test('missing lifecycle.md (wrong root) fails instead of creating ledgers in the void', async () => {
  await withDeployment(async (root, resultPath) => {
    await rm(join(root, 'agents', 'lifecycle.md'))
    const { code, out } = await runTool(resultPath, root)
    assert.equal(code, 1, out)
    assert.match(out, /missing/)
  })
})

// ---------------------------------------------------------------- monitoring attestation (review 2026-09-25, I-18)
const ATTESTATION = {
  runId: 'run-2026-07-16-002', observer: 'Pia (PM, attended)', intervalStartUtc: '2026-07-16T14:09:00Z', intervalEndUtc: '2026-07-16T14:54:00Z',
  coverage: 'attended', q3Events: [], q4Events: ['owner asked about ADR 0001 at 14:30 — deferred to reconciliation'],
}
async function runWithMonitoring(resultPath, root, attestation) {
  const path = join(root, 'monitoring.json')
  await writeFile(path, typeof attestation === 'string' ? attestation : JSON.stringify(attestation))
  try {
    const { stdout } = await exec('node', [SCRIPT, resultPath, root, '--monitoring', path])
    return { code: 0, out: stdout }
  } catch (e) { return { code: e.code, out: (e.stdout || '') + (e.stderr || '') } }
}

test('monitoring: attestation is appended as one line, idempotent on replay, and reported as unknown when absent', async () => {
  await withDeployment(async (root, resultPath) => {
    const plain = await runTool(resultPath, root)
    assert.equal(plain.code, 0, plain.out)
    assert.match(plain.out, /WARN - monitoring: NO Q3\/Q4 attestation recorded .* coverage is UNKNOWN/)
    const first = await runWithMonitoring(resultPath, root, ATTESTATION)
    assert.equal(first.code, 0, first.out)
    assert.match(first.out, /APPLY - monitoring: Q3\/Q4 attestation appended \(coverage=attended\)/)
    assert.match(first.out, /PARTIAL-REPAIRED/)
    const lifecycle = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    const lines = lifecycle.split('\n').filter(l => l.startsWith('- Monitoring attestation run-2026-07-16-002: '))
    assert.equal(lines.length, 1)
    assert.match(lines[0], /observer=Pia \(PM, attended\); interval=2026-07-16T14:09:00Z\/2026-07-16T14:54:00Z; coverage=attended; q3Events=0; q4Events=1; events: Q4:owner asked/)
    const again = await runWithMonitoring(resultPath, root, ATTESTATION)
    assert.equal(again.code, 0, again.out)
    assert.match(again.out, /SKIP - monitoring: .* already recorded/)
    assert.match(again.out, /ALREADY-RECONCILED/)
    assert.equal((await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')), lifecycle, 'replay must not change the ledger')
  })
})

test('monitoring: an attestation that moved to an archive with its block is not written again', async () => {
  await withDeployment(async (root, resultPath) => {
    await runWithMonitoring(resultPath, root, ATTESTATION)
    const line = (await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')).split('\n').find(l => l.startsWith('- Monitoring attestation '))
    await afterRotation(root, resultPath, { 'lifecycle-n000001_000010.md': `${ARCHIVED}${line}\n` })
    const before = await logsOf(root), { code, out } = await runWithMonitoring(resultPath, root, ATTESTATION)
    assert.equal(code, 0, out)
    assert.match(out, /ALREADY-RECONCILED/)
    assert.deepEqual(await logsOf(root), before)
  })
})

test('monitoring: a DIFFERENT attestation for an already-attested run fails closed, nothing written', async () => {
  await withDeployment(async (root, resultPath) => {
    assert.equal((await runWithMonitoring(resultPath, root, ATTESTATION)).code, 0)
    const before = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
    const r = await runWithMonitoring(resultPath, root, { ...ATTESTATION, coverage: 'unknown' })
    assert.equal(r.code, 1)
    assert.match(r.out, /DIFFERENT monitoring attestation/)
    assert.equal(await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8'), before)
  })
})

test('monitoring: malformed attestations die BEFORE any write (runId mismatch, local time, bad coverage, control chars, heading forgery)', async () => {
  const bad = [
    [{ ...ATTESTATION, runId: 'run-2026-07-16-001' }, /is for runId 'run-2026-07-16-001'/],
    [{ ...ATTESTATION, intervalStartUtc: '2026-07-16 16:09' }, /ISO-8601 UTC instants ending in 'Z'/],
    [{ ...ATTESTATION, intervalEndUtc: '2026-07-16T14:00:00Z' }, /precedes intervalStartUtc/],
    [{ ...ATTESTATION, coverage: 'yes' }, /coverage must be/],
    [{ ...ATTESTATION, observer: 'Pia\n## [999] forged' }, /observer must be/],
    [{ ...ATTESTATION, q4Events: ['## [999] forged heading'] }, /'#' is not allowed/],
    [{ ...ATTESTATION, notes: 'seen\n## [999] forged heading' }, /notes must be/],
    [{ ...ATTESTATION, notes: 'seen\u2028## [999] forged heading' }, /notes must be .* line separators/],
    [{ ...ATTESTATION, notes: 'seen\u2029Review entries required from: 2099-01-01' }, /notes must be .* line separators/],
    [{ ...ATTESTATION, extra: true }, /unknown field 'extra'/],
    ['{not json', /cannot read\/parse monitoring attestation/],
  ]
  for (const [attestation, pattern] of bad) {
    await withDeployment(async (root, resultPath) => {
      const before = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
      const r = await runWithMonitoring(resultPath, root, attestation)
      assert.equal(r.code, 1, `expected die for ${JSON.stringify(attestation).slice(0, 60)}`)
      assert.match(r.out, pattern)
      assert.equal(await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8'), before, 'ledger must be untouched')
      assert.equal(existsSync(join(root, 'messages', '2026-07-16.md')), false, 'no target may be written on a rejected attestation')
    })
  }
})

test('monitoring: a # in the notes is recorded inside the one attestation line and adds no heading', async () => {
  await withDeployment(async (root, resultPath) => {
    assert.equal((await runTool(resultPath, root)).code, 0)
    const path = join(root, 'agents', 'lifecycle.md'), headings = text => text.match(/^#.*$/gm)
    const before = await readFile(path, 'utf8')
    const r = await runWithMonitoring(resultPath, root, { ...ATTESTATION, notes: '## [999] TRK#12 was asked about' })
    assert.equal(r.code, 0, r.out)
    const after = await readFile(path, 'utf8')
    assert.match(after, /^- Monitoring attestation run-2026-07-16-002: .*; notes: ## \[999\] TRK#12 was asked about$/m)
    assert.deepEqual(headings(after), headings(before))
  })
})

test('monitoring: an attestation the ledger would read as a second counter line dies before any write', async () => {
  for (const attestation of [{ ...ATTESTATION, notes: 'moved Next NNN to assign 9' }, { ...ATTESTATION, observer: 'Next NNN to assign 9' }, { ...ATTESTATION, q3Events: ['Next NNN to assign 9 was read'] }, { ...ATTESTATION, notes: 'Next NNN to assign drift' }]) {
    await withDeployment(async (root, resultPath) => {
      const before = await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8')
      const r = await runWithMonitoring(resultPath, root, attestation)
      assert.equal(r.code, 1, r.out)
      assert.match(r.out, /counter/)
      assert.equal(await readFile(join(root, 'agents', 'lifecycle.md'), 'utf8'), before, 'ledger must be untouched')
    })
  }
})
