// What an escalated ticket's owner to-do shows beside the escalation itself: the saved patch, each finding's rule and place, and the PM's note.
import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { collect } from '../src/dashboard/collect.mjs'
import { render } from '../src/dashboard/render.mjs'
import { digest } from '../src/loop/contracts.mjs'

const HERE = dirname(fileURLToPath(import.meta.url)), SCRIPT = join(HERE, '..', 'scripts/owner-todo.mjs')
const OPTS = { now: new Date('2026-11-25T09:00:00.000Z'), timezone: 'UTC' }, NOTES = 'reviews/escalation-notes.jsonl'
const outcome = (runId, finding, more) => ({ ticket: 'T-7', runId, reviewer: 'security', outcome: 'rejected', finding, ...more })
const REJECTED = { id: 'ESC-T-7-rw-b', kind: 'second-rejection', ticket: 'T-7', reviewer: 'security', runIds: ['rw-a', 'rw-b'], paths: ['src/a.mjs'], at: '2026-11-24T17:00:00.000Z',
  findings: [outcome('rw-a', 'The token is logged.'), outcome('rw-b', 'The token is still logged.')] }
const found = (runId, more) => ({ runId, reviewer: 'security', briefAttempt: 1, ticket: 'T-7', id: 'F-1', rule: 'no-secrets', file: 'src/a.mjs', line: 12, summary: 'The token is logged.', result: 'accepted-by-author', ...more })

function instance(t, { escalations = [REJECTED], findings = [], patches = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dashboard-escalation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(join(HERE, 'fixtures/dashboard/rw-instance'), dir, { recursive: true })
  mkdirSync(join(dir, 'reviews'), { recursive: true })
  lines(dir, 'reviews/escalations.jsonl', escalations)
  if (findings.length) lines(dir, 'reviews/findings.jsonl', findings)
  for (const patch of patches) { mkdirSync(dirname(join(dir, patch)), { recursive: true }); writeFileSync(join(dir, patch), 'diff\n') }
  return dir
}
const lines = (dir, file, rows) => appendFileSync(join(dir, file), rows.map(row => JSON.stringify(row) + '\n').join(''))
const todos = dir => collect(dir, OPTS).escalations.value
const html = dir => render(collect(dir, OPTS))
const note = (dir, id, text) => spawnSync(process.execPath, [SCRIPT, 'note', id, '--text', text, '--instance', dir], { encoding: 'utf8' })
const acknowledge = (dir, entry, acknowledgedAt) => lines(dir, 'reviews/acknowledged.jsonl', [{ id: entry.id, escalationDigest: digest(entry), acknowledgedAt, atTerminal: true }])

test('the to-do names the saved patch of the escalated ticket and the batch it is from, held by a review or saved by left', t => {
  const step = (escalations, patches) => todos(instance(t, { escalations, patches }))[0].steps[0].text
  assert.equal(step([REJECTED], ['reviews/held/rw-a/T-7.patch', 'reviews/held/rw-b/T-7.patch', 'reviews/held/rw-b/T-8.patch']),
    'Read what the reviewers found, below. The work of T-7 in batch rw-b is saved in reviews/held/rw-b/T-7.patch.')
  assert.match(step([REJECTED], ['reviews/held/rw-a/T-7.patch']), /in batch rw-a is saved in reviews\/held\/rw-a\/T-7\.patch\.$/)
  const spent = { id: 'ESC-T-7-exhausted-rw-c', kind: 'attempts-exhausted', ticket: 'T-7', tickets: ['T-7'], runIds: ['rw-a', 'rw-b', 'rw-c'], paths: [], at: REJECTED.at }
  assert.equal(step([spent], ['left/rw-c/T-7.patch']),
    'Read the line of ESC-T-7-exhausted-rw-c in pm-decisions.md. The work of T-7 in batch rw-c is saved in left/rw-c/T-7.patch.')
})

test('a saved patch that cannot be looked up leaves out its sentence, and every escalation stays on the page', t => {
  const other = { ...REJECTED, id: 'ESC-T-8-rw-d', ticket: 'T-8', runIds: ['rw-c', 'rw-d'] }
  const dir = instance(t, { escalations: [REJECTED, other], patches: ['reviews/held/rw-b/T-7.patch', 'reviews/held/rw-d/T-8.patch'] }), closed = join(dir, 'reviews/held/rw-b')
  chmodSync(closed, 0o000)
  try {
    assert.deepEqual(todos(dir)?.map(todo => todo.steps[0].text), ['Read what the reviewers found, below.',
      'Read what the reviewers found, below. The work of T-8 in batch rw-d is saved in reviews/held/rw-d/T-8.patch.'])
  } finally { chmodSync(closed, 0o755) }
})

test('a to-do without a saved patch, finding records or a note is what it was before', t => {
  const [todo] = todos(instance(t))
  assert.equal(todo.steps[0].text, 'Read what the reviewers found, below.')
  assert.equal(todo.message, 'rw-a · T-7 · security · rejected: The token is logged.\nrw-b · T-7 · security · rejected: The token is still logged.')
  assert.equal(Object.hasOwn(todo, 'note'), false)
  const outside = { ...REJECTED, ticket: '../../T-7', runIds: ['..', 'rw-b'] }
  assert.equal(todos(instance(t, { escalations: [outside], patches: ['T-7.patch'] }))[0].steps[0].text, 'Read what the reviewers found, below.', 'a path is made of plain ids only')
})

test('each finding shows the rule and the place its record holds, and nothing where the record holds none', t => {
  const message = findings => todos(instance(t, { findings }))[0].message.split('\n')
  assert.deepEqual(message([
    found('rw-a'), found('rw-b', { ticket: 't-7', line: 30 }), found('rw-b', { id: 'F-2', rule: 'no-dead-code', file: 'src/b.mjs', line: 4, result: 'escalated' }),
    found('rw-b', { id: 'F-3', rule: 'withdrawn-rule', result: 'withdrawn' }), found('rw-b', { id: 'F-4', rule: 'other-reviewer', reviewer: 'architect' }), found('rw-c', { rule: 'other-batch' }), found('rw-b', { rule: 'other-ticket', ticket: 'T-8' }),
  ]), [
    'rw-a · T-7 · security · rejected: The token is logged. (no-secrets, src/a.mjs:12)',
    'rw-b · T-7 · security · rejected: The token is still logged. (no-secrets, src/a.mjs:30; no-dead-code, src/b.mjs:4)',
  ])
  const bare = 'rw-a · T-7 · security · rejected: The token is logged.'
  for (const [record, shown] of [
    [{ line: undefined }, `${bare} (no-secrets, src/a.mjs)`], [{ rule: undefined }, `${bare} (src/a.mjs:12)`], [{ file: undefined }, `${bare} (no-secrets)`],
    [{ file: 'src/a.mjs:12' }, `${bare} (no-secrets, src/a.mjs:12)`], [{ rule: null, file: { toString: 1 } }, bare], [{ ticket: { toString: 1 } }, bare],
  ]) assert.equal(message([found('rw-a', record)])[0], shown, JSON.stringify(record))
  assert.match(html(instance(t, { findings: [found('rw-a', { rule: '<b>r</b>' })] })), /\(&lt;b&gt;r&lt;\/b&gt;, src\/a\.mjs:12\)/)
})

test('the PM\'s note on an open escalation is shown escaped under its steps; a second one replaces it and an empty one removes it', t => {
  const dir = instance(t), before = readFileSync(join(dir, 'reviews/escalations.jsonl'), 'utf8')
  const first = note(dir, 'esc-t-7-rw-b', '  Wait for <b>T-9</b> first.  ')
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /ESC-T-7-rw-b/)
  assert.match(html(dir), /<\/ol><\/div><div><div class="section-label">Note from the PM<\/div><p>Wait for &lt;b&gt;T-9&lt;\/b&gt; first\.<\/p><\/div><details/)
  assert.equal(note(dir, REJECTED.id, 'T-9 is merged.').status, 0)
  assert.equal(todos(dir)[0].note, 'T-9 is merged.')
  assert.equal(note(dir, REJECTED.id, '').status, 0)
  assert.equal(Object.hasOwn(todos(dir)[0], 'note'), false)
  assert.ok(!html(dir).includes('Note from the PM'))
  assert.equal(readFileSync(join(dir, NOTES), 'utf8').split('\n').filter(Boolean).length, 3, 'every call is kept')
  assert.equal(readFileSync(join(dir, 'reviews/escalations.jsonl'), 'utf8'), before)
})

test('a note is refused when it is too long, more than one paragraph, or names no open escalation, and nothing is written', t => {
  const dir = instance(t)
  const refused = (id, text, reason) => { const run = note(dir, id, text); assert.equal(run.status, 2); assert.match(run.stderr, reason) }
  refused(REJECTED.id, 'x'.repeat(501), /501 characters.*at most 500/)
  refused(REJECTED.id, 'One.\n\nTwo.', /one paragraph/)
  refused(REJECTED.id, 'One.\n', /one paragraph/)
  refused('ESC-T-1-rw-b', 'Text.', /no open escalation ESC-T-1-rw-b.*open ones: ESC-T-7-rw-b/)
  acknowledge(dir, REJECTED, '2026-11-24T18:00:00.000Z')
  refused(REJECTED.id, 'Text.', /no open escalation ESC-T-7-rw-b.*open ones: none/)
  assert.equal(existsSync(join(dir, NOTES)), false)
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'note', REJECTED.id, '--instance', dir]).status, 2, 'the text is required')
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'list', '--text', 'x', '--instance', dir]).status, 2, 'only note takes a text')
})

test('a note of 500 characters is taken; it stays when a finding is added to the open escalation, and ends with the owner\'s acknowledgement', t => {
  const dir = instance(t), text = 'é'.repeat(500)
  assert.equal(note(dir, REJECTED.id, text).status, 0)
  const added = { ...REJECTED, findings: [...REJECTED.findings, outcome('rw-b', 'No test.', { reviewer: 'architect' })] }
  lines(dir, 'reviews/escalations.jsonl', [added])
  assert.deepEqual(todos(dir).map(todo => [todo.id, todo.note]), [['E2', text]])
  acknowledge(dir, added, new Date(Date.now() + 1000).toISOString())
  lines(dir, 'reviews/escalations.jsonl', [{ ...added, kind: 'held-for-owner', at: '2026-11-25T08:00:00.000Z' }])
  assert.deepEqual(todos(dir).map(todo => [todo.id, todo.note]), [['E3', undefined]])
})

test('a text of one line break is refused and leaves the note; one of spaces only removes it', t => {
  const dir = instance(t)
  assert.equal(note(dir, REJECTED.id, 'Wait for T-9.').status, 0)
  assert.equal(note(dir, REJECTED.id, '\n').status, 2)
  assert.equal(todos(dir)[0].note, 'Wait for T-9.')
  assert.equal(note(dir, REJECTED.id, '  ').status, 0)
  assert.equal(Object.hasOwn(todos(dir)[0], 'note'), false)
})

test('a note ends with an acknowledgement that holds no time, and one set after the escalation is raised again is shown', t => {
  const dir = instance(t)
  assert.equal(note(dir, REJECTED.id, 'Old.').status, 0)
  acknowledge(dir, REJECTED, undefined)
  lines(dir, 'reviews/escalations.jsonl', [{ ...REJECTED, kind: 'held-for-owner', at: '2026-11-25T08:00:00.000Z' }])
  assert.deepEqual(todos(dir).map(todo => [todo.id, todo.note]), [['E2', undefined]])
  assert.equal(note(dir, REJECTED.id, 'New.').status, 0)
  assert.equal(todos(dir)[0].note, 'New.')
})

test('while the acknowledgements are there and cannot be read, no note is shown or taken; one set once they can be read is shown', t => {
  const dir = instance(t), ledger = join(dir, 'reviews/acknowledged.jsonl')
  assert.equal(note(dir, REJECTED.id, 'Old.').status, 0)
  acknowledge(dir, REJECTED, '2026-11-24T18:00:00.000Z')
  lines(dir, 'reviews/escalations.jsonl', [{ ...REJECTED, kind: 'held-for-owner', at: '2026-11-25T08:00:00.000Z' }])
  renameSync(ledger, ledger + '.aside'); mkdirSync(ledger)
  assert.deepEqual(todos(dir).map(todo => [todo.id, todo.note]), [['E2', undefined]])
  const blind = note(dir, REJECTED.id, 'Blind.')
  assert.equal(blind.status, 2); assert.match(blind.stderr, /reviews\/acknowledged\.jsonl cannot be read/)
  rmSync(ledger, { recursive: true }); renameSync(ledger + '.aside', ledger)
  assert.deepEqual(todos(dir).map(todo => [todo.id, todo.note]), [['E2', undefined]])
  assert.equal(note(dir, REJECTED.id, 'New.').status, 0)
  assert.equal(todos(dir)[0].note, 'New.')
})
