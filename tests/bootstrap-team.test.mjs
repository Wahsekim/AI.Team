// Tests for scripts/bootstrap-team.sh (remediation plan P1-02, lean scope):
// idempotent instantiation, never-overwrite, --dry-run, substitutions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, readFile, rm, access, copyFile, symlink, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)
const SCRIPT = fileURLToPath(new URL('../scripts/bootstrap-team.sh', import.meta.url))

const SEEDS = {
  'charter.template.md': '# {{PROJECT_NAME}} - AI Team Charter\n\nBody.\n',
  'profiles/project.template.md': 'name: "{{PROJECT_NAME | ask:first_start}}"\nrepo: "{{PRODUCT_REPO_PATH | ask:first_start | e.g. ../x}}"\ntracker: "{{ISSUE_TRACKER | ask:first_start | default:file-ledger}}"\n',
  'profiles/stack.template.md': '# Stack {{STACK | ask:first_start}}\n',
  'agents/roster.template.md': '# Roster for {{PROJECT_NAME}}\n',
  'agents/_shared/verify-discipline.template.md': '# Verify {{VERIFY_COMMANDS | ask:first_start}}\n',
  'agents/_shared/browser-access.template.md': '# Browser {{BROWSER_TOOL | ask:first_use}}\n',
  'CLAUDE.md': 'When the owner says `start {{PROJECT_NAME | localized at bootstrap}}`...\n',
}

async function withKit(fn) {
  const root = await mkdtemp(join(tmpdir(), 'ai-team-bootstrap-'))
  try {
    for (const [rel, content] of Object.entries(SEEDS)) {
      const abs = join(root, rel)
      await mkdir(dirname(abs), { recursive: true })
      await writeFile(abs, content)
    }
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const ROUTER_WORKER = ['--mode', 'router-worker']
const run = async (root, ...flags) => (await exec('bash', [SCRIPT, ...ROUTER_WORKER, ...flags, root])).stdout
// A root that has a team is run again with no mode; it is the only run a single-root layout has.
const rerun = async (root, ...flags) => (await exec('bash', [SCRIPT, ...flags, root])).stdout
const ROSTER = '# Roster of {{PROJECT_NAME}}\n\n| Role id | Role file |\n|---|---|\n| builder | agents/builder.md |\n'
const withTeam = (layout, fn) => layout(async root => {
  await mkdir(join(root, 'agents'), { recursive: true })
  await writeFile(join(root, 'agents/roster.md'), ROSTER)
  return await fn(root)
})
const LAYOUTS = [['two-root', fn => withInstance(fn), 'kit/'], ['single-root', fn => withKit(fn), '']]
const exists = p => access(p).then(() => true, () => false)

for (const [name, layout, seeds] of LAYOUTS) {
  test(`${name} root that has a team: missing seeds are instantiated with the values given, and its roster is kept`, async () => {
    await withTeam(layout, async root => {
      const out = await rerun(root, '--project-name', 'StockUp', '--product-repo', '/abs/product')
      assert.match(out, /RESULT: INSTANTIATED-PENDING-INTERVIEW/, 'ask:first_start placeholders remain, so the verdict must say the interview is pending')
      for (const target of ['charter.md', 'profiles/project.md', 'profiles/stack.md', 'agents/_shared/verify-discipline.md']) {
        assert.ok(await exists(join(root, target)), `${target} missing`)
      }
      assert.equal(await readFile(join(root, 'agents/roster.md'), 'utf8'), ROSTER)
      assert.match(await readFile(join(root, 'charter.md'), 'utf8'), /# StockUp - AI Team Charter/)
      const project = await readFile(join(root, 'profiles/project.md'), 'utf8')
      assert.match(project, /name: "StockUp"/)
      assert.match(project, /repo: "\/abs\/product"/)
      assert.match(project, /\{\{ISSUE_TRACKER/, 'unrelated placeholders stay for the PM interview')
      assert.match(await readFile(join(root, 'CLAUDE.md'), 'utf8'), /`start StockUp`/)
    })
  })

  test(`${name} root that has a team: a second run changes nothing, and an owner's edit is preserved`, async () => {
    await withTeam(layout, async root => {
      await rerun(root, '--project-name', 'X')
      await writeFile(join(root, 'profiles/project.md'), 'HUMAN EDITED\n')
      const before = await snapshot(root), out = await rerun(root, '--project-name', 'DIFFERENT')
      assert.match(out, /SKIP - charter\.md: already instantiated/)
      assert.equal(await snapshot(root), before)
    })
  })

  test(`${name} root that has a team: a missing mandatory seed fails with nothing written, and an instantiated target satisfies the check`, async () => {
    await withTeam(layout, async root => {
      await rm(join(root, seeds, 'profiles/stack.template.md'))
      const before = await snapshot(root)
      await assert.rejects(exec('bash', [SCRIPT, root]), e => {
        assert.equal(e.code, 1); assert.match(e.stdout, /mandatory seed (kit\/)?profiles\/stack\.template\.md missing/)
        assert.match(e.stdout, /RESULT: BOOTSTRAP-FAILED/); return true
      })
      assert.equal(await snapshot(root), before)
      await mkdir(join(root, 'profiles'), { recursive: true })
      await writeFile(join(root, 'profiles/stack.md'), '# Stack already instantiated\n')
      assert.match(await rerun(root), /RESULT: INSTANTIATED-PENDING-INTERVIEW/)
    })
  })
}

test('a root that has a team needs no roster seed, and the open questions of its own roster count', async () => {
  await withTeam(withInstance, async root => {
    await stripInterviewPlaceholders(root)
    await rm(join(root, 'kit/agents/roster.template.md'))
    assert.match(await rerun(root), /RESULT: PENDING-STAFFING/)
    await writeFile(join(root, 'agents/roster.md'), `${ROSTER}{{BUILDER_MODEL | ask:first_start}}\n`)
    assert.match(await rerun(root), /TODO - agents\/roster\.md: 1 ask:first_start[^]*RESULT: INSTANTIATED-PENDING-INTERVIEW/)
  })
})

test('the verdict of a root that has a team is the same with and without --mode router-worker, and never sends it to install', async () => {
  const verdictOf = out => out.trim().split('\n').at(-1)
  for (const profile of [null, '{"mode": "router-worker", "status": "live"}\n']) {
    await withTeam(withInstance, async root => {
      await stripInterviewPlaceholders(root)
      if (profile) { await mkdir(join(root, 'profiles'), { recursive: true }); await writeFile(join(root, 'profiles/team-mode.json'), profile) }
      await rerun(root)
      assert.equal(verdictOf(await run(root)), verdictOf(await rerun(root)))
      await writeFile(join(root, 'agents/roster.md'), `${ROSTER}{{BUILDER_MODEL | ask:first_start}}\n`)
      const given = await run(root)
      assert.match(given, /TODO - agents\/roster\.md: 1 ask:first_start/)
      assert.match(verdictOf(given), /INSTANTIATED-PENDING-INTERVIEW/)
      assert.doesNotMatch(verdictOf(given), /team-mode\.mjs install/)
      await writeFile(join(root, 'charter.md'), '{{BUDGET | ask:first_start}}\n')
      assert.equal(verdictOf(await run(root)), verdictOf(await rerun(root)))
    })
  }
})

test('a run on an earlier team says what it is and what its owner does next; a live Router/Worker team is told nothing of it', async () => {
  const told = /WARN - mode: .*an earlier team.*team-mode\.mjs switch rw REQUEST\.json, or switch rw alone when holiday\/router-worker holds a packed team; not with install/
  await withTeam(withInstance, async root => {
    assert.match(await rerun(root), told)
    assert.match(await run(root), told)
    await writeFile(join(root, 'profiles/team-mode.json'), '{"mode": "router-worker", "status": "live"}\n')
    assert.doesNotMatch(await rerun(root), /earlier team/)
  })
  await withTeam(withKit, async root => assert.match(await rerun(root), /WARN - mode: .*an earlier team.*migrate-to-instance\.sh.*switch rw/))
})

test('browser-access.md is created only with --ui', async () => {
  await withInstance(async root => {
    await run(root)
    assert.ok(!(await exists(join(root, 'agents/_shared/browser-access.md'))))
    await run(root, '--ui')
    assert.ok(await exists(join(root, 'agents/_shared/browser-access.md')))
  })
})

test('idempotent: second run changes nothing and reports skips', async () => {
  await withInstance(async root => {
    await run(root, '--project-name', 'X')
    const before = await readFile(join(root, 'charter.md'), 'utf8')
    const out2 = await run(root, '--project-name', 'DIFFERENT')
    assert.match(out2, /SKIP - charter\.md: already instantiated/)
    const after = await readFile(join(root, 'charter.md'), 'utf8')
    assert.equal(after, before, 'second run must not rewrite instantiated files')
  })
})

test('never overwrites human edits', async () => {
  await withInstance(async root => {
    await run(root)
    await writeFile(join(root, 'profiles/project.md'), 'HUMAN EDITED\n')
    await run(root, '--project-name', 'Y')
    assert.equal(await readFile(join(root, 'profiles/project.md'), 'utf8'), 'HUMAN EDITED\n')
  })
})

test('--dry-run writes nothing', async () => {
  await withTeam(withKit, async root => {
    const out = await rerun(root, '--dry-run', '--project-name', 'Z')
    assert.match(out, /DRY-RUN/)
    assert.ok(!(await exists(join(root, 'charter.md'))))
    const claude = await readFile(join(root, 'CLAUDE.md'), 'utf8')
    assert.match(claude, /\{\{PROJECT_NAME/, 'dry-run must not localize CLAUDE.md')
  })
})

test('relative --product-repo is normalized to an absolute path', async () => {
  await withInstance(async root => {
    await run(root, '--product-repo', '../product')
    const project = await readFile(join(root, 'profiles/project.md'), 'utf8')
    const m = /repo: "([^"]+)"/.exec(project)
    assert.ok(m && m[1].startsWith('/'), `expected absolute path, got: ${m && m[1]}`)
  })
})

test('reports remaining ask:first_start placeholders as TODO', async () => {
  await withInstance(async root => {
    const out = await run(root)
    assert.match(out, /TODO - profiles\/project\.md: \d+ ask:first_start/)
  })
})

test('unknown flag fails fast', async () => {
  await withInstance(async root => {
    try {
      await exec('bash', [SCRIPT, ...ROUTER_WORKER, '--bogus', root])
      assert.fail('expected nonzero exit for unknown flag')
    } catch (e) {
      assert.equal(e.code, 1)
      assert.match(String(e.stdout), /FAIL - args/)
      assert.match(String(e.stdout), /BOOTSTRAP-FAILED/)
    }
  })
})

test('N-07: flag without a value fails fast instead of hanging the arg loop', async () => {
  await withInstance(async root => {
    try {
      // timeout guards against the old infinite-shift bug regressing
      await exec('bash', [SCRIPT, ...ROUTER_WORKER, root, '--project-name'], { timeout: 5000 })
      assert.fail('expected nonzero exit for missing flag value')
    } catch (e) {
      assert.equal(e.code, 1, `expected clean failure, got: ${e.killed ? 'TIMEOUT (arg loop hang regressed)' : e.code}`)
      assert.match(String(e.stdout), /requires a value/)
      assert.match(String(e.stdout), /BOOTSTRAP-FAILED/)
    }
  })
})

test('N-07: missing mandatory seed -> BOOTSTRAP-FAILED exit 1, not a silent SKIP', async () => {
  await withInstance(async root => {
    await rm(join(root, 'kit/profiles/stack.template.md'))
    try {
      await exec('bash', [SCRIPT, ...ROUTER_WORKER, root])
      assert.fail('expected nonzero exit for missing mandatory seed')
    } catch (e) {
      assert.equal(e.code, 1)
      assert.match(String(e.stdout), /mandatory seed kit\/profiles\/stack\.template\.md missing/)
      assert.match(String(e.stdout), /BOOTSTRAP-FAILED/)
    }
  })
})

test('N-07: already-instantiated target satisfies the mandatory-seed check', async () => {
  await withInstance(async root => {
    await rm(join(root, 'kit/profiles/stack.template.md'))
    await mkdir(join(root, 'profiles'), { recursive: true })
    await writeFile(join(root, 'profiles/stack.md'), '# Stack already instantiated\n')
    const out = await run(root)
    assert.match(out, /RESULT: INSTANTIATED-PENDING-INTERVIEW|RESULT: PENDING-STAFFING|RESULT: BOOTSTRAPPED/)
  })
})

test('R-09: BOOTSTRAPPED is never printed over an incomplete deployment', async () => {
  await withInstance(async root => {
    // Seeds without ask:first_start placeholders — old logic would print
    // BOOTSTRAPPED although wrappers/ledgers are absent.
    await stripInterviewPlaceholders(root)
    await standInInstall(root)
    const out = await run(root, '--project-name', 'X')
    assert.match(out, /RESULT: PENDING-STAFFING/, `must not claim BOOTSTRAPPED without a structurally-complete deployment:\n${out}`)
    assert.ok(!/RESULT: BOOTSTRAPPED/.test(out))
  })
})

test('F-07/R5-12a: a lock held by a LIVE owner pid blocks a concurrent run', async () => {
  await withInstance(async root => {
    await mkdir(join(root, '.bootstrap-lock'))
    await writeFile(join(root, '.bootstrap-lock', 'pid'), `${process.pid}\n`)
    try {
      await exec('bash', [SCRIPT, ...ROUTER_WORKER, root])
      assert.fail('expected nonzero exit while the lock is held')
    } catch (e) {
      assert.equal(e.code, 1)
      assert.match(String(e.stdout), /another bootstrap appears to be in progress/)
      assert.match(String(e.stdout), /BOOTSTRAP-FAILED/)
    }
  })
})

test('R5-12a: stale lock with a dead owner pid is reclaimed and the run proceeds', async () => {
  await withInstance(async root => {
    // A shell that echoes its own pid and exits: a guaranteed-dead owner.
    const { stdout: pidOut } = await exec('sh', ['-c', 'echo $$'])
    await mkdir(join(root, '.bootstrap-lock'))
    await writeFile(join(root, '.bootstrap-lock', 'pid'), pidOut)
    const out = await run(root)
    assert.match(out, /WARN - lock: stale .*reclaiming/, 'must announce the stale-lock takeover')
    assert.match(out, /RESULT: /)
    assert.ok(!(await exists(join(root, '.bootstrap-lock'))), 'reclaimed lock must be released after the run')
  })
})

test('R6-09: a FRESH ownerless lock (no pid file, current mtime) is treated as held — BOOTSTRAP-FAILED, not reclaimed', async () => {
  await withInstance(async root => {
    // A concurrent bootstrap inside its mkdir->pid-write init window looks
    // exactly like this — reclaiming it would let two bootstraps run at once.
    await mkdir(join(root, '.bootstrap-lock'))
    try {
      await exec('bash', [SCRIPT, ...ROUTER_WORKER, root])
      assert.fail('expected nonzero exit for a fresh ownerless lock')
    } catch (e) {
      assert.equal(e.code, 1)
      assert.match(String(e.stdout), /ownerless but fresh/)
      assert.match(String(e.stdout), /BOOTSTRAP-FAILED/)
    }
    assert.ok(await exists(join(root, '.bootstrap-lock')), 'a fresh ownerless lock must not be reclaimed or deleted')
  })
})

test('R6-09: an ownerless lock with dir mtime older than 10s is reclaimed after the grace re-read', async () => {
  await withInstance(async root => {
    await mkdir(join(root, '.bootstrap-lock'))
    const old = new Date(Date.now() - 30_000)
    await utimes(join(root, '.bootstrap-lock'), old, old)
    const out = await run(root)
    assert.match(out, /WARN - lock: stale .*reclaiming/, 'must announce the stale-lock takeover')
    assert.match(out, /RESULT: /)
    assert.ok(!(await exists(join(root, '.bootstrap-lock'))), 'reclaimed lock must be released after the run')
  })
})

test('F-07: bootstrap lock is released after a run (subsequent run proceeds)', async () => {
  await withInstance(async root => {
    await run(root)
    const out = await run(root)
    assert.match(out, /RESULT: /)
  })
})

// R5-08 fixtures: copy the script into a scripts dir we control so the compat
// and validator gates run against fakes instead of the real kit checkers.
async function withGateFakes(root, { compatBody, compatMode = 0o644 } = {}) {
  const sdir = join(root, 'kit-scripts')
  await mkdir(sdir, { recursive: true })
  await copyFile(SCRIPT, join(sdir, 'bootstrap-team.sh'))
  for (const name of ['scope-kit-reads.mjs', 'ignore-locks.mjs', 'install-external-setting.mjs']) await symlink(join(dirname(SCRIPT), name), join(sdir, name))
  await writeFile(join(sdir, 'validate-team.sh'), '#!/bin/bash\necho "RESULT: PASS (fake validator)"\nexit 0\n', { mode: 0o755 })
  if (compatBody !== undefined) {
    await writeFile(join(sdir, 'check-claude-compat.sh'), compatBody, { mode: compatMode })
  }
  return join(sdir, 'bootstrap-team.sh')
}

// Seeds without ask:first_start placeholders, so the verdict is decided by the
// gates alone (same shape as the R-09 test above).
async function stripInterviewPlaceholders(root) {
  await writeFile(join(root, 'kit/profiles/project.template.md'), 'name: fixed\n')
  await writeFile(join(root, 'kit/profiles/stack.template.md'), '# Stack fixed\n')
  await writeFile(join(root, 'kit/agents/_shared/verify-discipline.template.md'), '# Verify fixed\n')
}

// What the first install leaves for the gates to judge: with no roster the verdict is PENDING-INSTALL.
async function standInInstall(root) {
  await mkdir(join(root, 'agents'), { recursive: true }); await writeFile(join(root, 'agents/roster.md'), '# Roster\n')
  await mkdir(join(root, 'profiles'), { recursive: true }); await writeFile(join(root, 'profiles/team-mode.json'), '{"mode": "router-worker", "status": "live"}\n')
}

test('R5-08: non-executable FAILING compat checker still runs and blocks BOOTSTRAPPED', async () => {
  await withInstance(async root => {
    await stripInterviewPlaceholders(root)
    await standInInstall(root)
    const script = await withGateFakes(root, {
      compatBody: '#!/bin/bash\necho "compat: FAIL (fake)"\nexit 1\n',
      compatMode: 0o644, // exec bit dropped (copy/unzip shape) — gate must run anyway
    })
    const { stdout } = await exec('bash', [script, ...ROUTER_WORKER, '--project-name', 'X', root])
    assert.match(stdout, /RESULT: PENDING-RUNTIME-COMPAT/, `failing checker must gate the verdict:\n${stdout}`)
    assert.ok(!/RESULT: BOOTSTRAPPED/.test(stdout))
  })
})

test('R5-08: MISSING compat checker fails closed — never BOOTSTRAPPED', async () => {
  await withInstance(async root => {
    await stripInterviewPlaceholders(root)
    await standInInstall(root)
    const script = await withGateFakes(root) // no check-claude-compat.sh at all
    const { stdout } = await exec('bash', [script, ...ROUTER_WORKER, '--project-name', 'X', root])
    assert.match(stdout, /WARN - compat: .*missing.*fail-closed/, 'the unrun gate must be announced')
    assert.match(stdout, /RESULT: PENDING-RUNTIME-COMPAT/)
    assert.ok(!/RESULT: BOOTSTRAPPED/.test(stdout))
  })
})

test('R5-08 control: passing compat checker + clean validator -> BOOTSTRAPPED', async () => {
  await withInstance(async root => {
    await stripInterviewPlaceholders(root)
    await standInInstall(root)
    const script = await withGateFakes(root, {
      compatBody: '#!/bin/bash\necho "compat: PASS (fake)"\nexit 0\n',
    })
    const { stdout } = await exec('bash', [script, ...ROUTER_WORKER, '--project-name', 'X', root])
    assert.match(stdout, /RESULT: BOOTSTRAPPED/, `fail-closed gate must still be satisfiable:\n${stdout}`)
  })
})

test('R-09: no render-tmp litter is left behind after a successful run', async () => {
  await withInstance(async root => {
    await run(root, '--project-name', 'X')
    const { readdir } = await import('node:fs/promises')
    const all = []
    for (const dir of ['.', 'profiles', 'agents/_shared']) {
      for (const f of await readdir(join(root, dir))) all.push(f)
    }
    assert.ok(all.every(f => !f.includes('.render-tmp.')), `tmp litter: ${all.filter(f => f.includes('.render-tmp.'))}`)
  })
})

// ADR 0009: two-root bootstrap. The kit lives at <instance>/kit and is never written.
const KIT_ONLY = {
  'CLAUDE.instance.template.md': 'Instance primer. Say `start {{PROJECT_NAME | localized at bootstrap}}`.\n',
  '.claude/workflows/run-n-rounds.js': '// engine {{PROJECT_NAME}}\n',
  'profiles/review.template.json': '{"schemaVersion": 1, "triggers": [], "rules": [], "adrs": []}\n',
  'agents/pm.local.template.md': '# PM rules of this team\n\n| Tier | Shape | Start band (tokens) |\n|---|---|---|\n',
  'agents/lifecycle.template.md': '# Lifecycle\n## [NNN] {{ROLE_DISPLAY_NAME}}\nNext NNN to assign: **001**\n',
  'agents/lessons.template.md': '# Lessons Index\n',
  'memory/pm.template.md': '# PM Memory\n',
  'pm-decisions.template.md': '# PM Decisions for {{PROJECT_NAME}}\n',
}

async function withInstance(fn) {
  const root = await mkdtemp(join(tmpdir(), 'ai-team-instance-'))
  try {
    for (const [rel, content] of Object.entries({ ...SEEDS, ...KIT_ONLY })) {
      const abs = join(root, 'kit', rel)
      await mkdir(dirname(abs), { recursive: true })
      await writeFile(abs, content)
    }
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function snapshot(dir) {
  const { stdout } = await exec('bash', ['-c', 'cd "$1" && find . -type f -exec shasum -a 256 {} + | sort', 'sh', dir])
  return stdout
}

test('ADR 0009: two-root bootstrap writes the instance and leaves kit/ byte-identical', async () => {
  await withInstance(async root => {
    const before = await snapshot(join(root, 'kit'))
    const out = await run(root, '--project-name', 'StockUp', '--product-repo', '/abs/product', '--ui')
    assert.match(out, /RESULT: INSTANTIATED-PENDING-INTERVIEW/)
    assert.doesNotMatch(out, /legacy single-root/)
    assert.equal(await snapshot(join(root, 'kit')), before, 'bootstrap must not write under kit/')
    assert.equal(await exists(join(root, 'agents/roster.md')), false, 'the roster comes with the install')
    for (const target of ['charter.md', 'profiles/project.md', 'profiles/stack.md',
      'agents/_shared/verify-discipline.md', 'agents/_shared/browser-access.md']) {
      assert.ok(await exists(join(root, target)), `${target} missing in the instance root`)
    }
    assert.match(await readFile(join(root, 'charter.md'), 'utf8'), /# StockUp - AI Team Charter/)
    assert.match(await readFile(join(root, 'profiles/project.md'), 'utf8'), /name: "StockUp"\nrepo: "\/abs\/product"\ntracker: "\{\{ISSUE_TRACKER/)
    assert.match(await readFile(join(root, 'CLAUDE.md'), 'utf8'), /`start StockUp`/)
    assert.equal(await readFile(join(root, '.claude/workflows/run-n-rounds.js'), 'utf8'), KIT_ONLY['.claude/workflows/run-n-rounds.js'],
      'the engine is copied verbatim, never substituted')
    assert.equal(await readFile(join(root, 'kit.lock'), 'utf8'), 'instance_schema=1\nkit_commit=unversioned\n')
  })
})

test('ADR 0009: kit.lock records the kit commit when kit/ is its own Git repository', async () => {
  await withInstance(async root => {
    const git = (...args) => exec('git', ['-C', join(root, 'kit'), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args])
    await git('init', '-q'); await git('add', '-A'); await git('commit', '-q', '-m', 'kit')
    const { stdout } = await git('rev-parse', 'HEAD')
    await run(root)
    assert.equal(await readFile(join(root, 'kit.lock'), 'utf8'), `instance_schema=1\nkit_commit=${stdout.trim()}\n`)
    const { stdout: status } = await git('status', '--porcelain')
    assert.equal(status, '', 'kit work tree must stay clean')
  })
})

test('ADR 0009: two-root bootstrap is idempotent and never overwrites instance edits', async () => {
  await withInstance(async root => {
    await run(root, '--project-name', 'X')
    await writeFile(join(root, 'CLAUDE.md'), 'OWNER EDIT\n')
    await writeFile(join(root, 'kit.lock'), 'instance_schema=1\nkit_commit=pinned-by-owner\n')
    const out = await run(root, '--project-name', 'Y')
    assert.match(out, /SKIP - CLAUDE\.md: already instantiated/)
    assert.equal(await readFile(join(root, 'CLAUDE.md'), 'utf8'), 'OWNER EDIT\n')
    assert.equal(await readFile(join(root, 'kit.lock'), 'utf8'), 'instance_schema=1\nkit_commit=pinned-by-owner\n')
    assert.match(await readFile(join(root, 'charter.md'), 'utf8'), /# X - AI Team Charter/)
  })
})

test('two-root bootstrap seeds agents/pm.local.md once and never overwrites the team\'s rows', async () => {
  await withInstance(async root => {
    await run(root, '--project-name', 'X')
    assert.equal(await readFile(join(root, 'agents/pm.local.md'), 'utf8'), KIT_ONLY['agents/pm.local.template.md'])
    const own = `${KIT_ONLY['agents/pm.local.template.md']}| rw-doc-check | document check | 40-55K |\n`
    await writeFile(join(root, 'agents/pm.local.md'), own)
    const out = await run(root, '--project-name', 'X')
    assert.match(out, /SKIP - agents\/pm\.local\.md: already present/)
    assert.equal(await readFile(join(root, 'agents/pm.local.md'), 'utf8'), own)
  })
})

test('ADR 0009: --kit must be <instance>/kit; any other location fails before writing', async () => {
  await withInstance(async root => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'ai-team-elsewhere-'))
    try {
      await assert.rejects(exec('bash', [SCRIPT, ...ROUTER_WORKER, '--kit', join(root, 'kit'), elsewhere]), e => {
        assert.equal(e.code, 1); assert.match(e.stdout, /RESULT: BOOTSTRAP-FAILED/); return true
      })
      assert.ok(!(await exists(join(elsewhere, 'charter.md'))))
      await assert.rejects(exec('bash', [SCRIPT, ...ROUTER_WORKER, '--kit', join(root, 'missing'), root]), e => {
        assert.match(e.stdout, /RESULT: BOOTSTRAP-FAILED/); return true
      })
    } finally { await rm(elsewhere, { recursive: true, force: true }) }
  })
})

test('ADR 0009: --dry-run in two-root mode writes nothing', async () => {
  await withInstance(async root => {
    const out = await run(root, '--dry-run')
    assert.match(out, /PLAN - CLAUDE\.md: would instantiate from kit\/CLAUDE\.instance\.template\.md/)
    assert.match(out, /RESULT: DRY-RUN/)
    for (const target of ['charter.md', 'CLAUDE.md', 'kit.lock', '.claude']) assert.ok(!(await exists(join(root, target))))
  })
})

const IGNORED = ['kit/tests/', 'kit/.github/']
const DENIED = 'Read(./kit/tests/**)'

test('two-root bootstrap keeps kit tests and CI out of searches and reads, and keeps every other setting', async () => {
  await withInstance(async root => {
    const hooks = { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'node "/x/hook.mjs"' }] }] }
    await mkdir(join(root, '.claude'), { recursive: true })
    await writeFile(join(root, '.claude/settings.json'), JSON.stringify({ model: 'opus', hooks, permissions: { allow: ['Read'], deny: ['Read(./secret)'] } }))
    await writeFile(join(root, '.ignore'), 'node_modules/')
    const out = await run(root)
    assert.match(out, /DONE - \.ignore: added kit\/tests\//)
    const ignore = (await readFile(join(root, '.ignore'), 'utf8')).split('\n')
    assert.equal(ignore[0], 'node_modules/', 'the team\'s own line is kept')
    for (const path of IGNORED) assert.ok(ignore.includes(path), `${path} is ignored`)
    assert.deepEqual(JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')),
      { model: 'opus', hooks, permissions: { allow: ['Read'], deny: ['Read(./secret)', DENIED] } })
    const before = await snapshot(root)
    assert.match(await run(root), /SKIP - \.ignore, \.claude\/settings\.json: kit development material already kept out of reads/)
    assert.equal(await snapshot(root), before, 'a second run changes nothing')
  })
})

test('two-root bootstrap creates .ignore and the settings file when absent, and fails on a settings file it cannot extend', async () => {
  await withInstance(async root => {
    await run(root)
    const ignore = await readFile(join(root, '.ignore'), 'utf8')
    for (const path of IGNORED) assert.match(ignore, new RegExp(`^${path.replace(/[.]/g, '\\.')}$`, 'm'))
    assert.deepEqual(JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')), { permissions: { deny: [DENIED] } })
  })
  await withInstance(async root => {
    await mkdir(join(root, '.claude'), { recursive: true })
    await writeFile(join(root, '.claude/settings.json'), '{"permissions": {"deny": "Read(./x)"}}')
    await assert.rejects(exec('bash', [SCRIPT, ...ROUTER_WORKER, root]), e => {
      assert.equal(e.code, 1); assert.match(e.stdout, /settings\.json is not a JSON object whose permissions\.deny is a list/)
      assert.match(e.stdout, /RESULT: BOOTSTRAP-FAILED/); return true
    })
    assert.equal(await readFile(join(root, '.claude/settings.json'), 'utf8'), '{"permissions": {"deny": "Read(./x)"}}', 'the settings are left as they were')
  })
})

test('ADR 0009: single-root bootstrap still works and is reported as legacy', async () => {
  await withTeam(withKit, async root => {
    const out = await rerun(root, '--project-name', 'StockUp')
    assert.match(out, /WARN - layout: legacy single-root/)
    assert.match(out, /RESULT: INSTANTIATED-PENDING-INTERVIEW/)
    assert.ok(!(await exists(join(root, 'kit.lock'))))
    assert.ok(!(await exists(join(root, '.ignore'))), 'a single-root checkout is the kit: its tests are not hidden')
  })
})

test('ADR 0009: two-root bootstrap seeds the ledgers verbatim', async () => {
  await withInstance(async root => {
    await run(root, '--project-name', 'StockUp')
    for (const [seed, target] of [['agents/lifecycle.template.md', 'agents/lifecycle.md'], ['agents/lessons.template.md', 'agents/lessons.md'],
      ['memory/pm.template.md', 'memory/pm.md'], ['pm-decisions.template.md', 'pm-decisions.md']]) {
      assert.equal(await readFile(join(root, target), 'utf8'), KIT_ONLY[seed], `${target} must be a verbatim copy of kit/${seed}`)
    }
  })
})

test('ADR 0009: a missing ledger seed is a broken kit, not a silent skip', async () => {
  await withInstance(async root => {
    await rm(join(root, 'kit/pm-decisions.template.md'))
    await assert.rejects(exec('bash', [SCRIPT, ...ROUTER_WORKER, root]), e => {
      assert.equal(e.code, 1); assert.match(e.stdout, /FAIL - seed: kit\/pm-decisions\.template\.md missing/); return true
    })
  })
})

test('ADR 0009: a single-root bootstrap seeds missing ledgers from their templates; absent seeds are skipped', async () => {
  await withTeam(withKit, async root => {
    await writeFile(join(root, 'agents/lifecycle.template.md'), '# Lifecycle seed {{ROLE_ID}}\n')
    await mkdir(join(root, 'memory'), { recursive: true })
    await writeFile(join(root, 'memory/pm.template.md'), '# PM Memory seed\n')
    await writeFile(join(root, 'pm-decisions.md'), 'EXISTING\n')
    await writeFile(join(root, 'pm-decisions.template.md'), '# seed\n')
    const out = await rerun(root, '--project-name', 'X')
    assert.equal(await readFile(join(root, 'agents/lifecycle.md'), 'utf8'), '# Lifecycle seed {{ROLE_ID}}\n')
    assert.equal(await readFile(join(root, 'memory/pm.md'), 'utf8'), '# PM Memory seed\n')
    assert.equal(await readFile(join(root, 'pm-decisions.md'), 'utf8'), 'EXISTING\n', 'an existing ledger is never overwritten')
    assert.ok(!(await exists(join(root, 'agents/lessons.md'))), 'no seed, no ledger, no failure')
    assert.ok(!(await exists(join(root, '.claude/workflows/run-n-rounds.js'))), 'the engine copy is two-root only')
    assert.match(out, /RESULT: INSTANTIATED-PENDING-INTERVIEW/)
  })
})

test('a root with no team gets a Router/Worker team, which a single-root layout cannot hold', async () => {
  await withInstance(async root => {
    assert.match(await rerun(root, '--project-name', 'X'), /RESULT: INSTANTIATED-PENDING-INTERVIEW .*no delivery role is hired/)
    assert.equal(await exists(join(root, 'agents/roster.md')), false, 'no roster is seeded')
  })
  await withKit(async root => {
    const before = await snapshot(root)
    for (const flags of [[], ROUTER_WORKER]) await assert.rejects(exec('bash', [SCRIPT, ...flags, root]), e => {
      assert.equal(e.code, 1); assert.match(e.stdout, /FAIL - (mode|args): .*needs a two-root instance/); assert.doesNotMatch(e.stdout, /specialist/); return true
    })
    assert.equal(await snapshot(root), before)
  })
})

for (const [flags, line] of [[['--mode', 'specialist'], /FAIL - args: --mode must be router-worker \(got 'specialist'\)/],
  [['--mode', 'specialist', '--allow-deprecated-specialist'], /FAIL - args: --mode must be router-worker/],
  [['--allow-deprecated-specialist'], /FAIL - args: unknown flag '--allow-deprecated-specialist'/],
  [['--roles', 'backend'], /FAIL - args: unknown flag '--roles'/]]) {
  test(`the removed ${flags.join(' ')} is refused with nothing written, with a team or without one`, async () => {
    for (const layout of [withInstance, withKit, fn => withTeam(withInstance, fn)]) await layout(async root => {
      const before = await snapshot(root)
      await assert.rejects(exec('bash', [SCRIPT, ...flags, root]), e => {
        assert.equal(e.code, 1); assert.match(e.stdout, line); assert.match(e.stdout, /RESULT: BOOTSTRAP-FAILED/); return true
      })
      assert.equal(await snapshot(root), before)
    })
  })
}
