// docs/upgrade.md, "Steps": scripts/upgrade.mjs runs steps 2 to 8 and stops where someone is needed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, git } from './fixtures/router-worker/standing-team.mjs'
import { acquireLease, releaseLease } from '../src/router-worker/lease.mjs'

const SCRIPT = fileURLToPath(new URL('../scripts/upgrade.mjs', import.meta.url))
const ENV = { ...process.env, CLAUDE_CODE_EXECPATH: '/versions/9.9.9' }
const head = dir => git(dir, 'rev-parse', 'HEAD').trim()
const write = (root, files) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) } }
const run = (script, ...args) => { const done = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: ENV }); return { code: done.status, out: done.stdout + done.stderr } }

// upstream = the kit's repository; kit/ = a clone the instance pins; the instance is a Git repository with one commit.
function deployed(t) {
  const f = fixture(t, { switched: ['true'] }), upstream = join(f.base, 'upstream')
  renameSync(f.kit, upstream)
  git(upstream, 'init', '-q', '-b', 'trunk'); git(upstream, 'config', 'maintenance.auto', 'false')
  git(upstream, 'add', '-A'); git(upstream, 'commit', '-q', '-m', 'v1')
  git(f.base, 'clone', '-q', upstream, f.kit)
  write(f.root, { 'kit.lock': `instance_schema=1\nkit_commit=${head(f.kit)}\n`, 'notes.md': 'team notes\n' })
  const setting = JSON.parse(f.read('profiles/external-reviewer.json')); write(f.root, { 'profiles/external-reviewer.json': JSON.stringify({ ...setting, enabled: false }, null, 2) + '\n' })
  git(f.root, 'init', '-q', '-b', 'work'); git(f.root, 'config', 'user.name', 'Fixture PM'); git(f.root, 'config', 'user.email', 'pm@example.invalid')
  git(f.root, '-c', 'advice.addEmbeddedRepo=false', 'add', '-A'); git(f.root, 'commit', '-q', '-m', 'instance')
  const old = head(f.kit)
  return { ...f, upstream, old, up: (commit, ...flags) => run(join(f.kit, 'scripts/upgrade.mjs'), commit, '--instance', f.root, ...flags),
    status: () => git(f.root, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean),
    logs: () => readdirSync(join(f.root, '.rw-chain'), { recursive: true }).filter(name => name.endsWith('.out')) }
}
// One merged pull request of the kit.
function merged(upstream, number, files) {
  git(upstream, 'checkout', '-q', '-b', `pr-${number}`); write(upstream, files)
  git(upstream, 'add', '-A'); git(upstream, 'commit', '-q', '-m', `change ${number}`); git(upstream, 'checkout', '-q', 'trunk')
  git(upstream, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${number} from example/pr-${number}`, `pr-${number}`)
  return head(upstream)
}
const added = (upstream, path, text) => ({ [path]: readFileSync(join(upstream, path), 'utf8') + text })
const PROTOCOL = 'config/router-worker/review-protocol.md', COPY = 'agents/router-worker-review.md'

test('a call without a commit, without an instance or with an unknown flag is a usage error', () => {
  for (const args of [[], ['abcdef1'], ['--instance', '.'], ['main', '--instance', '.'], ['abcdef1', '--instance', '.', '--push'], ['abcdef1', 'abcdef2', '--instance', '.']]) {
    const { code, out } = run(SCRIPT, ...args)
    assert.equal(code, 1, args.join(' ')); assert.match(out, /^usage: .*upgrade\.mjs <reviewed-commit> --instance <instance-root> \[--commit\]/m)
  }
})

test('a legacy single-root deployment is refused with the section of the document, and a folder that is no team is refused', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ai-team-upgrade-'))); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const none = run(SCRIPT, 'abcdef1', '--instance', dir)
  assert.equal(none.code, 2); assert.match(none.out, /not an instance root/); assert.doesNotMatch(none.out, /Legacy/)
  write(dir, { 'charter.md': '# Charter\n', 'charter.template.md': '# Charter\n' })
  const legacy = run(SCRIPT, 'abcdef1', '--instance', dir)
  assert.equal(legacy.code, 2); assert.match(legacy.out, /docs\/upgrade\.md, "Legacy single-root deployments"/)
})

test('an open batch or an engine run is named and nothing starts; the lease of a command that has ended does not count', async t => {
  const f = deployed(t), next = merged(f.upstream, 11, { 'docs/new-note.md': 'note\n' })
  const refused = pattern => { const { code, out } = f.up(next); assert.equal(code, 2, out); assert.match(out, /^STOPPED - step 1/m); assert.match(out, pattern); assert.equal(head(f.kit), f.old) }
  write(f.root, { 'rw-batch.json': JSON.stringify({ runId: 'run-7' }) }); refused(/batch run-7 is open \(rw-batch\.json\)/); rmSync(join(f.root, 'rw-batch.json'))
  const held = acquireLease({ teamRoot: f.root, productRoot: f.product }); refused(/holds the lease of the product \(rw-ownership-lease\.json/)
  releaseLease({ productRoot: f.product, lease: held.lease.digest })
  const lease = `import { acquireLease } from ${JSON.stringify(new URL('../src/router-worker/lease.mjs', import.meta.url).href)}; acquireLease({ teamRoot: ${JSON.stringify(f.root)}, productRoot: ${JSON.stringify(f.product)}, command: true }); console.log('held'); setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ['--input-type=module', '-e', lease], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise(resolve => child.stdout.once('data', resolve)); refused(new RegExp(`process ${child.pid}`))
  child.kill(); await new Promise(resolve => child.once('close', resolve))
  write(f.kit, { 'stray.md': 'x\n' })
  assert.match(f.up(next).out, /^STOPPED - step 2/m, 'the dead lease lets the run reach step 2')
})

test('the upgrade stops for the review items and for the smoke, goes on when run again, does nothing twice and ends with the commit to make', t => {
  const f = deployed(t)
  merged(f.upstream, 21, { ...added(f.upstream, 'charter.template.md', '\nA new rule.\n'), ...added(f.upstream, PROTOCOL, '\nA new sentence.\n') })
  const next = merged(f.upstream, 22, { 'scripts/lib/new-boundary-file.txt': 'x\n' })
  assert.equal(f.read(COPY), readFileSync(join(f.kit, PROTOCOL), 'utf8'))
  write(f.root, { 'notes.md': 'an edit of the team\n' })

  const first = f.up(next)
  assert.equal(first.code, 2, first.out)
  assert.match(first.out, /^step 3, .*: moved/m); assert.match(first.out, /^step 4, .*1 updated, 1 to review/m)
  assert.match(first.out, /restart a dashboard that is running with --watch/i)
  assert.match(first.out, /^STOPPED - step 5.*1 open .*kit-upgrade-review\.md/m); assert.match(first.out, new RegExp(`^ *again: node .*upgrade\\.mjs ${next} --instance `, 'm'))
  assert.ok(first.out.split('\n').length < 20, first.out)
  assert.equal(head(f.kit), next); assert.match(f.read('kit.lock'), new RegExp(`^kit_commit=${next}$`, 'm')); assert.match(f.read(COPY), /A new sentence/)

  const logs = f.logs(), review = f.read('kit-upgrade-review.md'), second = f.up(next)
  assert.equal(second.code, 2); assert.match(second.out, /^STOPPED - step 5/m); assert.match(second.out, /^step 3, .*: already/m); assert.match(second.out, /^step 4, .*: already/m)
  assert.deepEqual(f.logs(), logs, 'no child script ran again'); assert.equal(f.read('kit-upgrade-review.md'), review)

  write(f.root, { 'kit-upgrade-review.md': review.replace(/^- \[ \] (.*)$/m, '- [x] $1 ported') }); appendFileSync(join(f.root, 'charter.md'), '\nA new rule.\n')
  const third = f.up(next)
  assert.equal(third.code, 2, third.out); assert.match(third.out, /^step 6, .*: passed/m); assert.match(third.out, /^STOPPED - step 7/m); assert.match(third.out, /No archived batch names the sensitive paths/)
  write(f.root, { 'batches/run-0/batch.json': JSON.stringify({ runId: 'run-0', openedAt: '2026-01-01T00:00:00.000Z', sensitivePaths: ['src/app.js'], tickets: [] }) })
  const planned = f.up(next); rmSync(join(f.root, 'batches'), { recursive: true }); rmSync(join(f.root, 'SMOKE-BATCH.json'))
  assert.equal(planned.code, 2, planned.out); assert.match(planned.out, /^STOPPED - step 7/m); assert.match(planned.out, /1\. node kit\/scripts\/rw-batch\.mjs before SMOKE-BATCH\.json/); assert.match(planned.out, /rw-smoke\.mjs verify --instance \./)

  write(f.root, { 'smoke/run-1.json': JSON.stringify({ evidence: { passed: true, date: '2026-01-02', runtimeVersion: '9.9.9', kitCommit: next } }) })
  const last = f.up(next)
  assert.equal(last.code, 0, last.out); assert.match(last.out, /^step 7, .*live smoke passed 2026-01-02/m)
  assert.match(last.out, /not part of the upgrade.*notes\.md.*smoke\/run-1\.json/)
  assert.match(last.out, new RegExp(`${f.old.slice(0, 7)} -> ${next.slice(0, 7)}.*#21, #22$`, 'm'))
  assert.equal(git(f.root, 'rev-list', '--count', 'HEAD').trim(), '1'); assert.equal(git(f.root, 'diff', '--cached', '--name-only'), '')

  const commands = last.out.split('\n').map(line => line.trim()).filter(line => line.startsWith('git -C '))
  assert.equal(commands.length, 2, last.out)
  for (const command of commands) { const done = spawnSync('sh', ['-c', command], { encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr) }
  assert.deepEqual(git(f.root, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort(), ['.gitignore', COPY, 'charter.md', 'kit', 'kit-upgrade-review.md', 'kit.lock'].sort())
  assert.deepEqual(f.status(), [' M notes.md', '?? smoke/run-1.json'])
  const again = f.up(next); assert.equal(again.code, 0, again.out); assert.match(again.out, /nothing left/i)
})

test('after the move the new kit\'s scripts run, though the new commit replaces this command; --commit takes only what the upgrade wrote', t => {
  const f = deployed(t)
  for (const name of readdirSync(join(f.upstream, 'src/upgrade'))) git(f.upstream, 'rm', '-q', `src/upgrade/${name}`)
  const pin = 'scripts/pin-kit.sh', validator = 'scripts/validate-team.sh', text = path => readFileSync(join(f.upstream, path), 'utf8')
  const next = merged(f.upstream, 31, { 'scripts/upgrade.mjs': 'throw Error("the new command must not run")\n', ...added(f.upstream, PROTOCOL, '\nA new sentence.\n'),
    [pin]: text(pin).replace('set -uo pipefail', 'set -uo pipefail\necho "the pin of the new kit"'), [validator]: text(validator).replace('MODE="auto"', 'MODE="auto"\necho "the validator of the new kit"') })
  write(f.root, { 'smoke/run-1.json': JSON.stringify({ evidence: { passed: true, date: '2026-01-02', runtimeVersion: '9.9.9', kitCommit: next } }) })
  git(f.root, 'add', 'smoke'); write(f.root, { 'notes.md': 'an edit of the team\n' })
  const { code, out } = f.up(next, '--commit')
  assert.equal(code, 0, out)
  const kept = f.logs().map(name => readFileSync(join(f.root, '.rw-chain', name), 'utf8')).join('\n')
  assert.match(kept, /the pin of the new kit/); assert.match(kept, /the validator of the new kit/); assert.doesNotMatch(out, /of the new kit/)
  assert.equal(git(f.root, 'rev-list', '--count', 'HEAD').trim(), '2')
  assert.deepEqual(git(f.root, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort(), ['.gitignore', COPY, 'kit', 'kit.lock'].sort())
  assert.deepEqual(f.status(), [' M notes.md', 'A  smoke/run-1.json'], 'what the team staged stays staged and uncommitted')
  assert.match(out, /not part of the upgrade.*notes\.md/); assert.match(out, /#31$/m)
})

test('a kit with a stray file, a commit that is not ahead and a commit nobody pushed are refused, and kit/ stays', t => {
  const f = deployed(t), next = merged(f.upstream, 41, { 'docs/new-note.md': 'note\n' })
  const refused = (commit, step, pattern) => { const { code, out } = f.up(commit); assert.equal(code, 2, out); assert.match(out, new RegExp(`^STOPPED - step ${step}`, 'm')); assert.match(out, pattern); return out }
  write(f.kit, { 'stray.md': 'x\n' }); refused(next, 2, /kit-clean.*stray\.md/); assert.equal(head(f.kit), f.old); rmSync(join(f.kit, 'stray.md'))
  refused('f'.repeat(40), 3, /not in kit\/ after a fetch/)
  git(f.upstream, 'checkout', '-q', '--orphan', 'aside'); git(f.upstream, 'commit', '-q', '-m', 'aside')
  refused(head(f.upstream), 3, /something wrote into `?kit\/`?; move that content to the instance root and restore the kit/)
  assert.equal(head(f.kit), f.old); assert.deepEqual(f.status(), [])
})

test('an upgrade that leaves the runtime boundary alone asks for no smoke', t => {
  const f = deployed(t), next = merged(f.upstream, 51, { 'docs/new-note.md': 'note\n' }), { code, out } = f.up(next.slice(0, 9))
  assert.equal(code, 0, out); assert.match(out, /^step 7, .*not needed.*runtime boundary/m); assert.ok(!existsSync(join(f.root, 'SMOKE-BATCH.json')))
  const older = f.up(f.old); assert.equal(older.code, 2); assert.match(older.out, /^STOPPED - step 3.*already holds/m)
})

test('a pin that fails stops the run with its reason, and a file the team had changed before the pin wrote it is not committed', t => {
  const f = deployed(t), next = merged(f.upstream, 61, { 'docs/new-note.md': 'note\n' }), path = '.claude/settings.json', settings = JSON.parse(f.read(path))
  write(f.root, { [path]: 'not json' })
  const failed = f.up(next); assert.equal(failed.code, 2, failed.out); assert.match(failed.out, /^STOPPED - step 4/m); assert.match(failed.out, /FAIL - /)
  assert.match(f.read('kit.lock'), new RegExp(f.old)); assert.equal(head(f.kit), next)
  write(f.root, { [path]: JSON.stringify({ ...settings, permissions: {}, model: 'inherit' }, null, 2) + '\n' })
  const mixed = f.up(next, '--commit')
  assert.equal(mixed.code, 2, mixed.out); assert.match(mixed.out, /^STOPPED - step 8.*\.claude\/settings\.json/m); assert.match(mixed.out, /^ *git -C .* add -- .*\.claude\/settings\.json/m)
  assert.equal(git(f.root, 'rev-list', '--count', 'HEAD').trim(), '1'); assert.equal(git(f.root, 'diff', '--cached', '--name-only'), '')
})
