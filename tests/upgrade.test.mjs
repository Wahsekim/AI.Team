// docs/upgrade.md, "Steps": scripts/upgrade.mjs runs steps 2 to 8 and stops where someone is needed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
  assert.equal(mixed.code, 2, mixed.out); assert.match(mixed.out, /^STOPPED - step 8.*\.claude\/settings\.json/m); assert.match(mixed.out, /^ *git -C .* --literal-pathspecs add -- .*\.claude\/settings\.json/m)
  assert.equal(git(f.root, 'rev-list', '--count', 'HEAD').trim(), '1'); assert.equal(git(f.root, 'diff', '--cached', '--name-only'), '')
})

const BOUNDARY = { 'scripts/lib/new-boundary-file.txt': 'x\n' }, REVIEW = 'kit-upgrade-review.md'
const commits = f => Number(git(f.root, 'rev-list', '--count', 'HEAD').trim())
const committed = f => git(f.root, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()
const tick = (f, note) => write(f.root, { [REVIEW]: f.read(REVIEW).replace(/^- \[ \] (.*)$/gm, `- [x] $1 ${note}`) })
const seedChange = f => added(f.upstream, 'charter.template.md', '\nA new rule.\n')
const stopped = ({ code, out }, step, pattern) => { assert.equal(code, 2, out); assert.match(out, new RegExp(`^STOPPED - step ${step}`, 'm')); assert.match(out, pattern) }
const unstaged = f => { assert.equal(commits(f), 1); assert.equal(git(f.root, 'diff', '--cached', '--name-only'), '') }

test('a kit/ that was set by hand to a commit older than the pin is refused, also when that is the commit asked for', t => {
  const f = deployed(t), next = merged(f.upstream, 71, { 'docs/new-note.md': 'note\n' }), made = f.up(next, '--commit')
  assert.equal(made.code, 0, made.out)
  git(f.kit, 'checkout', '-q', f.old)
  stopped(f.up(f.old), 3, new RegExp(`pinned to ${next.slice(0, 7)}, which already holds ${f.old.slice(0, 7)}`))
  assert.match(f.read('kit.lock'), new RegExp(next))
})

test('a kit/ that was set by hand to a commit beside the pin is refused', t => {
  const f = deployed(t), next = merged(f.upstream, 72, { 'docs/new-note.md': 'note\n' }), made = f.up(next, '--commit')
  assert.equal(made.code, 0, made.out)
  git(f.upstream, 'checkout', '-q', '-b', 'beside', f.old); write(f.upstream, { 'docs/beside.md': 'x\n' }); git(f.upstream, 'add', '-A'); git(f.upstream, 'commit', '-q', '-m', 'beside')
  const beside = head(f.upstream); git(f.kit, 'fetch', '-q'); git(f.kit, 'checkout', '-q', beside)
  stopped(f.up(beside), 3, /no fast-forward from the pin/)
  assert.match(f.read('kit.lock'), new RegExp(next))
})

test('--commit takes a file that was ported after the pin, and stops at one the team had changed before it', t => {
  const f = deployed(t), next = merged(f.upstream, 73, seedChange(f))
  stopped(f.up(next, '--commit'), 5, /1 open/)
  tick(f, 'ported'); appendFileSync(join(f.root, 'charter.md'), '\nA new rule.\n')
  const done = f.up(next, '--commit'); assert.equal(done.code, 0, done.out)
  assert.deepEqual(committed(f), ['.gitignore', 'charter.md', 'kit', REVIEW, 'kit.lock'].sort())

  const g = deployed(t), later = merged(g.upstream, 74, seedChange(g))
  appendFileSync(join(g.root, 'charter.md'), '\nAn edit of the team.\n')
  stopped(g.up(later, '--commit'), 5, /1 open/); tick(g, 'declined')
  const refused = g.up(later, '--commit')
  stopped(refused, 8, /charter\.md holds a change of the team/); assert.match(refused.out, /^ *git -C .* --literal-pathspecs add -- .*charter\.md/m); unstaged(g)
})

test('--commit stops at a review record the team had edited before the pin', t => {
  const f = deployed(t)
  write(f.root, { [REVIEW]: '# Kit upgrade review\n\n' }); git(f.root, 'add', REVIEW); git(f.root, 'commit', '-q', '--amend', '--no-edit')
  appendFileSync(join(f.root, REVIEW), 'A note of the team.\n')
  const next = merged(f.upstream, 75, seedChange(f))
  stopped(f.up(next, '--commit'), 5, /1 open/); tick(f, 'declined')
  stopped(f.up(next, '--commit'), 8, /kit-upgrade-review\.md holds a change of the team/); unstaged(f)
})

// The new kit's pin saves files of the team while it runs, as somebody at work would.
const savedDuringPin = (f, saves) => { const pin = 'scripts/pin-kit.sh', at = 'TMP="$ROOT/kit.lock.pin-tmp.$$"', text = readFileSync(join(f.upstream, pin), 'utf8'); assert.ok(text.includes(at)); return { [pin]: text.replace(at, () => `${saves}\n${at}`) } }

test('files somebody saved during the pin, one that was there and a new one, are listed and not committed', t => {
  const f = deployed(t), next = merged(f.upstream, 76, savedDuringPin(f, 'echo saved >> "$ROOT/notes.md"; echo saved > "$ROOT/idea.md"'))
  const { code, out } = f.up(next, '--commit')
  assert.equal(code, 0, out); assert.match(out, /not part of the upgrade.*idea\.md, notes\.md|not part of the upgrade.*notes\.md, idea\.md/)
  assert.deepEqual(committed(f), ['.gitignore', 'kit', 'kit.lock'].sort()); assert.deepEqual(f.status(), [' M notes.md', '?? idea.md'])
})

test('a team file saved during the pin whose review entry was declined stops --commit', t => {
  const f = deployed(t), next = merged(f.upstream, 77, { ...seedChange(f), ...savedDuringPin(f, 'echo saved >> "$ROOT/charter.md"') })
  stopped(f.up(next, '--commit'), 5, /1 open/); tick(f, 'declined')
  stopped(f.up(next, '--commit'), 8, /charter\.md holds a change of the team/); unstaged(f)
})

test('--commit takes every file the pin says it wrote', t => {
  const f = deployed(t), settings = JSON.parse(f.read('.claude/settings.json'))
  rmSync(join(f.root, '.ignore')); rmSync(join(f.root, 'profiles/external-reviewer.json')); write(f.root, { '.claude/settings.json': JSON.stringify({ ...settings, permissions: {} }, null, 2) + '\n' })
  git(f.root, 'add', '-A'); git(f.root, 'commit', '-q', '--amend', '--no-edit')
  const next = merged(f.upstream, 78, added(f.upstream, PROTOCOL, '\nA new sentence.\n')), { code, out } = f.up(next, '--commit')
  write(f.root, { 'smoke/run-1.json': JSON.stringify({ evidence: { passed: true, date: '2026-01-02', runtimeVersion: '9.9.9', kitCommit: next } }) })
  const done = code === 0 ? { code, out } : f.up(next, '--commit'); assert.equal(done.code, 0, done.out)
  assert.deepEqual(committed(f), ['.claude/settings.json', '.gitignore', '.ignore', COPY, 'kit', 'kit.lock', 'profiles/external-reviewer.json'].sort())
})

for (const paths of [['kit.lock'], ['kit.lock', 'kit']]) test(`a commit by hand of ${paths.join(' and ')} after the smoke stop does not pass step 7, and the upgrade ends once the smoke is there`, t => {
  const f = deployed(t), next = merged(f.upstream, 79, BOUNDARY)
  stopped(f.up(next), 7, /the smoke is needed/)
  git(f.root, '-c', 'advice.addEmbeddedRepo=false', 'add', ...paths); git(f.root, 'commit', '-q', '-m', 'by hand', '--', ...paths)
  stopped(f.up(next, '--commit'), 7, /the smoke is needed/)
  write(f.root, { 'smoke/run-1.json': JSON.stringify({ evidence: { passed: true, date: '2026-01-02', runtimeVersion: '9.9.9', kitCommit: next } }) })
  const done = f.up(next, '--commit'); assert.equal(done.code, 0, done.out)
  assert.deepEqual(committed(f), ['.gitignore', ...(paths.includes('kit') ? [] : ['kit'])]); assert.match(done.out, new RegExp(`${f.old.slice(0, 7)} -> ${next.slice(0, 7)}.*#79$`, 'm'))
  rmSync(join(f.root, 'smoke'), { recursive: true })
  const again = f.up(next); assert.equal(again.code, 0, again.out); assert.match(again.out, /nothing left/)
})

test('an upgrade committed with the printed commands is not asked for a smoke again', t => {
  const f = deployed(t), next = merged(f.upstream, 80, BOUNDARY), evidence = { 'smoke/run-1.json': JSON.stringify({ evidence: { passed: true, date: '2026-01-02', runtimeVersion: '9.9.9', kitCommit: next } }) }
  write(f.root, evidence)
  const ready = f.up(next); assert.equal(ready.code, 0, ready.out)
  for (const command of ready.out.split('\n').filter(line => /^ *git -C /.test(line))) assert.equal(spawnSync('sh', ['-c', command]).status, 0)
  rmSync(join(f.root, 'smoke'), { recursive: true })
  const again = f.up(next); assert.equal(again.code, 0, again.out); assert.match(again.out, /nothing left/)
})

test('a smoke plan the command made and the PM edited is kept', t => {
  const f = deployed(t), next = merged(f.upstream, 81, BOUNDARY), plan = 'SMOKE-BATCH.json'
  write(f.root, { 'batches/run-0/batch.json': JSON.stringify({ runId: 'run-0', openedAt: '2026-01-01T00:00:00.000Z', sensitivePaths: ['src/app.js'], tickets: [] }) })
  stopped(f.up(next), 7, /1\. node kit\/scripts\/rw-batch\.mjs before/)
  const edited = JSON.stringify({ ...JSON.parse(f.read(plan)), sensitivePaths: ['src/other.js'] }); write(f.root, { [plan]: edited })
  const kept = f.up(next); stopped(kept, 7, /the smoke is needed/); assert.equal(f.read(plan), edited)
  const log = /(\S+step-7-smoke-plan\.out)/.exec(kept.out)?.[1]; assert.ok(log, kept.out); assert.match(readFileSync(log, 'utf8'), /rw-batch\.mjs before SMOKE-BATCH\.json/)
})

test('a smoke plan that was there before the upgrade is kept', t => {
  const g = deployed(t), later = merged(g.upstream, 82, BOUNDARY), plan = 'SMOKE-BATCH.json'; write(g.root, { [plan]: '{"tickets":[]}\n' })
  const own = g.up(later); stopped(own, 7, /SMOKE-BATCH\.json/); assert.match(own.out, /smoke\.md, "The steps"/); assert.equal(g.read(plan), '{"tickets":[]}\n')
})

test('a file name with a wildcard takes no other file, by the printed commands and by --commit', t => {
  for (const flags of [[], ['--commit']]) {
    const f = deployed(t)
    write(f.root, { 'agents/a*b.md': 'team\n', 'agents/axb.md': 'team\n' }); git(f.root, 'add', 'agents'); git(f.root, 'commit', '-q', '--amend', '--no-edit')
    const next = merged(f.upstream, 83, { 'agents/a*b.template.md': 'seed\n' })
    stopped(f.up(next), 5, /1 open/); tick(f, 'ported'); write(f.root, { 'agents/a*b.md': 'ported\n', 'agents/axb.md': 'an edit of the team\n' })
    const { code, out } = f.up(next, ...flags); assert.equal(code, 0, out)
    if (!flags.length) for (const command of out.split('\n').filter(line => /^ *git -C /.test(line))) { const done = spawnSync('sh', ['-c', command], { encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr) }
    assert.deepEqual(committed(f), ['.gitignore', 'agents/a*b.md', 'kit', REVIEW, 'kit.lock'].sort()); assert.deepEqual(f.status(), [' M agents/axb.md'])
  }
})

const ENGINE = '.claude/workflows/run-n-rounds.js'
const smoked = (f, kitCommit) => write(f.root, { 'smoke/run-1.json': JSON.stringify({ evidence: { passed: true, date: '2026-01-02', runtimeVersion: '9.9.9', kitCommit } }) })
const byHand = (f, ...paths) => { git(f.root, '-c', 'advice.addEmbeddedRepo=false', 'add', ...paths); git(f.root, 'commit', '-q', '-m', 'by hand', '--', ...paths) }
const printed = out => out.split('\n').filter(line => /^ *git -C /.test(line))
const runPrinted = out => { for (const command of printed(out)) { const done = spawnSync('sh', ['-c', command], { encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr) } }

for (const paths of [['kit.lock'], ['kit.lock', 'kit']]) test(`after a commit by hand of ${paths.join(' and ')} at the smoke stop, a later commit that leaves the boundary alone still needs the smoke`, t => {
  const f = deployed(t), first = merged(f.upstream, 90, BOUNDARY)
  stopped(f.up(first), 7, /the smoke is needed/); byHand(f, ...paths)
  const later = merged(f.upstream, 91, { 'docs/new-note.md': 'note\n' })
  stopped(f.up(later, '--commit'), 7, /the smoke is needed/)
  stopped(f.up(later, '--commit'), 7, /the smoke is needed/)
  smoked(f, later)
  const done = f.up(later, '--commit'); assert.equal(done.code, 0, done.out)
  assert.deepEqual(committed(f), ['.gitignore', 'kit', 'kit.lock']); assert.match(done.out, new RegExp(`${f.old.slice(0, 7)} -> ${later.slice(0, 7)}.*#90, #91$`, 'm'))
})

test('after an upgrade that passed the smoke, a later commit that leaves the boundary alone needs none', t => {
  const f = deployed(t), first = merged(f.upstream, 92, BOUNDARY); smoked(f, first)
  const ready = f.up(first); assert.equal(ready.code, 0, ready.out); runPrinted(ready.out)
  rmSync(join(f.root, 'smoke'), { recursive: true })
  const later = merged(f.upstream, 93, { 'docs/new-note.md': 'note\n' }), done = f.up(later, '--commit')
  assert.equal(done.code, 0, done.out); assert.match(done.out, /^step 7, .*not needed/m); assert.deepEqual(committed(f), ['kit', 'kit.lock'])
})

test('an unfinished upgrade whose lock was committed by hand does not go back to the commit before it', t => {
  const f = deployed(t), next = merged(f.upstream, 94, BOUNDARY), lock = f.read('kit.lock')
  stopped(f.up(next), 7, /the smoke is needed/); byHand(f, 'kit.lock')
  git(f.kit, 'checkout', '-q', f.old); write(f.root, { 'kit.lock': lock })
  stopped(f.up(f.old, '--commit'), 3, new RegExp(`pinned to ${next.slice(0, 7)}, which already holds ${f.old.slice(0, 7)}`)); assert.equal(commits(f), 2)
})

// An upgrade with a ported file, its lock committed by hand at the smoke stop and its smoke passed.
function lockCommitted(t, number) {
  const f = deployed(t), next = merged(f.upstream, number, { ...seedChange(f), ...BOUNDARY })
  stopped(f.up(next), 5, /1 open/); tick(f, 'ported'); appendFileSync(join(f.root, 'charter.md'), '\nA new rule.\n')
  stopped(f.up(next), 7, /the smoke is needed/); byHand(f, 'kit.lock'); smoked(f, next)
  return { f, next }
}
const LEFT = ['.gitignore', 'charter.md', 'kit', REVIEW].sort()

test('a run without --commit after the smoke does not end the upgrade: --commit then takes what is left', t => {
  const { f, next } = lockCommitted(t, 95)
  const preview = f.up(next); assert.equal(preview.code, 0, preview.out); assert.match(preview.out, /^step 8, .*ready/m)
  const done = f.up(next, '--commit'); assert.equal(done.code, 0, done.out); assert.deepEqual(committed(f), LEFT)
  const again = f.up(next, '--commit'); assert.equal(again.code, 0, again.out); assert.match(again.out, /nothing left/)
})

test('a commit that fails leaves the upgrade open for the next run', t => {
  const { f, next } = lockCommitted(t, 96), hook = join(f.root, '.git/hooks/pre-commit')
  mkdirSync(dirname(hook), { recursive: true }); writeFileSync(hook, '#!/bin/sh\necho refused by the hook >&2\nexit 1\n', { mode: 0o755 })
  stopped(f.up(next, '--commit'), 8, /git commit failed: refused by the hook/); assert.equal(commits(f), 2); rmSync(hook)
  const done = f.up(next, '--commit'); assert.equal(done.code, 0, done.out); assert.deepEqual(committed(f), LEFT)
})

test('after the printed commands are run, an edit of the team to a file of the upgrade is not taken for the upgrade', t => {
  const { f, next } = lockCommitted(t, 97), ready = f.up(next); assert.equal(ready.code, 0, ready.out); runPrinted(ready.out)
  for (const file of LEFT.filter(path => path !== 'kit')) appendFileSync(join(f.root, file), '\n# An edit of the team.\n')
  const again = f.up(next, '--commit'); assert.equal(again.code, 0, again.out); assert.match(again.out, /nothing left/); assert.equal(commits(f), 3)
  assert.match(again.out, /not part of the upgrade.*\.gitignore, charter\.md, kit-upgrade-review\.md/)
})

const engineChange = f => added(f.upstream, ENGINE, '\n// A new line.\n')

test('after a pin made by hand the printed commands, those of --commit too, take the changed engine copy', t => {
  const f = deployed(t), next = merged(f.upstream, 98, engineChange(f)); smoked(f, next)
  git(f.kit, 'fetch', '-q'); git(f.kit, 'merge', '-q', '--ff-only', next)
  const pin = spawnSync('bash', [join(f.kit, 'scripts/pin-kit.sh'), f.root], { encoding: 'utf8', env: ENV }); assert.equal(pin.status, 0, pin.stdout + pin.stderr)
  const refused = f.up(next, '--commit'); stopped(refused, 8, /kit\.lock holds a change of the team/); assert.equal(printed(refused.out).length, 2)
  for (const command of printed(refused.out)) assert.ok(command.includes(ENGINE), command)
  const ready = f.up(next); assert.equal(ready.code, 0, ready.out); runPrinted(ready.out)
  assert.deepEqual(committed(f), [ENGINE, 'kit', 'kit.lock'])
})

test('--commit takes the engine copy a commit by hand of the pin left out', t => {
  const f = deployed(t), next = merged(f.upstream, 99, engineChange(f)); smoked(f, next)
  git(f.kit, 'fetch', '-q'); git(f.kit, 'merge', '-q', '--ff-only', next)
  assert.equal(spawnSync('bash', [join(f.kit, 'scripts/pin-kit.sh'), f.root], { env: ENV }).status, 0); byHand(f, 'kit.lock', 'kit')
  const done = f.up(next, '--commit'); assert.equal(done.code, 0, done.out); assert.deepEqual(committed(f), [ENGINE])
})

test('a run that was killed right after the pin: the next one prints commands that take the engine copy', t => {
  const f = deployed(t), pin = 'scripts/pin-kit.sh', text = readFileSync(join(f.upstream, pin), 'utf8'), at = '\necho "RESULT: KIT-PINNED'; assert.ok(text.includes(at))
  const next = merged(f.upstream, 100, { ...engineChange(f), [pin]: text.replace(at, () => `\nkill -9 "$PPID"${at}`) }); smoked(f, next)
  const killed = f.up(next); assert.equal(killed.code, null, killed.out); assert.match(f.read('kit.lock'), new RegExp(next))
  const ready = f.up(next); assert.equal(ready.code, 0, ready.out); runPrinted(ready.out)
  assert.deepEqual(committed(f), [ENGINE, 'kit', 'kit.lock'])
})

test('an engine copy the team edited after the upgrade stops the run and is not committed', t => {
  const f = deployed(t), next = merged(f.upstream, 101, { 'docs/new-note.md': 'note\n' }), made = f.up(next, '--commit'); assert.equal(made.code, 0, made.out)
  appendFileSync(join(f.root, ENGINE), '\n// An edit of the team.\n')
  stopped(f.up(next, '--commit'), 4, /engine copy was edited/); assert.equal(commits(f), 2)
})

const TEAM_ENGINE = { 'a link to the kit\'s own': f => { rmSync(join(f.root, ENGINE)); symlinkSync(join(f.kit, ENGINE), join(f.root, ENGINE)) }, 'made executable': f => chmodSync(join(f.root, ENGINE), 0o755) }
for (const [what, change] of Object.entries(TEAM_ENGINE)) test(`an engine copy with the kit's text that the team left as ${what} is listed and not committed`, t => {
  const f = deployed(t), next = merged(f.upstream, 102, { 'docs/new-note.md': 'note\n' }), made = f.up(next, '--commit'); assert.equal(made.code, 0, made.out)
  change(f)
  const again = f.up(next, '--commit'); assert.equal(again.code, 0, again.out)
  assert.equal(commits(f), 2); assert.match(again.out, /not part of the upgrade, left as they are: .*run-n-rounds\.js/); assert.equal(f.status().length, 1)
})

const stagedOnly = f => git(f.root, 'diff', '--cached', '--name-only').split('\n').filter(Boolean)
const STAGED_ENGINE = {
  'an executable bit': f => git(f.root, 'update-index', '--chmod=+x', ENGINE),
  'a link': f => { const at = join(f.root, ENGINE), text = readFileSync(at); rmSync(at); symlinkSync(join(f.kit, ENGINE), at); git(f.root, 'add', ENGINE); rmSync(at); writeFileSync(at, text) },
  'a removal': f => git(f.root, 'rm', '-q', '--cached', ENGINE),
}
for (const [what, stage] of Object.entries(STAGED_ENGINE)) test(`${what} the team only staged for the engine copy stops --commit and stays staged`, t => {
  const f = deployed(t), next = merged(f.upstream, 103, { 'docs/new-note.md': 'note\n' }), made = f.up(next, '--commit'); assert.equal(made.code, 0, made.out)
  stage(f)
  stopped(f.up(next, '--commit'), 8, /run-n-rounds\.js holds a change of the team/); assert.equal(commits(f), 2); assert.deepEqual(stagedOnly(f), [ENGINE])
})
const STAGED_LOCK = {
  'a change': f => { const lock = f.read('kit.lock'); write(f.root, { 'kit.lock': `${lock}# a note of the team\n` }); git(f.root, 'add', 'kit.lock'); write(f.root, { 'kit.lock': lock }) },
  'a removal': f => git(f.root, 'rm', '-q', '--cached', 'kit.lock'),
}
for (const [what, stage] of Object.entries(STAGED_LOCK)) test(`${what} the team only staged for a file the pin wrote stops --commit and stays staged`, t => {
  const f = deployed(t), next = merged(f.upstream, 104, BOUNDARY)
  stopped(f.up(next), 7, /the smoke is needed/); smoked(f, next)
  stage(f)
  stopped(f.up(next, '--commit'), 8, /kit\.lock holds a change of the team/); assert.equal(commits(f), 1); assert.deepEqual(stagedOnly(f), ['kit.lock'])
})
const KIT_UNSTAGED = { 'after the upgrade is committed': '--commit', 'while the upgrade waits for its commit': null }
for (const [when, first] of Object.entries(KIT_UNSTAGED)) test(`a removal of kit/ the team only staged ${when} stops --commit and stays staged`, t => {
  const f = deployed(t), next = merged(f.upstream, 105, { 'docs/new-note.md': 'note\n' }), made = f.up(next, ...(first ? [first] : [])), before = commits(f); assert.equal(made.code, 0, made.out)
  git(f.root, 'rm', '-q', '--cached', 'kit')
  const again = f.up(next, '--commit'); stopped(again, 8, /: kit holds a change of the team/)
  assert.equal(commits(f), before); assert.ok(stagedOnly(f).includes('kit'), again.out); assert.match(git(f.root, 'status', '--porcelain', '--', 'kit'), /^D  kit$/m)
})
