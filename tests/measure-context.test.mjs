// Tests for scripts/measure-context.sh (remediation plan P1-05):
// ratchet behavior — pass within budget, fail when a set exceeds it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)
const SCRIPT = fileURLToPath(new URL('../scripts/measure-context.sh', import.meta.url))
const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('kit is within the recorded context budgets', async () => {
  const { stdout } = await exec('bash', [SCRIPT, ROOT])
  assert.match(stdout, /PASS - PM wake set within budget/)
  assert.match(stdout, /PASS - Worker read set/)
  assert.match(stdout, /PASS - Router\/Worker runbook within budget/)
  assert.match(stdout, /CONTEXT-BUDGETS-OK/)
})

test('exceeding a budget exits 1 (ratchet)', async () => {
  try {
    await exec('bash', [SCRIPT, '--budget-pm', '100', ROOT])
    assert.fail('expected nonzero exit when budget is exceeded')
  } catch (e) {
    assert.equal(e.code, 1)
    assert.match(String(e.stdout), /CONTEXT-BUDGET-EXCEEDED/)
  }
})

test('a runbook over its budget exits 1 (ratchet)', async () => {
  try {
    await exec('bash', [SCRIPT, '--budget-runbook', '100', ROOT])
    assert.fail('expected nonzero exit when the runbook budget is exceeded')
  } catch (e) {
    assert.equal(e.code, 1)
    assert.match(String(e.stdout), /FAIL - Router\/Worker runbook exceeds its context budget/)
    assert.match(String(e.stdout), /CONTEXT-BUDGET-EXCEEDED \(1 set\(s\)\)/)
  }
})

test('unknown flag fails fast', async () => {
  try {
    await exec('bash', [SCRIPT, '--bogus', ROOT])
    assert.fail('expected nonzero exit for unknown flag')
  } catch (e) {
    assert.equal(e.code, 1)
    assert.match(String(e.stdout), /FAIL - args/)
  }
})

// Review 2026-11-12 R4: a two-root instance reads most of its closure from kit/.
import { mkdtempSync, mkdirSync, cpSync, rmSync, readFileSync, writeFileSync, appendFileSync, realpathSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { draftRequest } from '../src/router-worker/request.mjs'
import { fixture } from './fixtures/router-worker/standing-team.mjs'

function instance(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'measure-two-root-'))), kit = join(root, 'kit')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const path of execFileSync('git', ['-C', ROOT, 'ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n')
    .filter(path => path && (path === 'docs/design/router-worker/batch.md' || !/^(tests|docs\/design|\.github)\//.test(path)))) {
    mkdirSync(dirname(join(kit, path)), { recursive: true }); cpSync(join(ROOT, path), join(kit, path))
  }
  const boot = spawnSync('bash', [join(kit, 'scripts/bootstrap-team.sh'), '--mode', 'router-worker', '--project-name', 'Meter Fixture', root], { encoding: 'utf8' })
  assert.equal(boot.status, 0, boot.stdout + boot.stderr)
  // The install writes the roster and the wrappers; one of each stands in for them.
  writeFileSync(join(root, 'agents/roster.md'), '# Roster\n')
  mkdirSync(join(root, '.claude/agents'), { recursive: true })
  writeFileSync(join(root, '.claude/agents/meter-fixture-architect.md'), '---\nname: "meter-fixture-architect"\n---\n\nRead agents/architect.md, profiles/project.md and profiles/stack.md.\n')
  return { root, kit, measure: (...args) => spawnSync('bash', [join(kit, 'scripts/measure-context.sh'), ...args, root], { encoding: 'utf8' }) }
}

test('two-root: required reads that live in kit/ are counted, and both primers are in the PM set', t => {
  const f = instance(t), run = f.measure('--budget-pm', '60000', '--budget-worker', '60000')
  assert.equal(run.status, 0, run.stdout)
  assert.doesNotMatch(run.stdout, /\(missing\)/)
  for (const path of ['kit/agents/pm.md', 'kit/agents/_shared/meta-rules.md', 'kit/docs/workflow-catalog.md', 'kit/CLAUDE.md', 'kit/agents/architect.md', 'kit/docs/design/router-worker/batch.md'])
    assert.match(run.stdout, new RegExp(`~ *\\d+ tok  ${path.replace(/[.]/g, '\\.')}\\n`), `${path} is counted`)
  for (const path of ['CLAUDE.md', 'charter.md', 'profiles/project.md', 'agents/lessons.md', '.claude/agents/meter-fixture-architect.md'])
    assert.match(run.stdout, new RegExp(`tok  ${path.replace(/[.]/g, '\\.')}\\n`), `${path} is read from the instance`)
  assert.match(run.stdout, /Worker read set \(\.claude\/agents\/meter-fixture-architect\.md\)/)
  assert.match(run.stdout, /RESULT: CONTEXT-BUDGETS-OK/)
})

test('two-root: a missing required file fails the measurement instead of being skipped', t => {
  const f = instance(t); rmSync(join(f.kit, 'agents/pm.md'))
  const run = f.measure('--budget-pm', '60000', '--budget-worker', '60000')
  assert.equal(run.status, 1, run.stdout)
  assert.match(run.stdout, /FAIL - .*agents\/pm\.md/); assert.match(run.stdout, /RESULT: CONTEXT-MEASUREMENT-INCOMPLETE/)
  assert.doesNotMatch(run.stdout, /CONTEXT-BUDGETS-OK/)
})

test('two-root: an oversized kit-only policy trips the ratchet', t => {
  const f = instance(t), within = f.measure('--budget-pm', '60000', '--budget-worker', '60000')
  assert.equal(within.status, 0, within.stdout)
  appendFileSync(join(f.kit, 'agents/_shared/meta-rules.md'), 'x'.repeat(400000))
  const run = f.measure('--budget-pm', '60000', '--budget-worker', '60000')
  assert.equal(run.status, 1, run.stdout); assert.match(run.stdout, /RESULT: CONTEXT-BUDGET-EXCEEDED/)
})

test('a missing required file also fails in a single-root kit', t => {
  const f = instance(t), run = spawnSync('bash', [join(f.kit, 'scripts/measure-context.sh'), f.kit], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stdout)
  rmSync(join(f.kit, 'docs/workflow-catalog.md'))
  const broken = spawnSync('bash', [join(f.kit, 'scripts/measure-context.sh'), f.kit], { encoding: 'utf8' })
  assert.equal(broken.status, 1, broken.stdout); assert.match(broken.stdout, /RESULT: CONTEXT-MEASUREMENT-INCOMPLETE/)
})

const INSTALLED = duty => [`.claude/agents/project-worker-${duty}.md`, `agents/worker-${duty}.md`, 'agents/router-worker-contract.md']
test('before the install, in a kit and in an instance, the sets are those of the workers the install writes, whole, and no roster is asked for', t => {
  const f = instance(t); rmSync(join(f.root, 'agents/roster.md')); rmSync(join(f.root, '.claude/agents'), { recursive: true })
  for (const root of [f.kit, f.root]) {
    const run = spawnSync('bash', [join(f.kit, 'scripts/measure-context.sh'), '--budget-pm', '60000', root], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stdout); assert.doesNotMatch(set(run.stdout, 'PM wake set'), /roster/)
    const shared = ['charter', 'profiles/project', 'profiles/stack', 'agents/_shared/meta-rules', 'agents/_shared/verify-discipline', 'agents/lessons']
    for (const [duty, files] of Object.entries({ exec: [...shared, 'agents/_shared/browser-access'], check: [...shared, 'agents/_shared/browser-access'], guard: [...shared, 'agents/chaos'] })) {
      const block = set(run.stdout, `Worker read set (worker-${duty} `)
      assert.deepEqual([...block.matchAll(/tok  (\S+)\n/g)].map(m => m[1].replace(/^kit\//, '').replace(/(\.template)?\.md$/, '')), files, duty)
      assert.deepEqual([...block.matchAll(/tok  (\S+) \(generated\)\n/g)].map(m => m[1]), INSTALLED(duty), duty)
    }
  }
  rmSync(join(f.kit, 'agents/chaos.md'))
  const broken = spawnSync('bash', [join(f.kit, 'scripts/measure-context.sh'), f.kit], { encoding: 'utf8' })
  assert.equal(broken.status, 1, broken.stdout); assert.match(broken.stdout, /FAIL - required file not found: agents\/chaos\.md/)
})

// The Router/Worker team the owner installs from the kit's own request, for a project with a UI.
function installed(t) {
  const f = fixture(t), path = join(f.root, 'profiles/project.md'), text = f.read('profiles/project.md'), states = /workflow_status:\n[\s\S]*?```/.exec(text)[0]
  writeFileSync(path, text.replace(/^(\s*slug:\s*)"[^"]*"/m, '$1"project"')
    .replace(states, `workflow_status:\n${Array.from({ length: 32 }, (_, i) => `  WF-${String(i).padStart(2, '0')}: "enabled"`).join('\n')}\n\`\`\``))
  writeFileSync(join(f.root, 'agents/_shared/browser-access.md'), readFileSync(join(f.kit, 'agents/_shared/browser-access.template.md'), 'utf8').replace(/\{\{[^}]*\}\}/g, 'fixture-answer'))
  const drafted = draftRequest({ teamRoot: f.kit, instanceRoot: f.root, ui: true }); assert.equal(drafted.errors, undefined, JSON.stringify(drafted.errors))
  const applied = f.apply('router-worker', drafted.request); assert.equal(applied.errors, undefined, JSON.stringify(applied.errors))
  return Object.fromEntries(['exec', 'check', 'guard'].map(duty => [duty, INSTALLED(duty).map(name => [name, Buffer.byteLength(f.read(name))])]))
}
test('before the install, the generated files count at the size they have in an installed team, and what takes that team over the budget fails the kit', t => {
  const live = installed(t), { kit } = instance(t), measure = () => spawnSync('bash', [join(kit, 'scripts/measure-context.sh'), kit], { encoding: 'utf8' })
  const before = measure(); assert.equal(before.status, 0, before.stdout)
  const guard = set(before.stdout, 'Worker read set (worker-guard '), tokens = sizes => sizes.reduce((sum, bytes) => sum + Math.floor(bytes / 4), 0)
  const total = tokens([...guard.matchAll(/(\d+) bytes .*tok  \S+\n/g)].map(m => Number(m[1]))) + tokens(live.guard.map(([, bytes]) => bytes))
  const growth = 'x'.repeat((10000 - total + 1) * 4)
  for (const [what, file, anchor] of [['the contract', 'draft.mjs', 'Retain the original charter and M1-M6;'], ['the activation text alone', 'switch.mjs', 'confirmed by the owner at its install']]) {
    const source = join(kit, 'src/router-worker', file), text = readFileSync(source, 'utf8'); assert.equal(text.split(anchor).length, 2, what)
    writeFileSync(source, text.replace(anchor, `${anchor}${growth}`))
    const run = measure(); writeFileSync(source, text)
    assert.equal(run.status, 1, `${what} grew by ${growth.length} bytes\n${run.stdout}`); assert.match(run.stdout, /FAIL - Worker read set \(worker-guard .* exceeds its context budget/, what)
  }
  for (const duty of ['exec', 'check', 'guard'])
    assert.deepEqual([...set(before.stdout, `Worker read set (worker-${duty} `).matchAll(/(\d+) bytes .*tok  (\S+) \(generated\)\n/g)].map(m => [m[2], Number(m[1])]), live[duty], duty)
})

test('before the install, growth of any of the three generated files past the budget fails the kit', t => {
  const f = instance(t), source = join(f.kit, 'src/router-worker/draft.mjs'), text = readFileSync(source, 'utf8')
  for (const [name, anchor] of [['wrapper', 'Do not run from this draft. Runtime'], ['role file', 'This is an inactive deployment draft.'], ['contract', 'INACTIVE DRAFT. Retain']]) {
    assert.equal(text.split(anchor).length, 2, name)
    writeFileSync(source, text.replace(anchor, `${'x'.repeat(40000)} ${anchor}`))
    const run = spawnSync('bash', [join(f.kit, 'scripts/measure-context.sh'), f.kit], { encoding: 'utf8' })
    assert.equal(run.status, 1, `${name}\n${run.stdout}`)
    for (const duty of ['exec', 'check', 'guard']) assert.match(set(run.stdout, `Worker read set (worker-${duty} `), /exceeds its context budget: .*; largest file: \S+ \(generated\) /, `${name}, ${duty}`)
  }
})

test('two-root: the PM set counts the roster and the decision index it is told to read, and their growth', t => {
  const f = instance(t), pm = run => Number(run.stdout.match(/== PM wake set ==[\s\S]*?TOTAL ~(\d+) tokens/)[1])
  const before = f.measure('--budget-pm', '60000', '--budget-worker', '60000')
  assert.equal(before.status, 0, before.stdout)
  assert.match(before.stdout, /tok  agents\/roster\.md\n/); assert.match(before.stdout, /tok  (kit\/)?decisions\/README\.md\n/)
  appendFileSync(join(f.root, 'agents/roster.md'), 'roster note 123\n'.repeat(2000))
  const after = f.measure('--budget-pm', '60000', '--budget-worker', '60000')
  assert.equal(pm(after) - pm(before), 8000)
  const ratchet = f.measure('--budget-pm', String(pm(before) + 7999), '--budget-worker', '60000')
  assert.equal(ratchet.status, 1, ratchet.stdout); assert.match(ratchet.stdout, /FAIL - PM wake set exceeds its context budget/)
})

// A worker set is what its wrapper names: the laundry instance's prose wrappers name no templates.md, and do name charter.md,
// the contract, and a conditional browser-access file (2026-12-08 instance feedback).
const set = (stdout, label) => stdout.split('\n== ').find(block => block.startsWith(label)) ?? ''
test('two-root: a worker set counts the files its wrapper names, and no others', t => {
  const f = instance(t)
  writeFileSync(join(f.root, '.claude/agents/meter-fixture-architect.md'), '---\nname: "meter-fixture-architect"\n---\n\nRead agents/worker-exec.md, agents/router-worker-contract.md, charter.md, profiles/stack.md, kit/agents/_shared/meta-rules.md and the relevant agents/lessons.md index lines.\n\nRead agents/_shared/browser-access.md for real UI verification.\n\n- Also read agents/_shared/also.md first.\n\nModel and effort are copied from agents/roster.md.\n')
  for (const name of ['agents/_shared/browser-access.md', 'agents/_shared/also.md', 'agents/worker-exec.md', 'agents/router-worker-contract.md']) writeFileSync(join(f.root, name), `${name}\n`)
  const run = f.measure('--budget-pm', '60000', '--budget-worker', '60000'), worker = set(run.stdout, 'Worker read set (.claude/agents/meter-fixture-architect.md)')
  assert.equal(run.status, 0, run.stdout)
  for (const path of ['.claude/agents/meter-fixture-architect.md', 'agents/worker-exec.md', 'agents/router-worker-contract.md', 'charter.md', 'profiles/stack.md', 'kit/agents/_shared/meta-rules.md', 'agents/lessons.md', 'agents/_shared/browser-access.md', 'agents/_shared/also.md'])
    assert.match(worker, new RegExp(`tok  ${path.replace(/[.]/g, '\\.')}\\n`), `${path} is counted`)
  assert.doesNotMatch(worker, /templates\.md|roster|profiles\/project\.md|verify-discipline/, 'a file the wrapper only mentions is not read')
})

test('two-root: a live Router/Worker team also measures each batch duty\'s frozen rules against their own budget', t => {
  const f = instance(t), before = f.measure('--budget-pm', '60000', '--budget-worker', '60000')
  assert.doesNotMatch(before.stdout, /Batch duty/, 'not live: no duty sets')
  writeFileSync(join(f.root, 'profiles/team-mode.json'), JSON.stringify({ mode: 'router-worker', status: 'live' }))
  for (const name of ['worker-exec', 'worker-check', 'worker-guard', 'router-worker-contract']) writeFileSync(join(f.root, `agents/${name}.md`), `# ${name}\n`)
  const run = f.measure('--budget-pm', '60000', '--budget-worker', '60000')
  assert.equal(run.status, 0, run.stdout)
  const files = { exec: ['worker-exec', 'router-worker-contract', '_shared/meta-rules', '_shared/verify-discipline'], check: ['worker-check', 'router-worker-contract', '_shared/meta-rules', '_shared/verify-discipline'], guard: ['worker-guard', 'router-worker-contract', '_shared/meta-rules', 'chaos'] }
  for (const [duty, names] of Object.entries(files)) {
    const block = set(run.stdout, `Batch duty read set (${duty})`)
    assert.match(block, /TOTAL ~\d+ tokens \(budget 5000\)/, `${duty} is measured against 5000`)
    assert.deepEqual([...block.matchAll(/tok  (\S+)\n/g)].map(m => m[1].replace(/^kit\//, '').replace(/^agents\//, '').replace(/(\.template)?\.md$/, '')), names)
  }
  const over = f.measure('--budget-pm', '60000', '--budget-worker', '60000', '--budget-duty', '100')
  assert.equal(over.status, 1, over.stdout); assert.match(over.stdout, /FAIL - Batch duty read set \(exec\) exceeds its context budget/)
})

// An instance records its own budgets in profiles/context-budget.json; a flag still wins over the file.
const budgets = stdout => Object.fromEntries([...stdout.matchAll(/== (.+?) ==[\s\S]*?TOTAL ~\d+ tokens \(budget (\d+)\)/g)].map(m => [m[1], Number(m[2])]))
test('two-root: profiles/context-budget.json replaces the kit default of each set it names, and a flag overrides the file', t => {
  const f = instance(t), file = join(f.root, 'profiles/context-budget.json'), worker = 'Worker read set (.claude/agents/meter-fixture-architect.md)'
  const plain = f.measure()
  assert.deepEqual(budgets(plain.stdout), { 'PM wake set': 25000, [worker]: 10000, 'Router/Worker runbook': 6000 })
  assert.doesNotMatch(plain.stdout, /Budgets from/)
  writeFileSync(file, JSON.stringify({ worker: 12500 }))
  const raised = f.measure()
  assert.deepEqual(budgets(raised.stdout), { 'PM wake set': 25000, [worker]: 12500, 'Router/Worker runbook': 6000 })
  assert.match(raised.stdout, /^Budgets from profiles\/context-budget\.json: worker=12500$/m)
  writeFileSync(file, JSON.stringify({ pm: 30000, worker: 12500 }))
  const flagged = f.measure('--budget-worker', '11000')
  assert.deepEqual(budgets(flagged.stdout), { 'PM wake set': 30000, [worker]: 11000, 'Router/Worker runbook': 6000 })
  assert.match(flagged.stdout, /^Budgets from profiles\/context-budget\.json: pm=30000$/m)
})

test('two-root: a malformed profiles/context-budget.json fails the run with a line naming the file and the fix', t => {
  const f = instance(t), file = join(f.root, 'profiles/context-budget.json')
  for (const [content, reason] of [
    ['{"pm": 30000,', /is not valid JSON/],
    ['[30000]', /must be a JSON object/],
    ['{"workers": 12500}', /unknown key "workers" \(allowed: pm, worker, runbook, duty\)/],
    ['{"pm": 12.5}', /"pm" must be a positive integer of estimated tokens \(got 12\.5\)/],
    ['{"duty": "5000"}', /"duty" must be a positive integer of estimated tokens \(got "5000"\)/],
    ['{"runbook": 0}', /"runbook" must be a positive integer of estimated tokens \(got 0\)/],
  ]) {
    writeFileSync(file, content)
    const run = f.measure()
    assert.equal(run.status, 1, `${content}\n${run.stdout}`)
    assert.match(run.stdout, /^FAIL - context-budget: profiles\/context-budget\.json /m, content)
    assert.match(run.stdout, reason, content)
    assert.match(run.stdout, /fix the file, or delete it to use the kit defaults/, content)
    assert.doesNotMatch(run.stdout, /== PM wake set ==/, `${content}: nothing is measured against a broken budget file`)
  }
})

test('two-root: a budget file that node cannot parse for any other reason still fails with a FAIL line', t => {
  const f = instance(t), stub = join(f.root, 'stub-bin')
  writeFileSync(join(f.root, 'profiles/context-budget.json'), '{"pm": 30000}\n')
  mkdirSync(stub); writeFileSync(join(stub, 'node'), '#!/bin/sh\nexit 3\n', { mode: 0o755 })
  const run = spawnSync('bash', [join(f.kit, 'scripts/measure-context.sh'), f.root], { encoding: 'utf8', env: { ...process.env, PATH: `${stub}:${process.env.PATH}` } })
  assert.equal(run.status, 1, run.stdout)
  assert.match(run.stdout, /^FAIL - context-budget: profiles\/context-budget\.json could not be read \(node failed or is missing\)$/m)
})

test('two-root: a set over budget names its overage and the largest file the instance owns', t => {
  const f = instance(t)
  appendFileSync(join(f.root, 'agents/roster.md'), 'Synthetic staffing note.\n'.repeat(4400))
  const run = f.measure(), line = run.stdout.match(/FAIL - PM wake set exceeds its context budget: ~(\d+) of 25000 tokens, ~(\d+) over; largest instance-owned file: agents\/roster\.md \(~(\d+) tok\)\n/)
  assert.equal(run.status, 1, run.stdout); assert.ok(line, run.stdout)
  assert.equal(Number(line[2]), Number(line[1]) - 25000)
  const kitOnly = f.measure('--budget-runbook', '10')
  assert.match(kitOnly.stdout, /FAIL - Router\/Worker runbook exceeds its context budget: ~\d+ of 10 tokens, ~\d+ over; no instance-owned file in this set\n/)
})
