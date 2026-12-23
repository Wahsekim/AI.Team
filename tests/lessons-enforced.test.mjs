// A rule clause retired because a check enforces it: the check must refuse its counter-example and pass its control.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, renameSync, cpSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { enforcedFailures } from '../src/lessons/enforced.mjs'

const CLAUSE = 'Every brief names the file the worker may not touch.'
const ENTRY = { lesson: 'L26', clause: CLAUSE, owningFile: 'agents/pm.local.md', check: ['node', 'checks/no-marker.mjs'], refuses: 'agents/enforced/L26-refused.json', passes: 'agents/enforced/L26-passes.json', says: 'UNTOUCHABLE_FILE_UNNAMED' }
const CHECK = "import { readFileSync } from 'node:fs'\nif (JSON.parse(readFileSync(process.argv[2], 'utf8')).marker) { console.error('UNTOUCHABLE_FILE_UNNAMED'); process.exit(1) }\n"

const write = (root, rel, content) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), content)
}
const team = (t, { entries = [ENTRY], index = '- L26 - active - briefs name the untouchable file (owning file: agents/pm.local.md)\n', check = CHECK } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'lessons-enforced-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, 'agents/lessons.md', `# Lessons Index\n\n${index}`)
  write(root, 'agents/pm.local.md', '# PM rules of this team\n')
  write(root, 'checks/no-marker.mjs', check)
  write(root, ENTRY.refuses, '{"marker": true}\n')
  write(root, ENTRY.passes, '{"marker": false}\n')
  write(root, 'agents/lessons-enforced.json', JSON.stringify({ schemaVersion: 1, enforced: entries }))
  return root
}
const failsWith = (result, pattern) => {
  assert.equal(result.failures.length, 1, JSON.stringify(result.failures))
  assert.match(result.failures[0], pattern)
  return result.failures[0]
}
const restores = message => {
  assert.match(message, /^L26: /)
  assert.match(message, /until the check is repaired this rule is in force as text again/)
  assert.ok(message.includes(`agents/pm.local.md: ${CLAUSE}`), message)
}

test('a check that refuses its counter-example and passes its control is enforced', t => {
  assert.deepEqual(enforcedFailures(team(t)), { count: 1, failures: [] })
})

test('no file and an empty list enforce nothing and fail nothing', t => {
  const root = team(t, { entries: [] })
  assert.deepEqual(enforcedFailures(root), { count: 0, failures: [] })
  rmSync(join(root, 'agents/lessons-enforced.json'))
  assert.deepEqual(enforcedFailures(root), { count: 0, failures: [] })
})

test('a deleted check restores its clause', t => {
  const root = team(t)
  rmSync(join(root, 'checks/no-marker.mjs'))
  restores(failsWith(enforcedFailures(root), /checks\/no-marker\.mjs does not exist/))
})

test('a check that accepts its counter-example, or refuses its control, restores its clause', t => {
  restores(failsWith(enforcedFailures(team(t, { check: 'process.exit(0)\n' })), /accepted its counter-example agents\/enforced\/L26-refused\.json/))
  restores(failsWith(enforcedFailures(team(t, { check: "console.log('UNTOUCHABLE_FILE_UNNAMED'); process.exit(1)\n" })), /refused its control agents\/enforced\/L26-passes\.json \(exit 1\)/))
})

test('a check over its time limit restores its clause', t => {
  const root = team(t, { check: 'setTimeout(() => {}, 5000)\n' })
  restores(failsWith(enforcedFailures(root, { timeoutMs: 200 }), /timed out after 200 ms on agents\/enforced\/L26-refused\.json/))
})

test('a lesson missing from the index, or retired there, restores its clause', t => {
  restores(failsWith(enforcedFailures(team(t, { index: '- L27 - active - another rule (owning file: agents/pm.md)\n' })), /the lesson is not on the index agents\/lessons\.md/))
  for (const status of ['obsolete', 'archived', 'superseded-by-L30']) {
    const index = `- L26 - ${status} - briefs name the untouchable file (owning file: agents/pm.local.md)\n`
    restores(failsWith(enforcedFailures(team(t, { index })), new RegExp(`the lesson is ${status} on the index`)))
  }
})

test('an interpreter other than node or bash is refused', t => {
  restores(failsWith(enforcedFailures(team(t, { entries: [{ ...ENTRY, check: ['python3', 'checks/no-marker.mjs'] }] })), /check\[0\] must be node or bash/))
})

test('a path outside the team root is refused, by absolute path, by .. or through a link', t => {
  for (const passes of ['/etc/hosts', '../outside.json', 'agents/../../outside.json']) {
    restores(failsWith(enforcedFailures(team(t, { entries: [{ ...ENTRY, passes }] })), /must be a relative path inside the team root/))
  }
  const root = team(t)
  const outside = mkdtempSync(join(tmpdir(), 'lessons-enforced-outside-'))
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  writeFileSync(join(outside, 'sample.json'), '{}')
  symlinkSync(join(outside, 'sample.json'), join(root, 'agents/enforced/linked.json'))
  write(root, 'agents/lessons-enforced.json', JSON.stringify({ schemaVersion: 1, enforced: [{ ...ENTRY, passes: 'agents/enforced/linked.json' }] }))
  restores(failsWith(enforcedFailures(root), /agents\/enforced\/linked\.json leads outside the team root/))
})

test('a malformed file fails naming the fix; a malformed entry also prints what it can of its clause', t => {
  const root = team(t)
  for (const [content, pattern] of [
    ['not json', /agents\/lessons-enforced\.json is not JSON/],
    ['{"schemaVersion": 2, "enforced": []}', /schemaVersion must be 1/],
    ['{"schemaVersion": 1}', /enforced must be a list/],
    ['{"schemaVersion": 1, "enforced": [], "extra": 1}', /unknown key: extra/],
  ]) {
    write(root, 'agents/lessons-enforced.json', content)
    const message = failsWith(enforcedFailures(root), pattern)
    assert.match(message, /docs\/lessons-enforced\.md/)
    assert.match(message, /every clause it lists is in force as text again/)
  }
  restores(failsWith(enforcedFailures(team(t, { entries: [{ ...ENTRY, refuses: undefined }] })), /refuses must be a relative path/))
  restores(failsWith(enforcedFailures(team(t, { entries: [{ ...ENTRY, check: ['node'] }] })), /check must be \[interpreter, script, \.\.\.arguments\]/))
  failsWith(enforcedFailures(team(t, { entries: [{ ...ENTRY, lesson: 'L-26' }] })), /^enforced\[0\]: lesson must be an index id such as L26/)
})

test('a counter-example refused for another reason restores the clause: the refusal must say what the entry names', t => {
  const root = team(t)
  writeFileSync(join(root, ENTRY.refuses), '{"marker": tr')
  restores(failsWith(enforcedFailures(root), /refused its counter-example agents\/enforced\/L26-refused\.json without a line that starts with "UNTOUCHABLE_FILE_UNNAMED"/))
  // A crash echoes the source line, with the code in the middle of it: that is not the refusal.
  const narrowed = "import { readFileSync } from 'node:fs'\nconst b = JSON.parse(readFileSync(process.argv[2], 'utf8'))\nif (b.marker && b.tags.includes('code')) { console.error('UNTOUCHABLE_FILE_UNNAMED'); process.exit(1) }\n"
  restores(failsWith(enforcedFailures(team(t, { check: narrowed })), /without a line that starts with "UNTOUCHABLE_FILE_UNNAMED"/))
  const renamed = CHECK.replace("console.error('UNTOUCHABLE_FILE_UNNAMED')", "console.error('UNTOUCHABLE_FILE_UNNAMED_IN_TITLE: US-01')")
  restores(failsWith(enforcedFailures(team(t, { check: renamed })), /without a line that starts with "UNTOUCHABLE_FILE_UNNAMED"/))
  const twoStreams = CHECK.replace("console.error('UNTOUCHABLE_FILE_UNNAMED')", "process.stdout.write('reading'); console.error('UNTOUCHABLE_FILE_UNNAMED: US-01 names no file')")
  assert.deepEqual(enforcedFailures(team(t, { check: twoStreams })), { count: 1, failures: [] }, 'a refusal on one stream is not joined to progress on the other')
  failsWith(enforcedFailures(team(t, { entries: [{ ...ENTRY, says: ' ' }] })), /says must be the text the check prints when it refuses/)
})

test('a register that is a dangling link, a folder or a pipe is a failure, never an empty register and never a wait', t => {
  for (const put of [path => symlinkSync(join(dirname(path), 'gone.json'), path), path => mkdirSync(path), path => execFileSync('mkfifo', [path])]) {
    const root = team(t), path = join(root, 'agents/lessons-enforced.json')
    rmSync(path); put(path)
    failsWith(enforcedFailures(root), /agents\/lessons-enforced\.json is not a file.*every clause it lists is in force as text again/)
  }
})

test('the script and the samples are files, and a script whose name starts with a dash is still run as a script', t => {
  const folder = team(t, { entries: [{ ...ENTRY, check: ['node', 'checks'] }] })
  restores(failsWith(enforcedFailures(folder), /checks is not a file/))
  const dashed = team(t, { entries: [{ ...ENTRY, check: ['node', '-c'] }] })
  renameSync(join(dashed, 'checks/no-marker.mjs'), join(dashed, '-c'))
  assert.deepEqual(enforcedFailures(dashed), { count: 1, failures: [] })
})

test('a check that ignores the request to stop is still ended at its time limit', t => {
  const started = Date.now(), root = team(t, { check: "process.on('SIGTERM', () => {})\nsetInterval(() => {}, 1000)\n" })
  restores(failsWith(enforcedFailures(root, { timeoutMs: 400 }), /timed out after 400 ms/))
  assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`)
})

test('an index that cannot be read restores every clause, each printed', t => {
  const root = team(t)
  rmSync(join(root, 'agents/lessons.md')); mkdirSync(join(root, 'agents/lessons.md'))
  restores(failsWith(enforcedFailures(root), /not on the index/))
})

test('the kit\'s plan-check serves as the check of a clause: its refusal line is the entry\'s says, and it takes the sample last', t => {
  const kit = fileURLToPath(new URL('..', import.meta.url))
  const entry = { ...ENTRY, check: ['node', 'kit/scripts/rw-batch.mjs', 'plan-check', '--instance', '.'], says: 'PLAN_CHECK_REFUSED suite-order' }
  const root = team(t, { entries: [entry] })
  for (const part of ['scripts', 'src', 'config', 'agents/skill-packs']) cpSync(join(kit, part), join(root, 'kit', part), { recursive: true })
  const rest = { estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000 }, methods: { check: 'none' } }, draft = (...tickets) => JSON.stringify({ tickets, verificationCommands: ['pwd'], sensitivePaths: ['src/auth/**'] })
  const ordinary = { ...rest, id: 'US-02', title: 'Sort', goal: 'Sort the list.', acceptance: ['Sorted.'], paths: ['src/a.js'] }, suite = { ...rest, id: 'US-01', title: 'Setup', goal: 'Change the setup.', acceptance: ['Loaded.'], paths: ['tests/setup.js'] }
  write(root, entry.refuses, draft(suite, ordinary))
  write(root, entry.passes, draft(ordinary, suite))
  write(root, 'profiles/plan-checks.json', JSON.stringify({ schemaVersion: 1, suiteWide: { paths: ['tests/setup.js'] }, rules: { 'suite-order': 'refuse' } }))
  assert.deepEqual(enforcedFailures(root), { count: 1, failures: [] })
  write(root, 'profiles/plan-checks.json', JSON.stringify({ schemaVersion: 1, suiteWide: { paths: ['tests/setup.js'] }, rules: { 'suite-order': 'hint' } }))
  restores(failsWith(enforcedFailures(root), /accepted its counter-example/))
})
