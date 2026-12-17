// Tests for scripts/lessons-stats.sh: lesson citation
// counts from lifecycle `- Lessons:` lines, printed to stdout, never written
// into the index; threshold advisories are WARN-only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const exec = promisify(execFile)
const SCRIPT = fileURLToPath(new URL('../scripts/lessons-stats.sh', import.meta.url))
const { digest } = await import(new URL('../src/loop/contracts.mjs', import.meta.url))
const sealed = body => ({ ...body, digest: digest(body) })

// An archived batch as before and commit seal it: `tickets` [{ id, lessons }], `committed` the ids commit made; or, with
// `abandoned`, archived without commit after making the commits of `made` and naming those of `abandoned` in its note.
function archiveBatch(root, runId, { openedAt, tickets, committed, committedAt = openedAt, made, abandoned, batch = b => b, commit = c => c }) {
  const dir = join(root, 'batches', runId)
  mkdirSync(dir, { recursive: true })
  const record = batch(sealed({ schemaVersion: 1, stage: 'batch-open', runId, openedAt, tickets: tickets.map(({ id, lessons }) => ({ id, ...(lessons ? { lessons } : {}) })) }))
  writeFileSync(join(dir, 'batch.json'), JSON.stringify(record))
  const shas = ids => ids.map((ticket, i) => ({ ticket, sha: String(i).repeat(40) }))
  if (committed) writeFileSync(join(dir, 'commit.json'), JSON.stringify(commit(sealed({ schemaVersion: 1, stage: 'batch-committed', runId, batchDigest: record.digest, committedAt, commits: shas(committed) }))))
  if (abandoned) {
    writeFileSync(join(dir, 'commits.json'), JSON.stringify({ runId, commits: shas(made) }))
    const named = shas(made).filter(({ ticket }) => abandoned.includes(ticket)).map(({ ticket, sha }) => `${ticket} ${sha.slice(0, 8)}`)
    writeFileSync(join(dir, 'abandoned.json'), JSON.stringify(sealed({ schemaVersion: 1, stage: 'batch-archived-without-commit', runId, archivedAt: committedAt, commitsMade: named })))
  }
}

const entry = (n, role, roleId, lessons, at = '2026-11-05T00:00:00Z') => [
  `## [${String(n).padStart(3, '0')}] ${role} (${roleId})${at ? ` - ${at}` : ''}`,
  '- Ticket: T1',
  '- Status: completed',
  ...(lessons === undefined ? [] : [`- Lessons: ${lessons}`]),
  '',
].join('\n')

function makeRoot({ index, active, archive }) {
  const root = mkdtempSync(join(tmpdir(), 'lessons-stats-'))
  mkdirSync(join(root, 'agents', 'archive'), { recursive: true })
  writeFileSync(join(root, 'agents', 'lessons.md'), `# Lessons Index\n\n## Index\n\n${index}`)
  writeFileSync(join(root, 'agents', 'lifecycle.md'), `# Agent Lifecycle Log\n\n## Counter\n\nNext NNN to assign: **999**\n\n---\n\n${active}`)
  if (archive) writeFileSync(join(root, 'agents', 'archive', 'lifecycle-001_002.md'), archive)
  return root
}

const INDEX = [
  '- L01 - active - estimate before dispatch (owning file: agents/pm.md)',
  '- L02 - candidate - QA cites exact exit codes (owning file: agents/qa.md)',
  '- L03 - active - never trust self-report (owning file: _shared/meta-rules.md)',
  '- L04 - folded-M4 - dual-record divergence (owning file: _shared/meta-rules.md)',
  '',
].join('\n')

test('counts distinct citing entries, roles and last entry per lesson', async () => {
  const root = makeRoot({
    index: INDEX,
    active: [
      entry(3, 'QA', 'qa', 'L02, L01'),
      entry(4, 'Implementer', 'implementer', 'L01'),
      entry(5, 'Implementer', 'implementer', 'L01, L01'), // same entry twice counts once
      entry(6, 'Coach', 'coach', 'none'),
      entry(7, 'QA', 'qa'),
    ].join('\n'),
    archive: [entry(1, 'QA', 'qa', 'L01'), entry(2, 'QA', 'qa', 'L02')].join('\n'),
  })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^L01 active cited=4 roles=2 last=\[005\] lifecycle=4 batches=0 lastBatch=none$/m)
  assert.match(stdout, /^L02 candidate cited=2 roles=1 last=\[003\] lifecycle=2 batches=0 lastBatch=none$/m)
  assert.match(stdout, /^L03 active cited=0 roles=0 last=none lifecycle=0 batches=0 lastBatch=none$/m)
  assert.match(stdout, /^L04 folded-M4 cited=0 roles=0 last=none lifecycle=0 batches=0 lastBatch=none$/m)
  assert.match(stdout, /LESSONS-STATS-OK/)
})

test('candidate with >=2 distinct citing entries gets a promote advisory', async () => {
  const root = makeRoot({
    index: INDEX,
    active: [entry(1, 'QA', 'qa', 'L02'), entry(2, 'QA', 'qa', 'L02')].join('\n'),
  })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^WARN - promote: L02 candidate cited=2 \(>=2 distinct entries\)/m)
})

test('>=5 citations across >=2 roles gets a fold advisory', async () => {
  const root = makeRoot({
    index: INDEX,
    active: [1, 2, 3, 4].map(n => entry(n, 'QA', 'qa', 'L01')).concat(entry(5, 'Coach', 'coach', 'L01')).join('\n'),
  })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^WARN - fold: L01 cited=5 roles=2/m)
})

test('active lesson uncited in the last 30 entries gets a stale advisory, only once 30 exist', async () => {
  const thirty = Array.from({ length: 30 }, (_, i) => entry(i + 1, 'QA', 'qa', i === 0 ? 'L01' : 'none')).join('\n')
  const root = makeRoot({ index: INDEX, active: thirty })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^WARN - stale: L03 active uncited in last 30 dispatches/m)
  assert.doesNotMatch(stdout, /WARN - stale: L01/) // cited within the window
  assert.doesNotMatch(stdout, /WARN - stale: L04/) // folded, not active

  const few = makeRoot({ index: INDEX, active: entry(1, 'QA', 'qa', 'none') })
  const r2 = await exec('bash', [SCRIPT, few])
  assert.doesNotMatch(r2.stdout, /WARN - stale/)
})

test('the stale window runs across a rotation: the last 30 dispatches, archived ones included', async () => {
  const run = (from, to, cited) => Array.from({ length: to - from + 1 }, (_, i) => entry(from + i, 'QA', 'qa', from + i === cited ? 'L01' : 'none')).join('\n')
  const outside = makeRoot({ index: INDEX, archive: run(1, 28, 1), active: run(29, 31) })
  const first = await exec('bash', [SCRIPT, outside])
  assert.match(first.stdout, /^WARN - stale: L03 active uncited in last 30 dispatches/m)
  assert.match(first.stdout, /^WARN - stale: L01 active uncited in last 30 dispatches/m, 'cited only in entry 1, the 31st from the end')
  const inside = makeRoot({ index: INDEX, archive: run(1, 28, 5), active: run(29, 31) })
  const second = await exec('bash', [SCRIPT, inside])
  assert.doesNotMatch(second.stdout, /WARN - stale: L01/, 'an archived citation inside the window counts')
  assert.match(second.stdout, /^WARN - stale: L03/m)
})

test('citation of a lesson missing from the index is reported; tokens inside words are not', async () => {
  const root = makeRoot({ index: INDEX, active: entry(1, 'QA', 'qa', 'L77, HTML100') })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^WARN - unknown: L77 cited in \[001\] but not in the index/m)
  assert.doesNotMatch(stdout, /L100/)
})

test('a Lessons line before any entry header is ignored, and a root path with spaces works', async () => {
  const root = makeRoot({ index: INDEX, active: '- Lessons: L01\n\n' + entry(1, 'QA', 'qa', 'L01'), archive: '- Lessons: L01\n' })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^L01 active cited=1 roles=1 last=\[001\] lifecycle=1 batches=0 lastBatch=none$/m)
  const spaced = join(mkdtempSync(join(tmpdir(), 'lessons stats ')), 'my kit')
  mkdirSync(join(spaced, 'agents'), { recursive: true })
  writeFileSync(join(spaced, 'agents', 'lessons.md'), INDEX)
  writeFileSync(join(spaced, 'agents', 'lifecycle.md'), entry(1, 'QA', 'qa', 'L01'))
  const r2 = await exec('bash', [SCRIPT, spaced])
  assert.match(r2.stdout, /^L01 active cited=1 roles=1 last=\[001\] lifecycle=1 batches=0 lastBatch=none$/m)
})

test('a committed ticket of an intact archived batch counts each lesson it names, with where the count came from', async () => {
  const root = makeRoot({ index: INDEX, active: entry(1, 'QA', 'qa', 'L02') })
  archiveBatch(root, 'rw-b', { openedAt: '2026-11-02T00:00:00Z', tickets: [{ id: 'T-3', lessons: ['L02', 'L01'] }, { id: 'T#4', lessons: ['L01'] }], committed: ['T-3', 'T#4'] })
  archiveBatch(root, 'rw-a', { openedAt: '2026-11-01T00:00:00Z', tickets: [{ id: 'T-1', lessons: ['L01'] }, { id: 'T-2' }], committed: ['T-1', 'T-2'] })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^L01 active cited=3 roles=1 last=none lifecycle=0 batches=3 lastBatch=rw-b\/T#4$/m)
  assert.match(stdout, /^L02 candidate cited=2 roles=2 last=\[001\] lifecycle=1 batches=1 lastBatch=rw-b\/T-3$/m)
  assert.match(stdout, /^WARN - promote: L02 candidate cited=2/m)
  assert.match(stdout, /LESSONS-STATS-OK/)
})

test('a ticket not committed, a batch never committed, and a record that is not intact cite nothing', async () => {
  const root = makeRoot({ index: INDEX, active: entry(1, 'QA', 'qa', 'none') })
  archiveBatch(root, 'rw-held', { openedAt: '2026-11-01T00:00:00Z', tickets: [{ id: 'T-1', lessons: ['L02'] }, { id: 'T-2', lessons: ['L02'] }], committed: ['T-2'] })
  archiveBatch(root, 'rw-open', { openedAt: '2026-11-02T00:00:00Z', tickets: [{ id: 'T-3', lessons: ['L02'] }] })
  archiveBatch(root, 'rw-edited', { openedAt: '2026-11-03T00:00:00Z', tickets: [{ id: 'T-4' }], committed: ['T-4'], batch: b => ({ ...b, tickets: [{ id: 'T-4', lessons: ['L02'] }] }) })
  archiveBatch(root, 'rw-other', { openedAt: '2026-11-04T00:00:00Z', tickets: [{ id: 'T-5', lessons: ['L02'] }], committed: ['T-5'], commit: ({ digest: _, ...c }) => sealed({ ...c, batchDigest: 'sha256:' + '0'.repeat(64) }) })
  mkdirSync(join(root, 'batches', 'rw-broken'))
  writeFileSync(join(root, 'batches', 'rw-broken', 'batch.json'), '{ not json')
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^L02 candidate cited=1 roles=1 last=none lifecycle=0 batches=1 lastBatch=rw-held\/T-2$/m)
  assert.doesNotMatch(stdout, /WARN - promote/)
})

test('a batch archived without commit counts the tickets its sealed note names as committed', async () => {
  const root = makeRoot({ index: INDEX, active: entry(1, 'QA', 'qa', 'none') })
  archiveBatch(root, 'rw-a', { openedAt: '2026-11-01T00:00:00Z', tickets: [{ id: 'T-1', lessons: ['L02'] }, { id: 'T-2', lessons: ['L02'] }], made: ['T-1', 'T-2'], abandoned: ['T-1'] })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^L02 candidate cited=1 roles=1 last=none lifecycle=0 batches=1 lastBatch=rw-a\/T-1$/m)
})

test('a ticket committed after the stale window opened keeps its lesson from going stale; one committed before does not', async () => {
  const thirty = Array.from({ length: 30 }, (_, i) => entry(i + 1, 'QA', 'qa', 'none')).join('\n')
  const root = makeRoot({ index: INDEX, active: thirty })
  archiveBatch(root, 'rw-new', { openedAt: '2026-11-05T00:00:00Z', committedAt: '2026-11-06T00:00:00.000Z', tickets: [{ id: 'T-1', lessons: ['L01'] }], committed: ['T-1'] })
  archiveBatch(root, 'rw-old', { openedAt: '2026-11-01T00:00:00Z', committedAt: '2026-11-01T00:00:00.000Z', tickets: [{ id: 'T-2', lessons: ['L03'] }], committed: ['T-2'] })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.doesNotMatch(stdout, /WARN - stale: L01/)
  assert.match(stdout, /^WARN - stale: L03 active uncited in last 30 dispatches/m)
  assert.doesNotMatch(stdout, /stale-unknown/)
})

// `count` QA entries; `at(n)` is entry n's heading time (null: none), `lessons(n)` its Lessons line.
const qaEntries = (count, { at = () => '2026-11-05T00:00:00Z', lessons = () => 'none' } = {}) =>
  Array.from({ length: count }, (_, i) => entry(i + 1, 'QA', 'qa', lessons(i + 1), at(i + 1))).join('\n')

test('a window with no time on any entry cannot place batch citations: stale-unknown, not stale; an uncited lesson is still stale', async () => {
  const root = makeRoot({ index: INDEX, active: qaEntries(30, { at: () => null }) })
  archiveBatch(root, 'rw-new', { openedAt: '2026-11-05T00:00:00Z', committedAt: '2026-11-06T00:00:00.000Z', tickets: [{ id: 'T-1', lessons: ['L01'] }], committed: ['T-1'] })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^WARN - stale-unknown: L01 active .*30 dispatches.*not grounds to retire/m)
  assert.doesNotMatch(stdout, /WARN - stale: L01/)
  assert.match(stdout, /^WARN - stale: L03 active uncited in last 30 dispatches/m)
  assert.doesNotMatch(stdout, /stale-unknown: L03/)
})

test('with no time on the oldest entry of the window, the first later time bounds it: a batch after it is a hit, one before it is unknown', async () => {
  const root = makeRoot({ index: INDEX, active: qaEntries(30, { at: n => (n < 5 ? null : '2026-11-05T00:00:00Z') }) })
  archiveBatch(root, 'rw-new', { openedAt: '2026-11-05T00:00:00Z', committedAt: '2026-11-06T00:00:00.000Z', tickets: [{ id: 'T-1', lessons: ['L01'] }], committed: ['T-1'] })
  archiveBatch(root, 'rw-old', { openedAt: '2026-11-01T00:00:00Z', committedAt: '2026-11-04T00:00:00.000Z', tickets: [{ id: 'T-2', lessons: ['L03'] }], committed: ['T-2'] })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.doesNotMatch(stdout, /WARN - stale(-unknown)?: L01/)
  assert.match(stdout, /^WARN - stale-unknown: L03 active /m)
  assert.doesNotMatch(stdout, /WARN - stale: L03/)
})

test('a batch citation with no time is unknown, unless another batch citation of the lesson falls inside the window', async () => {
  const root = makeRoot({ index: INDEX, active: qaEntries(30) })
  archiveBatch(root, 'rw-untimed', { openedAt: '2026-11-01T00:00:00Z', committedAt: '', tickets: [{ id: 'T-1', lessons: ['L01', 'L03'] }], committed: ['T-1'] })
  archiveBatch(root, 'rw-new', { openedAt: '2026-11-05T00:00:00Z', committedAt: '2026-11-06T00:00:00.000Z', tickets: [{ id: 'T-2', lessons: ['L03'] }], committed: ['T-2'] })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^L01 active cited=1 roles=1 last=none lifecycle=0 batches=1 lastBatch=rw-untimed\/T-1$/m)
  assert.match(stdout, /^WARN - stale-unknown: L01 active /m)
  assert.doesNotMatch(stdout, /WARN - stale: L01/)
  assert.doesNotMatch(stdout, /WARN - stale(-unknown)?: L03/)
})

test('the stale window is the last 30 entries, and nothing is judged before 30 exist', async () => {
  const run = async active => (await exec('bash', [SCRIPT, makeRoot({ index: INDEX, active })])).stdout
  assert.doesNotMatch(await run(qaEntries(29)), /WARN - stale/)
  const thirty = await run(qaEntries(30, { lessons: n => (n === 1 ? 'L01' : 'none') }))
  assert.doesNotMatch(thirty, /WARN - stale(-unknown)?: L01/)
  assert.match(thirty, /^WARN - stale: L03 /m)
  const thirtyOne = await run(qaEntries(31, { lessons: n => ({ 1: 'L01', 2: 'L03' })[n] ?? 'none' }))
  assert.match(thirtyOne, /^WARN - stale: L01 active uncited in last 30 dispatches/m)
  assert.doesNotMatch(thirtyOne, /WARN - stale(-unknown)?: L03/)
})

test('a lesson a committed ticket names that the index no longer holds is reported with its batch', async () => {
  const root = makeRoot({ index: INDEX, active: entry(1, 'QA', 'qa', 'none') })
  archiveBatch(root, 'rw-a', { openedAt: '2026-11-01T00:00:00Z', tickets: [{ id: 'T-1', lessons: ['L77'] }], committed: ['T-1'] })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /^WARN - unknown: L77 cited in \[batch rw-a\/T-1\] but not in the index/m)
})

test('empty index is reported without failing', async () => {
  const root = makeRoot({ index: '<!-- none yet -->\n', active: entry(1, 'QA', 'qa', 'none') })
  const { stdout } = await exec('bash', [SCRIPT, root])
  assert.match(stdout, /no lessons in index/)
  assert.match(stdout, /LESSONS-STATS-OK/)
})

// The kit ships ledgers as seeds only (ADR 0009); a root seeded from them must run clean.
test('ledgers freshly seeded from the kit templates run clean', async () => {
  const KIT = fileURLToPath(new URL('..', import.meta.url))
  const root = mkdtempSync(join(tmpdir(), 'lessons-stats-seeded-'))
  try {
    mkdirSync(join(root, 'agents'))
    for (const name of ['lessons', 'lifecycle']) copyFileSync(join(KIT, `agents/${name}.template.md`), join(root, `agents/${name}.md`))
    const { stdout } = await exec('bash', [SCRIPT, root])
    assert.match(stdout, /LESSONS-STATS-OK/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('missing files and unknown flags fail fast', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'lessons-stats-empty-'))
  for (const args of [[empty], ['--bogus']]) {
    try {
      await exec('bash', [SCRIPT, ...args])
      assert.fail('expected exit 1')
    } catch (e) {
      assert.equal(e.code, 1)
      assert.match(String(e.stdout), /FAIL - /)
    }
  }
})
