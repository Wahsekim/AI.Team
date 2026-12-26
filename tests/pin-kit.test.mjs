// ADR 0009: a kit upgrade is a fast-forward of kit/ plus a recorded pin change.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, readFile, appendFile, readdir, readlink, rename, rm, stat, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture } from './fixtures/router-worker/standing-team.mjs'

const exec = promisify(execFile)
const BOOTSTRAP = fileURLToPath(new URL('../scripts/bootstrap-team.sh', import.meta.url))
const PIN = fileURLToPath(new URL('../scripts/pin-kit.sh', import.meta.url))
const git = (dir, ...args) => exec('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args])
const head = async dir => (await git(dir, 'rev-parse', 'HEAD')).stdout.trim()

const KIT = {
  'charter.template.md': '# {{PROJECT_NAME}} charter v1\n',
  'profiles/project.template.md': 'name: fixed\n',
  'profiles/stack.template.md': '# Stack\n',
  'agents/_shared/verify-discipline.template.md': '# Verify\n',
  'CLAUDE.instance.template.md': 'start {{PROJECT_NAME | localized at bootstrap}}\n',
  '.claude/workflows/run-n-rounds.js': '// engine v1\n',
  'profiles/review.template.json': '{}\n',
  'agents/pm.local.template.md': '# PM rules of this team\n',
  'agents/lifecycle.template.md': '# Lifecycle\n',
  'agents/lessons.template.md': '# Lessons\n',
  'memory/pm.template.md': '# PM Memory\n',
  'pm-decisions.template.md': '# PM Decisions\n',
  'agents/auditor.md': '# Auditor\n\n## Base Agent\n\nsynthetic\n',
  'agents/pm.md': '# PM v1\n',
  'config/router-worker/review-protocol.md': '# Review protocol v1\n',
  'agents/_seeds/INLINE_BASE_AGENT_MODE.template.md': '# Inline mode v1\n',
}

async function write(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true })
    await writeFile(join(root, rel), content)
  }
}

// upstream = the kit's own repository; instance/kit = a clone of it.
async function withUpgradeableInstance(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ai-team-pin-'))
  try {
    const upstream = join(dir, 'upstream'), root = join(dir, 'instance'), kit = join(root, 'kit')
    await mkdir(upstream); await write(upstream, KIT)
    await git(upstream, 'init', '-q'); await git(upstream, 'add', '-A'); await git(upstream, 'commit', '-q', '-m', 'v1')
    await mkdir(root); await exec('git', ['clone', '-q', upstream, kit])
    await exec('bash', [BOOTSTRAP, '--mode', 'router-worker', '--project-name', 'Demo', root])
    // The team's own copy of a role file the kit ships.
    await write(root, { 'agents/auditor.md': KIT['agents/auditor.md'] })
    return await fn({ upstream, root, kit })
  } finally { await rm(dir, { recursive: true, force: true }) }
}

async function release(upstream, files, message) {
  await write(upstream, files); await git(upstream, 'add', '-A'); await git(upstream, 'commit', '-q', '-m', message)
}

const pin = (root, ...flags) => pinIn(process.env, root, ...flags)
// Its own process group: a child that blocks would outlive a killed bash and hold the output open.
const pinIn = (env, root, ...flags) => new Promise((resolve, reject) => {
  const child = spawn('bash', [PIN, ...flags, root], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const limit = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), 60_000)
  let stdout = '', stderr = ''
  child.stdout.on('data', text => { stdout += text }); child.stderr.on('data', text => { stderr += text })
  child.on('error', reject)
  child.on('close', code => { clearTimeout(limit); resolve({ code, out: code === 0 ? stdout : stdout + stderr }) })
})

test('a kit upgrade fast-forwards with project state present and never touches files the team edited', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    await appendFile(join(root, 'agents/lifecycle.md'), '\n## [001] Backend - project entry\n')
    await appendFile(join(root, 'pm-decisions.md'), '2026-11-12 T-1 -> Backend\n')
    await writeFile(join(root, 'agents/auditor.md'), '# Adele (Auditor)\n\n## Base Agent\n\nsynthetic\n')
    await writeFile(join(root, 'CLAUDE.md'), 'start Demo, project edit\n')
    const before = Object.fromEntries(await Promise.all(['agents/lifecycle.md', 'pm-decisions.md', 'agents/auditor.md', 'CLAUDE.md', 'charter.md']
      .map(async f => [f, await readFile(join(root, f), 'utf8')])))
    await release(upstream, {
      'agents/lifecycle.template.md': '# Lifecycle v2\n\n## [001] kit entry\n', 'pm-decisions.template.md': '# PM Decisions v2\n',
      'agents/auditor.md': '# Auditor v2\n\n## Base Agent\n\nsynthetic\n', 'CLAUDE.instance.template.md': 'v2 {{PROJECT_NAME}}\n',
      'charter.template.md': '# charter v2\n', '.claude/workflows/run-n-rounds.js': '// engine v2\n', 'agents/pm.md': '# PM v2\n',
    }, 'v2')
    await git(kit, 'pull', '-q', '--ff-only')
    assert.equal(await head(kit), await head(upstream), 'kit must fast-forward with instance state present')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out)
    assert.equal(await readFile(join(root, 'kit.lock'), 'utf8'), `instance_schema=1\nkit_commit=${await head(upstream)}\n`)
    assert.equal(await readFile(join(root, '.claude/workflows/run-n-rounds.js'), 'utf8'), '// engine v2\n')
    for (const [f, content] of Object.entries(before)) assert.equal(await readFile(join(root, f), 'utf8'), content, `${f} must not change on upgrade`)
    for (const seed of ['agents/lifecycle.template.md', 'pm-decisions.template.md', 'agents/auditor.md', 'CLAUDE.instance.template.md', 'charter.template.md']) {
      assert.match(out, new RegExp(`REVIEW - .*${seed.replace(/\./g, '\\.')}`), `changed seed ${seed} must be listed for manual porting`)
    }
    assert.doesNotMatch(out, /REVIEW - .*agents\/pm\.md/, 'kit-only files need no porting')
    const review = await readFile(join(root, 'kit-upgrade-review.md'), 'utf8')
    assert.equal((review.match(/^- \[ \] /gm) || []).length, 5, 'every changed seed becomes an open checklist item')
    assert.match(review, /^- \[ \] charter\.md <- kit\/charter\.template\.md \([0-9a-f]{7}\.\.[0-9a-f]{7}\)$/m)
    await release(upstream, { 'charter.template.md': '# charter v3\n' }, 'v3'); await git(kit, 'pull', '-q', '--ff-only')
    assert.equal((await pin(root)).code, 0)
    const again = await readFile(join(root, 'kit-upgrade-review.md'), 'utf8')
    assert.ok(again.startsWith(review), 'earlier items are kept; new ones are appended')
    assert.equal((again.match(/^- \[ \] /gm) || []).length, 6)
    assert.match(out, /RESULT: KIT-PINNED/)
    assert.equal((await git(kit, 'status', '--porcelain')).stdout, '')
  })
})

test('pin-kit refuses a dirty kit and changes nothing', async () => {
  await withUpgradeableInstance(async ({ root, kit }) => {
    const lock = await readFile(join(root, 'kit.lock'), 'utf8')
    await writeFile(join(kit, 'agents/pm.md'), '# edited in the deployment\n')
    const { code, out } = await pin(root)
    assert.equal(code, 1, out); assert.match(out, /RESULT: PIN-FAILED/); assert.match(out, /agents\/pm\.md/)
    assert.equal(await readFile(join(root, 'kit.lock'), 'utf8'), lock)
  })
})

test('pin-kit is a no-op when the pin already matches, and --dry-run writes nothing', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    let r = await pin(root); assert.equal(r.code, 0, r.out); assert.match(r.out, /RESULT: KIT-PIN-UNCHANGED/)
    const lock = await readFile(join(root, 'kit.lock'), 'utf8')
    await release(upstream, { '.claude/workflows/run-n-rounds.js': '// engine v2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    r = await pin(root, '--dry-run'); assert.equal(r.code, 0, r.out); assert.match(r.out, /RESULT: DRY-RUN/)
    await assert.rejects(readFile(join(root, 'kit-upgrade-review.md')), 'a dry run or an upgrade without changed seeds writes no checklist')
    assert.equal(await readFile(join(root, 'kit.lock'), 'utf8'), lock)
    assert.equal(await readFile(join(root, '.claude/workflows/run-n-rounds.js'), 'utf8'), '// engine v1\n')
  })
})

test('an instance deployed before the read scope gets .ignore and the read rule at its next pin, with its other settings kept', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const hooks = { PreToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: 'node "/kit/scripts/hooks/rw-write-boundary.mjs"' }] }] }
    await rm(join(root, '.ignore'))
    await writeFile(join(root, '.claude/settings.json'), JSON.stringify({ hooks, permissions: { deny: ['Read(./secret)'] } }, null, 2) + '\n')
    let r = await pin(root, '--dry-run'); assert.equal(r.code, 0, r.out); assert.match(r.out, /PLAN - \.ignore, \.claude\/settings\.json: would keep/)
    await assert.rejects(readFile(join(root, '.ignore')), 'a dry run writes nothing')
    await release(upstream, { 'agents/pm.md': '# PM v2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    r = await pin(root); assert.equal(r.code, 0, r.out); assert.match(r.out, /RESULT: KIT-PINNED/)
    assert.match(await readFile(join(root, '.ignore'), 'utf8'), /^kit\/tests\/\nkit\/\.github\/\n/m)
    assert.deepEqual(JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')), { hooks, permissions: { deny: ['Read(./secret)', 'Read(./kit/tests/**)'] } })
    await rm(join(root, '.ignore'))
    r = await pin(root); assert.match(r.out, /RESULT: KIT-PIN-UNCHANGED/)
    assert.match(await readFile(join(root, '.ignore'), 'utf8'), /^kit\/tests\/$/m, 'an unchanged pin still restores the read scope')
  })
})

test('a live Router/Worker team gets the owner-todo, command-exit and large-output hooks at its next pin, also when the pin is unchanged; an instance with no live Router/Worker team does not', async () => {
  await withUpgradeableInstance(async ({ root }) => {
    const settings = join(root, '.claude/settings.json'), hook = fileURLToPath(new URL('../scripts/hooks/owner-todo-answer.mjs', import.meta.url)), exitHook = fileURLToPath(new URL('../scripts/hooks/rw-command-exit.mjs', import.meta.url)), printHook = fileURLToPath(new URL('../scripts/hooks/pm-large-output.mjs', import.meta.url))
    let r = await pin(root); assert.equal(r.code, 0, r.out); assert.match(r.out, /SKIP - team hooks: the team is not a live Router\/Worker team/)
    assert.equal(JSON.parse(await readFile(settings, 'utf8')).hooks, undefined)
    await writeFile(join(root, 'profiles/team-mode.json'), JSON.stringify({ mode: 'router-worker', status: 'live' }))
    r = await pin(root, '--dry-run'); assert.match(r.out, /PLAN - \.claude\/settings\.json: would register the owner-todo hook \(hooks\.UserPromptSubmit\), the command-exit hook \(hooks\.PostToolUse, hooks\.PostToolUseFailure\), the large-output hook \(hooks\.PostToolUse\)\n/)
    assert.equal(JSON.parse(await readFile(settings, 'utf8')).hooks, undefined, 'a dry run writes nothing')
    r = await pin(root); assert.equal(r.code, 0, r.out); assert.match(r.out, /DONE - \.claude\/settings\.json: registered the owner-todo hook, the command-exit hook, the large-output hook[^]*RESULT: KIT-PIN-UNCHANGED/)
    const live = JSON.parse(await readFile(settings, 'utf8'))
    assert.deepEqual(live.hooks.UserPromptSubmit, [{ hooks: [{ type: 'command', command: `node "${hook}"` }] }])
    const exitEntry = { matcher: 'Bash', hooks: [{ type: 'command', command: `node "${exitHook}"` }] }
    const printEntry = { matcher: 'Bash|Read', hooks: [{ type: 'command', command: `node "${printHook}"` }] }
    assert.deepEqual([live.hooks.PostToolUse, live.hooks.PostToolUseFailure], [[exitEntry, printEntry], [exitEntry]])
    assert.deepEqual(live.permissions.deny, ['Read(./kit/tests/**)'], 'the read rule is kept')
    await writeFile(settings, '{"hooks":{"UserPromptSubmit":{}}}')
    r = await pin(root, '--dry-run'); assert.match(r.out, /FAIL - team hooks: /, 'a dry run names what the pin would refuse'); assert.doesNotMatch(r.out, /would register/)
    r = await pin(root); assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL - team hooks: [^]*RESULT: PIN-FAILED/)
  })
})

test('pin-kit refuses a root that is not a two-root instance, an unversioned kit, and a locally edited engine copy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-team-pin-'))
  try {
    let r = await pin(dir); assert.equal(r.code, 1, r.out); assert.match(r.out, /RESULT: PIN-FAILED/)
    await write(join(dir, 'kit'), KIT); await exec('bash', [BOOTSTRAP, '--mode', 'router-worker', dir])
    r = await pin(dir); assert.equal(r.code, 1, r.out); assert.match(r.out, /not a Git checkout/)
  } finally { await rm(dir, { recursive: true, force: true }) }
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    await writeFile(join(root, '.claude/workflows/run-n-rounds.js'), '// engine patched in the instance\n')
    await release(upstream, { '.claude/workflows/run-n-rounds.js': '// engine v2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    const r = await pin(root)
    assert.equal(r.code, 1, r.out); assert.match(r.out, /engine copy was edited/)
    assert.equal(await readFile(join(root, '.claude/workflows/run-n-rounds.js'), 'utf8'), '// engine patched in the instance\n')
  })
})

// Review 2026-11-12 R2: the pin is the commit point; review items are recorded before it.
const lockOf = root => readFile(join(root, 'kit.lock'), 'utf8')
const openItems = async root => ((await readFile(join(root, 'kit-upgrade-review.md'), 'utf8')).match(/^- \[ \] charter\.md <- /gm) || []).length
async function upgradeCharter(upstream, kit) {
  await release(upstream, { 'charter.template.md': '# charter v2\n', '.claude/workflows/run-n-rounds.js': '// engine v2\n' }, 'v2')
  await git(kit, 'pull', '-q', '--ff-only')
}

test('a failed review publication leaves the old pin, and the retry records the items before pinning', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const oldLock = await lockOf(root)
    await upgradeCharter(upstream, kit)
    await mkdir(join(root, 'kit-upgrade-review.md'))
    const failed = await pin(root)
    assert.equal(failed.code, 1, failed.out); assert.match(failed.out, /RESULT: PIN-FAILED/)
    assert.equal(await lockOf(root), oldLock, 'the pin must not advance without its review items')
    assert.equal(await readFile(join(root, '.claude/workflows/run-n-rounds.js'), 'utf8'), '// engine v1\n')
    await rm(join(root, 'kit-upgrade-review.md'), { recursive: true })
    const retry = await pin(root)
    assert.equal(retry.code, 0, retry.out); assert.match(retry.out, /RESULT: KIT-PINNED/)
    assert.equal(await openItems(root), 1)
    assert.equal(await lockOf(root), `instance_schema=1\nkit_commit=${await head(upstream)}\n`)
  })
})

test('a failure after the review items are written is retried without duplicating or reopening them', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const oldLock = await lockOf(root), workflows = join(root, '.claude/workflows')
    await upgradeCharter(upstream, kit)
    await exec('chmod', ['555', workflows])
    const failed = await pin(root)
    await exec('chmod', ['755', workflows])
    assert.equal(failed.code, 1, failed.out)
    assert.equal(await lockOf(root), oldLock)
    assert.equal(await openItems(root), 1, 'the obligation is already visible while the upgrade is incomplete')
    const reviewPath = join(root, 'kit-upgrade-review.md')
    await writeFile(reviewPath, (await readFile(reviewPath, 'utf8')).replace(/^- \[ \] (charter\.md <- .*)$/m, '- [x] $1 — ported by the PM'))
    const retry = await pin(root)
    assert.equal(retry.code, 0, retry.out); assert.match(retry.out, /RESULT: KIT-PINNED/)
    const review = await readFile(reviewPath, 'utf8')
    assert.equal((review.match(/charter\.md <- kit\/charter\.template\.md/g) || []).length, 1, 'the item is not appended twice')
    assert.match(review, /^- \[x\] charter\.md <- .* — ported by the PM$/m, 'a decision made in between is kept')
    assert.equal((await pin(root)).out.includes('KIT-PIN-UNCHANGED'), true)
  })
})

test('pin-kit refuses to run while another pin-kit holds the instance lock', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const oldLock = await lockOf(root)
    await upgradeCharter(upstream, kit)
    await mkdir(join(root, '.pin-lock'))
    const { code, out } = await pin(root)
    assert.equal(code, 1, out); assert.match(out, /pin-lock/)
    assert.equal(await lockOf(root), oldLock)
    await rm(join(root, '.pin-lock'), { recursive: true })
    assert.equal((await pin(root)).code, 0)
    await assert.rejects(readFile(join(root, '.pin-lock')), 'the lock is released after a run')
  })
})

// Seeds installed under another name: wrappers and role files are review targets too.
const reviewOf = root => readFile(join(root, 'kit-upgrade-review.md'), 'utf8')
const itemsFor = (review, seed) => [...review.matchAll(new RegExp(`^- \\[[ x]\\] (.+) <- kit/${seed.replace(/\./g, '\\.')} \\(`, 'gm'))].map(m => m[1])

test('a change of two role files lists each copy the team edited once, keeps the edits, and a retry adds no duplicate', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const auditor = 'agents/auditor.md', lead = 'agents/site lead.md'
    await write(root, { [auditor]: '# Adele (Auditor)\n', [lead]: '# Site lead\n\nwith a local edit\n' })
    const workflows = join(root, '.claude/workflows')
    await release(upstream, { [auditor]: '# Auditor v2\n', [lead]: '# Site lead v2\n', 'agents/unused.md': '# Unused\n', '.claude/workflows/run-n-rounds.js': '// engine v2\n' }, 'v2')
    await git(kit, 'pull', '-q', '--ff-only')
    await exec('chmod', ['555', workflows])
    const failed = await pin(root)
    await exec('chmod', ['755', workflows])
    assert.equal(failed.code, 1, failed.out)
    const listed = review => [...review.matchAll(/^- \[[ x]\] (.+) <- kit\//gm)].map(m => m[1])
    assert.deepEqual(listed(await reviewOf(root)), [auditor, lead])
    assert.match(failed.out, /^REVIEW - agents\/site lead\.md: kit\/agents\/site lead\.md changed/m)
    const reviewPath = join(root, 'kit-upgrade-review.md')
    await writeFile(reviewPath, (await reviewOf(root)).replace(/^- \[ \] (agents\/auditor\.md <- .*)$/m, '- [x] $1 — ported'))
    const retry = await pin(root)
    assert.equal(retry.code, 0, retry.out); assert.match(retry.out, /RESULT: KIT-PINNED/)
    const review = await reviewOf(root)
    assert.deepEqual(listed(review), [auditor, lead], 'no item is appended twice')
    assert.match(review, /^- \[x\] agents\/auditor\.md <- .* — ported$/m, 'a ticked item stays ticked')
    assert.equal(await readFile(join(root, lead), 'utf8'), '# Site lead\n\nwith a local edit\n')
  })
})

test('the inline base-agent seed maps to its installed file', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const seed = 'agents/_seeds/INLINE_BASE_AGENT_MODE.template.md'
    await write(root, { '.claude/agents/INLINE_BASE_AGENT_MODE.md': '# Inline mode\n' })
    await release(upstream, { [seed]: '# Inline mode v2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out)
    assert.match(out, /^REVIEW - \.claude\/agents\/INLINE_BASE_AGENT_MODE\.md: kit\/agents\/_seeds\/INLINE_BASE_AGENT_MODE\.template\.md changed/m)
    assert.deepEqual(itemsFor(await reviewOf(root), seed), ['.claude/agents/INLINE_BASE_AGENT_MODE.md'])
  })
})

const RETIRED = ['agents/backend.md', 'agents/frontend.md', 'agents/ux.md', 'agents/qa.md', 'agents/data.md',
  'agents/roster.template.md', 'agents/agent-file.template.md', 'agents/_seeds/role-wrapper.template.md']

test('the role files and seeds of the removed specialist mode leave nothing to port, for a live Router/Worker team and for an earlier team', async () => {
  const teams = {
    live: { 'agents/roster.md': '# Router/Worker roster\n', 'agents/worker-exec.md': '# Worker exec\n\n## Base Agent\n\nsynthetic\n', '.claude/agents/demo-worker-exec.md': 'Read agents/worker-exec.md.\n' },
    earlier: { 'agents/roster.md': '# Demo roster\n', 'agents/backend.md': '# Basile (Backend)\n\n## Base Agent\n\nsynthetic\n', 'agents/qa.md': '# qa\n', '.claude/agents/demo-backend.md': 'Read agents/backend.md.\n' },
  }
  for (const [team, own] of Object.entries(teams)) {
    await withUpgradeableInstance(async ({ upstream, root, kit }) => {
      await release(upstream, Object.fromEntries(RETIRED.map(path => [path, `# ${path.slice(7, -3)}\n`])), 'a kit with the mode')
      await git(kit, 'pull', '-q', '--ff-only'); assert.equal((await pin(root)).code, 0)
      await write(root, own)
      await git(upstream, 'rm', '-q', ...RETIRED); await release(upstream, { 'agents/pm.md': '# PM v2\n' }, 'the mode is removed')
      await git(kit, 'pull', '-q', '--ff-only')
      const { code, out } = await pin(root)
      assert.equal(code, 0, out); assert.match(out, /RESULT: KIT-PINNED/)
      assert.doesNotMatch(out, /^(REVIEW|UPDATED) - /m, team)
      await assert.rejects(reviewOf(root), `${team}: nothing is left for a person to port`)
      for (const [path, text] of Object.entries(own)) assert.equal(await readFile(join(root, path), 'utf8'), text, `${team}: ${path} is the team's`)
    })
  }
})

test('an earlier team that validates pins a kit without those files, has the charter to review, validates again, and its owner can still switch it', async t => {
  const f = fixture(t, { specialist: true })
  const commit = async message => { await git(f.kit, 'add', '-A'); await git(f.kit, 'commit', '-q', '-m', message) }
  await write(f.kit, Object.fromEntries(RETIRED.map(path => [path, `# ${path.slice(7, -3)}\n\n## Base Agent\n\nsynthetic\n`])))
  await write(f.root, {
    'agents/roster.md': '# Roster\n\n| Role id | Role file | Wrapper file | Model | Reasoning | Status |\n|---|---|---|---|---|---|\n| pm | agents/pm.md | main session | inherits main session | medium | active |\n| backend | agents/backend.md | .claude/agents/tag-list-fixture-backend.md | opus | high | active |\n',
    '.claude/agents/tag-list-fixture-backend.md': '---\nname: "tag-list-fixture-backend"\ndescription: "backend builder"\nmodel: "opus"\neffort: "high"\nmaxTurns: 40\n---\n\nRead agents/backend.md.\n',
  })
  const charter = join(f.kit, 'charter.template.md'), slim = await readFile(charter, 'utf8'), architect = /^\| `architect` \|.*\n/m
  await writeFile(charter, slim.replace(architect, '$&| `backend` | server logic, APIs, auth, integrations |\n')); assert.notEqual(await readFile(charter, 'utf8'), slim)
  await git(f.kit, 'init', '-q'); await git(f.kit, 'config', 'maintenance.auto', 'false'); await commit('a kit with the mode')
  await writeFile(join(f.root, 'kit.lock'), `instance_schema=1\nkit_commit=${await head(f.kit)}\n`)
  const validate = () => exec('bash', [join(f.kit, 'scripts/validate-team.sh'), '--mode', 'deployment', f.root]).then(r => r.stdout, e => e.stdout).then(text => text.replace(/^PASS - kit-lock: .*\n/m, ''))
  const before = await validate(); assert.match(before, /^WARN - team-mode: this is an earlier team/m); assert.doesNotMatch(before, /^FAIL - /m); assert.match(before, /^RESULT: DEPLOYMENT-STRUCTURALLY-COMPLETE/m)
  await writeFile(charter, slim)
  for (const path of RETIRED) await unlink(join(f.kit, path))
  await commit('the mode is removed')
  const { code, out } = await pin(f.root)
  assert.equal(code, 0, out); assert.deepEqual(out.match(/^(REVIEW|UPDATED|WARN) - [^:]+/gm), ['REVIEW - charter.md'])
  assert.match(await validate(), /^FAIL - kit-review: 1 open .*charter\.md/m)
  const review = await reviewOf(f.root); assert.deepEqual(itemsFor(review, 'charter.template.md'), ['charter.md'])
  await writeFile(join(f.root, 'kit-upgrade-review.md'), review.replace('- [ ] charter.md', '- [x] charter.md'))
  assert.equal((await validate()).replace(/^PASS - kit-review: .*\n/m, ''), before.replace(/^PASS - kit-review: .*\n/m, ''))
  assert.equal(f.apply().errors, undefined)
  assert.equal(JSON.parse(await readFile(join(f.root, 'profiles/team-mode.json'), 'utf8')).status, 'live')
})

test('a role file that was only in the kit is named, with the way back, when the team still uses it', async () => {
  for (const [how, own, named] of [
    ['an active row', { 'agents/roster.md': '| qa | agents/qa.md | .claude/agents/demo-qa.md | opus | high | active |\n' }, true],
    ['a wrapper', { '.claude/agents/demo-qa.md': 'Read agents/qa.md.\n' }, true],
    ['an active row with a note', { 'agents/roster.md': '| qa | agents/qa.md | none | opus | high | `active` (UI slices only) |\n' }, true],
    ['a dormant row with a note', { 'agents/roster.md': '| qa | agents/qa.md | none | opus | high | dormant (active if UI) |\n' }, false],
    ['a dormant row', { 'agents/roster.md': '| qa | agents/qa.md | none | opus | high | dormant |\n' }, false],
    ['its own copy', { 'agents/roster.md': '| qa | agents/qa.md | none | opus | high | active |\n', 'agents/qa.md': '# QA of the team\n' }, false],
  ]) {
    await withUpgradeableInstance(async ({ upstream, root, kit }) => {
      await release(upstream, { 'agents/qa.md': '# QA\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only'); assert.equal((await pin(root)).code, 0)
      await write(root, own)
      await git(upstream, 'rm', '-q', 'agents/qa.md'); await git(upstream, 'commit', '-q', '-m', 'v3'); await git(kit, 'pull', '-q', '--ff-only')
      const { code, out } = await pin(root), line = /^WARN - agents\/qa\.md: .*: (git -C kit show \S+ > \S+)$/m.exec(out)
      assert.equal(code, 0, out); assert.equal(Boolean(line), named, `${how}\n${out}`)
      if (!named) return
      await exec('bash', ['-c', line[1]], { cwd: root })
      assert.equal(await readFile(join(root, 'agents/qa.md'), 'utf8'), '# QA\n', how)
    })
  }
})

test('a copy set aside by a stopped run is still named when its seed has left the kit', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    await release(upstream, { 'agents/qa.md': '# QA\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only'); assert.equal((await pin(root)).code, 0)
    await write(root, { 'agents/qa.md.pin-old.1': '# QA of the team\n' })
    await git(upstream, 'rm', '-q', 'agents/qa.md'); await git(upstream, 'commit', '-q', '-m', 'v3'); await git(kit, 'pull', '-q', '--ff-only')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out); assert.match(out, /^NOTE - agents\/qa\.md: a run that was stopped left the team's content in agents\/qa\.md\.pin-old\.1/m)
    assert.match(await reviewOf(root), /^- \[ \] agents\/qa\.md <- /m)
  })
})

test('a change of the kit\'s batch review protocol lists a copy the team edited', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const seed = 'config/router-worker/review-protocol.md'
    await write(root, { 'agents/router-worker-review.md': '# Router/Worker batch review\n\nsynthetic\n' })
    await release(upstream, { [seed]: '# Router/Worker batch review\n\nv2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out)
    assert.match(out, /^REVIEW - agents\/router-worker-review\.md: kit\/config\/router-worker\/review-protocol\.md changed/m)
    assert.deepEqual(itemsFor(await reviewOf(root), seed), ['agents/router-worker-review.md'])
  })
})

const read = (root, path) => readFile(join(root, path), 'utf8')
const PROTOCOL = 'config/router-worker/review-protocol.md', PROTOCOL_COPY = 'agents/router-worker-review.md'
const summaryOf = out => out.split('\n').find(line => line.startsWith('NOTE - team files'))

test('a pin updates the batch review protocol copy the team never edited, and leaves nothing to review', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    await write(root, { [PROTOCOL_COPY]: KIT[PROTOCOL] }); await exec('chmod', ['640', join(root, PROTOCOL_COPY)])
    await release(upstream, { [PROTOCOL]: '# Review protocol v2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    const planned = await pin(root, '--dry-run')
    assert.equal(planned.code, 0, planned.out)
    assert.match(planned.out, /^WOULD UPDATE - agents\/router-worker-review\.md: /m); assert.doesNotMatch(planned.out, /^(UPDATED|REVIEW) - /m)
    assert.match(summaryOf(planned.out), /1 would be updated, 0 to review/)
    assert.equal(await read(root, PROTOCOL_COPY), KIT[PROTOCOL], 'a dry run writes nothing')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out)
    assert.equal(await read(root, PROTOCOL_COPY), '# Review protocol v2\n')
    assert.equal((await stat(join(root, PROTOCOL_COPY))).mode & 0o777, 0o640, 'the file keeps its mode')
    assert.match(out, /^UPDATED - agents\/router-worker-review\.md: /m); assert.doesNotMatch(out, /^REVIEW - /m)
    assert.match(summaryOf(out), /1 updated, 0 to review/)
    await assert.rejects(reviewOf(root), 'nothing is left for a person to port')
    const again = await pin(root); assert.match(again.out, /RESULT: KIT-PIN-UNCHANGED/); assert.doesNotMatch(again.out, /UPDATED|REVIEW/)
  })
})

test('a pin updates every unedited copy of a changed seed and lists the edited ones, a missing last newline included', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const inline = '.claude/agents/INLINE_BASE_AGENT_MODE.md', edited = KIT[PROTOCOL].trimEnd()
    await write(root, { [inline]: KIT['agents/_seeds/INLINE_BASE_AGENT_MODE.template.md'], [PROTOCOL_COPY]: edited })
    await appendFile(join(root, 'agents/lifecycle.md'), '\n## [001] Backend - project entry\n')
    await rm(join(root, 'memory/pm.md'))
    await release(upstream, {
      'agents/_seeds/INLINE_BASE_AGENT_MODE.template.md': '# Inline mode v2\n', [PROTOCOL]: '# Review protocol v2\n', 'agents/lifecycle.template.md': '# Lifecycle v2\n',
      'agents/auditor.md': '# Auditor v2\n\n## Base Agent\n\nsynthetic\n', 'profiles/review.template.json': '{"v":2}\n', 'memory/pm.template.md': '# PM Memory v2\n',
    }, 'v2')
    await git(kit, 'pull', '-q', '--ff-only')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out)
    assert.deepEqual([...out.matchAll(/^UPDATED - (.+?): /gm)].map(m => m[1]).sort(), [inline, 'agents/auditor.md', 'profiles/review.json'])
    assert.deepEqual([await read(root, inline), await read(root, 'agents/auditor.md'), await read(root, 'profiles/review.json')],
      ['# Inline mode v2\n', '# Auditor v2\n\n## Base Agent\n\nsynthetic\n', '{"v":2}\n'])
    assert.equal(await read(root, PROTOCOL_COPY), edited)
    assert.deepEqual([...(await reviewOf(root)).matchAll(/^- \[ \] (.+?) <- /gm)].map(m => m[1]).sort(), ['agents/lifecycle.md', PROTOCOL_COPY])
    assert.match(summaryOf(out), /3 updated, 2 to review/)
    await assert.rejects(read(root, 'memory/pm.md'), 'a file the team does not have is not created')
  })
})

test('guard, true before pins updated copies too: a file whose new seed the install would fill in, a copy whose seed is gone, and a link stay as the team has them', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const verify = 'agents/_shared/verify-discipline.md', kept = join(root, 'shared-protocol.md')
    await writeFile(kept, KIT[PROTOCOL]); await symlink(kept, join(root, PROTOCOL_COPY))
    await unlink(join(upstream, 'agents/pm.local.template.md'))
    await release(upstream, { 'agents/_shared/verify-discipline.template.md': '# Verify {{PROJECT_NAME}}\n', [PROTOCOL]: '# Review protocol v2\n' }, 'v2')
    await git(kit, 'pull', '-q', '--ff-only')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out); assert.doesNotMatch(out, /^UPDATED - /m)
    assert.deepEqual([...out.matchAll(/^REVIEW - (.+?): /gm)].map(m => m[1]).sort(), [verify, 'agents/pm.local.md', PROTOCOL_COPY])
    assert.deepEqual([await read(root, verify), await read(root, 'agents/pm.local.md'), await readFile(kept, 'utf8')],
      [KIT['agents/_shared/verify-discipline.template.md'], KIT['agents/pm.local.template.md'], KIT[PROTOCOL]])
  })
})

test('a pin that fails between two updates keeps the old pin, and the retry finishes with no review item', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const oldLock = await lockOf(root), memory = join(root, 'memory')
    await release(upstream, { 'agents/pm.local.template.md': '# PM rules v2\n', 'memory/pm.template.md': '# PM Memory v2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    await exec('chmod', ['555', memory])
    const failed = await pin(root)
    await exec('chmod', ['755', memory])
    assert.equal(failed.code, 1, failed.out); assert.match(failed.out, /FAIL - update: memory\/pm\.md .*1 file\(s\) already updated[^]*RESULT: PIN-FAILED/)
    assert.deepEqual([await lockOf(root), await read(root, 'agents/pm.local.md'), await read(root, 'memory/pm.md')], [oldLock, '# PM rules v2\n', KIT['memory/pm.template.md']])
    const retry = await pin(root)
    assert.equal(retry.code, 0, retry.out); assert.match(retry.out, /RESULT: KIT-PINNED/)
    assert.equal(await read(root, 'memory/pm.md'), '# PM Memory v2\n')
    await assert.rejects(reviewOf(root), 'a file already updated is not listed')
  })
})

test('guard, true before pins updated copies too: a pin that is refused updates no team file', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    await write(root, { [PROTOCOL_COPY]: KIT[PROTOCOL], '.claude/settings.json': 'not json' })
    await release(upstream, { [PROTOCOL]: '# Review protocol v2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    const { code, out } = await pin(root)
    assert.equal(code, 1, out); assert.match(out, /RESULT: PIN-FAILED/)
    assert.equal(await read(root, PROTOCOL_COPY), KIT[PROTOCOL])
  })
})

// A git first on PATH that runs `action` when its arguments match `pattern`, then does what git does.
async function pinWithGit(root, pattern, action, ...flags) {
  const bin = join(root, '../bin'), { stdout } = await exec('bash', ['-c', 'command -v git'])
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'git'), `#!/bin/bash\ncase "$*" in ${pattern}) ${action} ;; esac\nexec '${stdout.trim()}' "$@"\n`, { mode: 0o755 })
  return pinIn({ ...process.env, PATH: `${bin}:${process.env.PATH}` }, root, ...flags)
}
const reviewLines = out => [...out.matchAll(/^REVIEW - (.+?): /gm)].map(m => m[1])
const asideOf = async root => (await readdir(join(root, 'agents'))).filter(name => name.includes('.pin-'))
// The copy of the protocol is the second of two updates; `during` runs shell when the pin asks git for that commit's protocol.
async function editedDuringPin(fn) {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    await write(root, { [PROTOCOL_COPY]: KIT[PROTOCOL] })
    await release(upstream, { 'agents/pm.local.template.md': '# PM rules v2\n', [PROTOCOL]: '# Review protocol v2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    const oldLock = await lockOf(root), old = oldLock.match(/kit_commit=(.+)/)[1], next = await head(kit), file = join(root, PROTOCOL_COPY)
    const during = (commit, action, seed = PROTOCOL) => pinWithGit(root, `*"cat-file blob ${commit}:${seed}"`, `if [ -d '${root}/.pin-lock' ]; then ${action}; fi`)
    const stopped = async ({ code, out }) => {
      assert.equal(code, 1, out)
      assert.match(out, /^FAIL - update: agents\/router-worker-review\.md was edited during this run.*1 file\(s\) already updated.*kit\.lock is unchanged/m)
      assert.equal(await lockOf(root), oldLock)
    }
    const listed = async () => {
      const { code, out } = await pin(root)
      assert.equal(code, 0, out); assert.match(out, /RESULT: KIT-PINNED/); assert.deepEqual(reviewLines(out), [PROTOCOL_COPY])
      assert.deepEqual(itemsFor(await reviewOf(root), PROTOCOL), [PROTOCOL_COPY])
      return out
    }
    await fn({ root, file, during, old, next, stopped, listed })
  })
}

test('an edit saved while the pin writes the new version survives, the pin does not advance, and the next run lists the file', async () => {
  await editedDuringPin(async ({ root, file, during, next, stopped, listed }) => {
    await stopped(await during(next, `echo 'team rule' >> '${file}'`))
    assert.equal(await readFile(file, 'utf8'), `${KIT[PROTOCOL]}team rule\n`)
    assert.deepEqual(await asideOf(root), [], 'nothing is left beside the file')
    await listed(); assert.equal(await readFile(file, 'utf8'), `${KIT[PROTOCOL]}team rule\n`)
  })
})

test('a link put in the file\'s place while the pin writes stays a link, and what it points to is not written', async () => {
  await editedDuringPin(async ({ root, file, during, next, stopped, listed }) => {
    const kept = join(root, 'shared-protocol.md'); await writeFile(kept, KIT[PROTOCOL])
    await stopped(await during(next, `rm '${file}'; ln -s '${kept}' '${file}'`))
    assert.equal(await readlink(file), kept); assert.equal(await readFile(kept, 'utf8'), KIT[PROTOCOL])
    assert.deepEqual(await asideOf(root), [])
    await listed()
  })
})

test('a directory put in the file\'s place while the pin writes stays as it is, and the next run lists the path', async () => {
  await editedDuringPin(async ({ root, file, during, next, stopped, listed }) => {
    await stopped(await during(next, `rm '${file}'; mkdir '${file}'; echo note > '${file}/note.md'`))
    assert.deepEqual(await readdir(file), ['note.md']); assert.deepEqual(await asideOf(root), [])
    await listed(); assert.deepEqual(await readdir(file), ['note.md'])
  })
})

for (const [what, action, content] of [
  ['file', file => `echo 'team file' > '${file}'`, async file => assert.equal(await readFile(file, 'utf8'), 'team file\n')],
  ['directory', file => `mkdir -p '${file}'`, async file => assert.deepEqual(await readdir(file), [])],
]) test(`a ${what} that appears at the path while the pin compares the set-aside copy is not overwritten, and the copy is kept and named`, async () => {
  await editedDuringPin(async ({ root, file, during, old, stopped, listed }) => {
    const run = await during(old, action(file))
    await stopped(run); await content(file)
    const [aside, ...more] = await asideOf(root)
    assert.deepEqual(more, []); assert.ok(run.out.includes(`agents/${aside}`), run.out)
    assert.equal(await read(root, `agents/${aside}`), KIT[PROTOCOL])
    assert.ok((await listed()).includes(`agents/${aside}`), 'the next run names the copy too'); await content(file)
  })
})

test('a pin killed while a file is set aside does not lose it silently: the next run lists it and names where it is', async () => {
  await editedDuringPin(async ({ root, file, during, old, listed }) => {
    await during(old, 'kill -9 $PPID')
    await assert.rejects(readFile(file)); const [aside] = (await asideOf(root)).filter(name => name.includes('.pin-old.'))
    assert.equal(await read(root, `agents/${aside}`), KIT[PROTOCOL])
    await rm(join(root, '.pin-lock'), { recursive: true })
    assert.ok((await listed()).includes(`agents/${aside}`))
  })
})

test('a pin whose set-aside file can no longer be reached fails and names it, and never says the file is updated', async () => {
  await editedDuringPin(async ({ root, file, during, old, listed }) => {
    const oldLock = await lockOf(root), agents = join(root, 'agents')
    const { code, out } = await during(old, `chmod 000 '${agents}'`)
    await exec('chmod', ['755', agents])
    assert.equal(code, 1, out); assert.match(out, /RESULT: PIN-FAILED/); assert.doesNotMatch(out, /^UPDATED - agents\/router-worker-review\.md/m)
    assert.equal(await lockOf(root), oldLock)
    await assert.rejects(readFile(file)); const [aside] = (await asideOf(root)).filter(name => name.includes('.pin-old.'))
    assert.equal(await read(root, `agents/${aside}`), KIT[PROTOCOL])
    assert.match(out, new RegExp(`^FAIL - update: agents/router-worker-review\\.md .*agents/${aside}`, 'm'))
    assert.ok((await listed()).includes(`agents/${aside}`))
  })
})

test('a file that no longer holds the new version right after the pin put it there stops the pin, and the earlier content is kept and named', async () => {
  await editedDuringPin(async ({ root, file, during, next, listed }) => {
    const oldLock = await lockOf(root)
    const { code, out } = await during(next, `if ls '${file}'.pin-old.* >/dev/null 2>&1; then echo 'team rule' >> '${file}'; fi`)
    assert.equal(code, 1, out); assert.doesNotMatch(out, /^UPDATED - agents\/router-worker-review\.md/m); assert.equal(await lockOf(root), oldLock)
    assert.equal(await readFile(file, 'utf8'), '# Review protocol v2\nteam rule\n')
    const [aside, ...more] = await asideOf(root)
    assert.deepEqual(more, []); assert.equal(await read(root, `agents/${aside}`), KIT[PROTOCOL]); assert.ok(out.includes(`agents/${aside}`), out)
    await listed()
  })
})

test('a pin stops when the folder of a team copy cannot be read, and pins once it can', async () => {
  await editedDuringPin(async ({ root, listed }) => {
    const oldLock = await lockOf(root), agents = join(root, 'agents')
    await exec('chmod', ['000', agents])
    const { code, out } = await pin(root).finally(() => exec('chmod', ['755', agents]))
    assert.equal(code, 1, out); assert.match(out, /RESULT: PIN-FAILED/); assert.doesNotMatch(out, /KIT-PINNED/)
    assert.equal(await lockOf(root), oldLock)
    const again = await pin(root)
    assert.equal(again.code, 0, again.out); assert.match(again.out, /^UPDATED - agents\/router-worker-review\.md/m)
  })
})

test('a named pipe at a copy\'s path is listed and never read', async () => {
  await editedDuringPin(async ({ root, file, listed }) => {
    await rm(file); await exec('mkfifo', [file])
    await listed(); assert.ok((await stat(file)).isFIFO())
  })
})

test('a named pipe put in the file\'s place before the pin writes it stops the pin and is never read', async () => {
  await editedDuringPin(async ({ root, file, during, next, listed }) => {
    const oldLock = await lockOf(root)
    const { code, out } = await during(next, `rm '${file}'; mkfifo '${file}'`, 'agents/pm.local.template.md')
    assert.equal(code, 1, out); assert.match(out, /^FAIL - update: agents\/router-worker-review\.md /m); assert.equal(await lockOf(root), oldLock)
    assert.deepEqual(await asideOf(root), [])
    await listed(); assert.ok((await stat(file)).isFIFO())
  })
})

test('a temporary file left by an earlier run with the same process id is not written over', async () => {
  await editedDuringPin(async ({ root, file, during, next }) => {
    const { code, out } = await during(next, `echo 'earlier run' > '${file}'.pin-tmp.$PPID`, 'agents/pm.local.template.md')
    assert.equal(code, 0, out); assert.equal(await readFile(file, 'utf8'), '# Review protocol v2\n')
    const [left, ...more] = await asideOf(root)
    assert.deepEqual(more, []); assert.equal(await read(root, `agents/${left}`), 'earlier run\n')
  })
})

test('a renamed seed lists the team\'s copy of the old path, as a deleted seed does', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    await rename(join(upstream, 'agents/auditor.md'), join(upstream, 'agents/server.md'))
    await release(upstream, {}, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out); assert.deepEqual(reviewLines(out), ['agents/auditor.md'])
    assert.equal(await read(root, 'agents/auditor.md'), KIT['agents/auditor.md'])
  })
})

test('a file is listed, not updated, when the search of its new seed for placeholders fails', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    await release(upstream, { 'agents/pm.local.template.md': '# PM rules v2\n' }, 'v2'); await git(kit, 'pull', '-q', '--ff-only')
    const { code, out } = await pinWithGit(root, '*" grep "*', 'exit 128')
    assert.equal(code, 0, out); assert.doesNotMatch(out, /^UPDATED - /m); assert.deepEqual(reviewLines(out), ['agents/pm.local.md'])
    assert.equal(await read(root, 'agents/pm.local.md'), KIT['agents/pm.local.template.md'])
  })
})

test('the dry run and the pin count the same entries to review, with an earlier open entry and one already ticked', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const next = async (files, name) => { await release(upstream, files, name); await git(kit, 'pull', '-q', '--ff-only') }
    await next({ 'charter.template.md': '# charter v2\n' }, 'v2'); assert.equal((await pin(root)).code, 0)
    await next({ 'charter.template.md': '# charter v3\n', 'CLAUDE.instance.template.md': 'v3\n', 'agents/pm.local.template.md': '# PM rules v3\n' }, 'v3')
    const counts = async (...flags) => { const { code, out } = await pin(root, ...flags); assert.equal(code, 0, out); return summaryOf(out).match(/\d+/g) }
    assert.deepEqual(await counts('--dry-run'), ['1', '3'], 'the earlier charter entry and two new ones')
    const lock = await lockOf(root)
    assert.deepEqual(await counts(), ['1', '3'])
    await writeFile(join(root, 'kit.lock'), lock); await writeFile(join(root, 'kit-upgrade-review.md'), (await reviewOf(root)).replace('- [ ] CLAUDE.md', '- [x] CLAUDE.md'))
    assert.deepEqual(await counts('--dry-run'), ['0', '2'], 'a ticked entry is not counted again')
    assert.deepEqual(await counts(), ['0', '2'])
  })
})

const wakeLines = out => out.split('\n').filter(line => line.includes('PM wake set'))
test('a pin prints by how much the kit\'s part of the PM wake set changes, as the context budget counts it, and nothing when it does not', async () => {
  await withUpgradeableInstance(async ({ upstream, root, kit }) => {
    const next = async (files, name) => { await release(upstream, files, name); await git(kit, 'pull', '-q', '--ff-only') }
    await next({ 'agents/pm.md': 'x'.repeat(408), 'charter.template.md': 'y'.repeat(4000) }, 'v2')
    const grown = /^NOTE - PM wake set: the kit's part of what a PM session reads at its start grows by ~100 tokens, from ~(\d+) to ~(\d+) \(agents\/pm\.md \+100\)/
    const planned = await pin(root, '--dry-run')
    assert.equal(planned.code, 0, planned.out); assert.match(wakeLines(planned.out).join('\n'), grown, 'a dry run says it too')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out); assert.equal(wakeLines(out).length, 1, out)
    const [, was, now] = grown.exec(wakeLines(out)[0]); assert.equal(now - was, 100, 'the charter is the instance\'s own file and is not counted')
    await next({ 'agents/pm.md': 'x'.repeat(208), 'docs/other.md': 'z'.repeat(400) }, 'v3')
    assert.match(wakeLines((await pin(root)).out).join('\n'), /shrinks by ~50 tokens, from ~\d+ to ~\d+ \(agents\/pm\.md -50\)/)
    await next({ 'docs/other.md': 'z'.repeat(800) }, 'v4')
    const same = await pin(root); assert.match(same.out, /RESULT: KIT-PINNED/); assert.deepEqual(wakeLines(same.out), [])
    await next({ 'decisions/README.md': 'd'.repeat(80) }, 'v5')
    assert.match(wakeLines((await pin(root)).out).join('\n'), /grows by ~20 tokens, .*\(decisions\/README\.md \+20\)/, 'a file the old pin did not hold counts whole')
    await next({ 'decisions/README.md': 'd'.repeat(40), 'agents/pm.md': 'x'.repeat(248) }, 'v6')
    assert.match(wakeLines((await pin(root)).out).join('\n'), /changes and stays at ~\d+ tokens \((?=.*agents\/pm\.md \+10).*decisions\/README\.md -10/, 'growth and shrinkage of the same size are both named')
  })
})

const LOCKS = ['.lifecycle.lock/1.x', 'rw-batch-reviews.json.lock/1.x']
const unignored = root => Promise.all(LOCKS.map(path => git(root, 'check-ignore', '-q', path).then(() => null, () => path))).then(found => found.filter(Boolean))
test('the locks the kit makes in the instance root are kept out of Git: at bootstrap, at the next pin of an older instance, and in the kit\'s own .gitignore', async () => {
  assert.deepEqual(await unignored(fileURLToPath(new URL('../', import.meta.url))), [])
  await withUpgradeableInstance(async ({ root, kit }) => {
    assert.match((await pin(root)).out, /RESULT: KIT-PIN-UNCHANGED/)
    await assert.rejects(readFile(join(root, '.gitignore')), 'outside a Git work tree nothing is written')
    await git(root, 'init', '-q'); await writeFile(join(root, '.gitignore'), 'node_modules/')
    const planned = await pin(root, '--dry-run')
    assert.match(planned.out, /PLAN - \.gitignore: would add \/\.lifecycle\.lock\/, \/rw-batch-reviews\.json\.lock\n/)
    assert.equal(await readFile(join(root, '.gitignore'), 'utf8'), 'node_modules/', 'a dry run writes nothing')
    const { code, out } = await pin(root)
    assert.equal(code, 0, out); assert.match(out, /ignored: added \/\.lifecycle\.lock\/ [^]*RESULT: KIT-PIN-UNCHANGED/)
    assert.deepEqual(await unignored(root), [])
    const text = 'node_modules/\n/.lifecycle.lock/\n/rw-batch-reviews.json.lock\n'
    assert.equal(await readFile(join(root, '.gitignore'), 'utf8'), text)
    const again = await pin(root); assert.doesNotMatch(again.out, /gitignore/); assert.equal(await readFile(join(root, '.gitignore'), 'utf8'), text)
    const fresh = join(root, '../fresh'); await mkdir(fresh); await git(fresh, 'init', '-q'); await exec('git', ['clone', '-q', kit, join(fresh, 'kit')])
    await exec('bash', [BOOTSTRAP, '--mode', 'router-worker', '--project-name', 'Demo', fresh])
    assert.deepEqual(await unignored(fresh), [])
  })
})
