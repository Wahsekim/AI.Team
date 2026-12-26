// ADR 0009: migrate a legacy single-root deployment into a two-root instance.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, readFile, readdir, readlink, symlink, appendFile, rm, access, cp, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { proposeSwitch, switchMode } from '../src/router-worker/switch.mjs'
import { fixture } from './fixtures/router-worker/standing-team.mjs'

const exec = promisify(execFile)
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const MIGRATE = join(ROOT, 'scripts/migrate-to-instance.sh')
// Maintenance after a commit runs detached and repacks a repository while the next line clones it.
const git = (dir, ...args) => exec('git', ['-C', dir, '-c', 'maintenance.auto=false', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args])
const exists = p => access(p).then(() => true, () => false)
const snapshot = async dir => (await exec('bash', ['-c', 'cd "$1" && find . -path ./.git -prune -o -type f -exec shasum -a 256 {} + | sort; git status --porcelain --ignored', 'sh', dir])).stdout

const KIT = {
  'charter.template.md': '# {{PROJECT_NAME}} charter\n',
  'profiles/project.template.md': 'name: fixed\n',
  'profiles/stack.template.md': '# Stack\n',
  'agents/_shared/verify-discipline.template.md': '# Verify\n',
  'CLAUDE.md': 'Kit primer. start {{PROJECT_NAME | localized at bootstrap}}\n',
  'CLAUDE.instance.template.md': 'Instance primer. start {{PROJECT_NAME | localized at bootstrap}}\n',
  '.claude/workflows/run-n-rounds.js': '// engine\n',
  'profiles/review.template.json': '{}\n',
  'agents/pm.local.template.md': '# PM rules of this team\n',
  'agents/lifecycle.template.md': '# Lifecycle\n', 'agents/lessons.template.md': '# Lessons\n',
  'memory/pm.template.md': '# PM Memory\n', 'pm-decisions.template.md': '# PM Decisions\n',
  // An older kit tracked its live ledgers; the legacy deployment edits them in place.
  'agents/lifecycle.md': '# Lifecycle\n', 'agents/lessons.md': '# Lessons\n', 'memory/pm.md': '# PM Memory\n', 'pm-decisions.md': '# PM Decisions\n',
  'agents/backend.md': '# Backend\n\n## Base Agent\n\nsynthetic\n', 'agents/qa.md': '# QA\n\n## Base Agent\n\nsynthetic\n',
  'agents/pm.md': '# PM\n', 'docs/process-index.md': '# Process index\n',
  'docs/étape*.md': '# Kit step\n', 'docs/étapes.md': '# Kit steps\n',
  '.gitignore': 'charter.md\nprofiles/project.md\nprofiles/stack.md\nagents/roster.md\nagents/_shared/verify-discipline.md\n.claude/agents/*.md\n.venv/\nmessages/*.md\n',
}

async function write(root, files) {
  for (const [rel, content] of Object.entries(files)) { await mkdir(dirname(join(root, rel)), { recursive: true }); await writeFile(join(root, rel), content) }
}

// old = a legacy deployment (kit clone bootstrapped and edited in place); next = empty instance root with kit/.
async function withLegacy(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ai-team-migrate-'))
  try {
    const upstream = join(dir, 'upstream'), old = join(dir, 'AI.Team'), next = join(dir, 'Product.team')
    await mkdir(upstream); await write(upstream, KIT)
    for (const script of ['bootstrap-team.sh', 'validate-team.sh', 'check-claude-compat.sh']) await cp(join(ROOT, 'scripts', script), join(upstream, 'scripts', script))
    await git(upstream, 'init', '-q'); await git(upstream, 'add', '-A'); await git(upstream, 'commit', '-q', '-m', 'kit')
    await exec('git', ['clone', '-q', upstream, old])
    await write(old, {
      'charter.md': '# Demo charter\n', 'profiles/project.md': 'name: Demo\n', 'profiles/stack.md': '# Flutter\n', 'agents/roster.md': '# Demo roster\n',
      'agents/_shared/verify-discipline.md': '# Demo verify\n', '.claude/agents/demo-backend.md': '---\nname: demo-backend\n---\n',
      'messages/2026-09-24.md': 'hello\n', '.venv/lib/big.py': 'junk\n', 'scripts/notify-owner.sh': '#!/bin/bash\n', 'reference.yaml': 'k: v\n',
      'agents/backend.md': '# Basile (Backend)\n\n## Base Agent\n\nsynthetic\n',
    })
    await appendFile(join(old, 'agents/lifecycle.md'), '\n## [001] project entry\n')
    await appendFile(join(old, 'CLAUDE.md'), '\nProject rule: never push ledgers.\n')
    await appendFile(join(old, 'docs/process-index.md'), '\n| product truth | ../product/CLAUDE.md |\n')
    await mkdir(next); await exec('git', ['clone', '-q', upstream, join(next, 'kit')])
    return await fn({ old, next })
  } finally { await rm(dir, { recursive: true, force: true }) }
}
const migrateWith = (script, ...args) => exec('bash', [script, ...args]).then(r => ({ code: 0, out: r.stdout }), e => ({ code: e.code, out: (e.stdout || '') + (e.stderr || '') }))
const migrate = (...args) => migrateWith(MIGRATE, ...args)

test('migration copies project state, leaves kit-file edits for manual porting, and never touches the old checkout or kit/', async () => {
  await withLegacy(async ({ old, next }) => {
    const before = await snapshot(old)
    const { code, out } = await migrate('--project-name', 'Demo', old, next)
    assert.equal(code, 0, out)
    assert.equal(await snapshot(old), before, 'the old checkout must be untouched')
    assert.equal((await git(join(next, 'kit'), 'status', '--porcelain')).stdout, '', 'kit/ must stay clean')
    for (const [path, content] of [['charter.md', '# Demo charter\n'], ['agents/roster.md', '# Demo roster\n'], ['.claude/agents/demo-backend.md', '---\nname: demo-backend\n---\n'],
      ['messages/2026-09-24.md', 'hello\n'], ['scripts/notify-owner.sh', '#!/bin/bash\n'], ['reference.yaml', 'k: v\n'],
      ['agents/backend.md', '# Basile (Backend)\n\n## Base Agent\n\nsynthetic\n'], ['agents/lifecycle.md', '# Lifecycle\n\n## [001] project entry\n']]) {
      assert.equal(await readFile(join(next, path), 'utf8'), content, path)
    }
    assert.equal(await readFile(join(next, 'agents/lessons.md'), 'utf8'), '# Lessons\n', 'an unmodified ledger is seeded fresh')
    assert.ok(!(await exists(join(next, '.venv'))), 'environment junk is not migrated')
    assert.ok(!(await exists(join(next, 'agents/qa.md'))), 'unmodified role files stay in the kit')
    assert.ok(!(await exists(join(next, 'docs/process-index.md'))), 'an edited kit file is not copied (it would shadow the kit)')
    assert.match(await readFile(join(next, 'CLAUDE.md'), 'utf8'), /^Instance primer\. start Demo/, 'CLAUDE.md comes from the instance seed')
    assert.match(await readFile(join(next, 'migration-review/CLAUDE.md.diff'), 'utf8'), /\+Project rule: never push ledgers\./)
    assert.match(await readFile(join(next, 'migration-review/docs/process-index.md.diff'), 'utf8'), /\+\| product truth/)
    const review = await readFile(join(next, 'kit-upgrade-review.md'), 'utf8')
    assert.match(review, /^- \[ \] CLAUDE\.md <- local edits to a kit file \(migration-review\/CLAUDE\.md\.diff\)$/m)
    assert.match(review, /^- \[ \] docs\/process-index\.md <- /m)
    assert.match(out, /PORT - CLAUDE\.md/); assert.match(out, /RESULT: MIGRATED/)
    assert.equal(await readFile(join(next, 'kit.lock'), 'utf8').then(t => t.split('\n')[0]), 'instance_schema=1')
    assert.match(await readFile(join(next, '.ignore'), 'utf8'), /^kit\/tests\/$/m, 'the migrated instance keeps kit tests out of its searches')
    assert.deepEqual(JSON.parse(await readFile(join(next, '.claude/settings.json'), 'utf8')).permissions.deny, ['Read(./kit/tests/**)'])
  })
})

test('--dry-run plans the migration and writes nothing', async () => {
  await withLegacy(async ({ old, next }) => {
    const files = async dir => (await exec('bash', ['-c', 'cd "$1" && find . -type f | sort', 'sh', dir])).stdout
    const before = await files(next)
    const { code, out } = await migrate('--dry-run', old, next)
    assert.equal(code, 0, out); assert.match(out, /PLAN - copy charter\.md/); assert.match(out, /PORT - CLAUDE\.md/); assert.match(out, /RESULT: DRY-RUN/)
    assert.equal(await files(next), before)
  })
})

test('migration refuses unsafe or wrong roots before writing', async () => {
  await withLegacy(async ({ old, next }) => {
    for (const args of [[old, old], [next, next], [join(next, 'kit'), next], [old, join(next, 'missing')], [old]]) {
      const { code, out } = await migrate(...args)
      assert.equal(code, 1, out); assert.match(out, /RESULT: MIGRATION-FAILED/, JSON.stringify(args))
    }
    await writeFile(join(next, 'charter.md'), '# already an instance\n')
    const { code, out } = await migrate(old, next)
    assert.equal(code, 1, out); assert.match(out, /already holds an instance/)
    assert.equal(await readFile(join(next, 'charter.md'), 'utf8'), '# already an instance\n')
  })
})

// The documented sequence commits the deployment as a local snapshot before migrating.
async function commitDeployment(old) {
  const baseline = (await git(old, 'rev-parse', 'HEAD')).stdout.trim()
  await write(old, { 'docs/project-owned.md': '# Project document\n' })
  await git(old, 'add', '-f', 'agents/lifecycle.md', 'agents/backend.md', 'CLAUDE.md', 'docs/process-index.md', 'docs/project-owned.md')
  await git(old, 'commit', '-q', '-m', 'local deployment snapshot')
  return baseline
}

test('committed project state needs an explicit kit baseline and is then migrated in full', async () => {
  await withLegacy(async ({ old, next }) => {
    const baseline = await commitDeployment(old), before = await snapshot(old)
    const refused = await migrate('--project-name', 'Demo', old, next)
    assert.equal(refused.code, 1, refused.out)
    assert.match(refused.out, /1 local commit\(s\)/); assert.match(refused.out, /--baseline/)
    assert.match(refused.out, new RegExp(`candidate: ${baseline}`), 'the parent of the oldest local commit is offered for review')
    assert.ok(!(await exists(join(next, 'charter.md'))) && !(await exists(join(next, 'kit.lock'))), 'a refused migration writes nothing')

    const { code, out } = await migrate('--project-name', 'Demo', '--baseline', baseline, old, next)
    assert.equal(code, 0, out); assert.match(out, /RESULT: MIGRATED/)
    assert.equal(await snapshot(old), before, 'the old checkout must be untouched')
    assert.equal(await readFile(join(next, 'agents/lifecycle.md'), 'utf8'), '# Lifecycle\n\n## [001] project entry\n')
    assert.equal(await readFile(join(next, 'agents/backend.md'), 'utf8'), '# Basile (Backend)\n\n## Base Agent\n\nsynthetic\n')
    assert.equal(await readFile(join(next, 'docs/project-owned.md'), 'utf8'), '# Project document\n', 'a tracked project addition is copied')
    assert.equal(await readFile(join(next, 'agents/lessons.md'), 'utf8'), '# Lessons\n', 'a ledger equal to the baseline holds no project history and is seeded fresh')
    assert.match(await readFile(join(next, 'migration-review/CLAUDE.md.diff'), 'utf8'), /\+Project rule: never push ledgers\./)
    assert.match(await readFile(join(next, 'kit-upgrade-review.md'), 'utf8'), /^- \[ \] docs\/process-index\.md <- /m)
  })
})

test('committed, staged and unstaged project changes are all retained against the baseline', async () => {
  await withLegacy(async ({ old, next }) => {
    const baseline = await commitDeployment(old)
    await appendFile(join(old, 'agents/lifecycle.md'), '\n## [002] unstaged entry\n')
    await appendFile(join(old, 'pm-decisions.md'), 'staged decision\n'); await git(old, 'add', 'pm-decisions.md')
    await write(old, { 'docs/staged-project.md': '# Staged\n' }); await git(old, 'add', 'docs/staged-project.md')
    await appendFile(join(old, 'agents/pm.md'), '\nUnstaged PM edit.\n')
    const { code, out } = await migrate('--baseline', baseline, old, next)
    assert.equal(code, 0, out)
    assert.equal(await readFile(join(next, 'agents/lifecycle.md'), 'utf8'), '# Lifecycle\n\n## [001] project entry\n\n## [002] unstaged entry\n')
    assert.equal(await readFile(join(next, 'pm-decisions.md'), 'utf8'), '# PM Decisions\nstaged decision\n')
    assert.equal(await readFile(join(next, 'docs/staged-project.md'), 'utf8'), '# Staged\n')
    assert.match(await readFile(join(next, 'migration-review/agents/pm.md.diff'), 'utf8'), /\+Unstaged PM edit\./)
  })
})

// Git quotes these names by default (core.quotePath); the migration must use the literal path.
const ODD_NAMES = ['étude.md', '项目说明.md', 'with space.md', 'tab\there.md', 'say "hi".md', 'back\\slash.md', 'glob*.md']

test('project files with non-ASCII or special characters are migrated byte for byte, committed, staged or untracked', async () => {
  await withLegacy(async ({ old, next }) => {
    const baseline = (await git(old, 'rev-parse', 'HEAD')).stdout.trim()
    const files = state => Object.fromEntries(ODD_NAMES.map(name => [`docs/${state}/${name}`, `# ${state} ${name}\n`]))
    await write(old, files('committed')); await git(old, 'add', 'docs/committed'); await git(old, 'commit', '-q', '-m', 'local docs')
    await write(old, files('staged')); await git(old, 'add', 'docs/staged')
    await write(old, files('untracked'))
    const { code, out } = await migrate('--baseline', baseline, old, next)
    assert.equal(code, 0, out); assert.match(out, /RESULT: MIGRATED/); assert.doesNotMatch(out, /WARN - .*deleted in OLD/)
    for (const state of ['committed', 'staged', 'untracked']) {
      for (const rel of Object.keys(files(state))) assert.deepEqual(await readFile(join(next, rel)), await readFile(join(old, rel)), rel)
    }
  })
})

test('an edited kit file with a non-ASCII or glob name is routed to review with its own diff only', async () => {
  await withLegacy(async ({ old, next }) => {
    await appendFile(join(old, 'docs/étape*.md'), 'Project step.\n')
    await appendFile(join(old, 'docs/étapes.md'), 'Project steps.\n')
    const { code, out } = await migrate(old, next)
    assert.equal(code, 0, out); assert.match(out, /PORT - docs\/étape\*\.md: local edits/); assert.match(out, /RESULT: MIGRATED/)
    const diff = await readFile(join(next, 'migration-review/docs/étape*.md.diff'), 'utf8')
    assert.match(diff, /\+Project step\./); assert.doesNotMatch(diff, /Project steps/)
    assert.match(await readFile(join(next, 'kit-upgrade-review.md'), 'utf8'), /^- \[ \] docs\/étape\*\.md <- local edits to a kit file/m)
  })
})

test('a project path that contains a newline fails the migration', async () => {
  for (const stage of [false, true]) {
    await withLegacy(async ({ old, next }) => {
      await write(old, { 'docs/line\nbreak.md': '# Newline\n' })
      if (stage) await git(old, 'add', 'docs')
      const { code, out } = await migrate(old, next)
      assert.notEqual(code, 0, out); assert.doesNotMatch(out, /RESULT: MIGRATED/); assert.match(out, /RESULT: MIGRATION-FAILED/)
      assert.match(out, /newline/)
    })
  }
})

test('an old checkout whose files Git cannot list fails the migration instead of migrating nothing', async () => {
  await withLegacy(async ({ old, next }) => {
    await write(old, { 'docs/notes.md': '# Notes\n', '.git/index': 'not an index\n' })
    const { code, out } = await migrate(old, next)
    assert.notEqual(code, 0, out); assert.doesNotMatch(out, /RESULT: MIGRATED/); assert.match(out, /FAIL - list:/)
  })
})

test('a baseline must be a kit commit that the old checkout descends from', async () => {
  await withLegacy(async ({ old, next }) => {
    await commitDeployment(old)
    const head = (await git(old, 'rev-parse', 'HEAD')).stdout.trim()
    await git(old, 'checkout', '-q', '--orphan', 'unrelated'); await git(old, 'commit', '-q', '--allow-empty', '-m', 'unrelated')
    const unrelated = (await git(old, 'rev-parse', 'HEAD')).stdout.trim()
    await git(old, 'checkout', '-q', '-f', head)
    for (const baseline of ['not-a-commit', unrelated]) {
      const { code, out } = await migrate('--baseline', baseline, old, next)
      assert.equal(code, 1, out); assert.match(out, /baseline/)
    }
    assert.ok(!(await exists(join(next, 'kit.lock'))))
  })
})

test('a project file whose path the new kit also ships is routed to review, not copied over the kit path', async () => {
  await withLegacy(async ({ old, next }) => {
    await write(join(next, 'kit'), { 'docs/shared-name.md': '# Kit version\n' })
    await git(join(next, 'kit'), 'add', '-A'); await git(join(next, 'kit'), 'commit', '-q', '-m', 'kit adds a doc')
    await write(old, { 'docs/shared-name.md': '# Project version\n' })
    const { code, out } = await migrate(old, next)
    assert.equal(code, 0, out); assert.match(out, /PORT - docs\/shared-name\.md/)
    assert.ok(!(await exists(join(next, 'docs/shared-name.md'))), 'it would shadow the kit file')
    assert.equal(await readFile(join(next, 'migration-review/docs/shared-name.md'), 'utf8'), '# Project version\n')
    assert.match(await readFile(join(next, 'kit-upgrade-review.md'), 'utf8'), /^- \[ \] docs\/shared-name\.md <- project file at a path the kit also ships \(migration-review\/docs\/shared-name\.md\)$/m)
  })
})

test('a deployment snapshot pushed to another remote is still not a kit baseline', async () => {
  await withLegacy(async ({ old, next }) => {
    const baseline = await commitDeployment(old), snapshotCommit = (await git(old, 'rev-parse', 'HEAD')).stdout.trim()
    const backup = join(dirname(old), 'backup.git')
    await exec('git', ['init', '-q', '--bare', backup]); await git(old, 'remote', 'add', 'backup', backup)
    await git(old, 'push', '-q', 'backup', 'HEAD:refs/heads/snapshot'); await git(old, 'fetch', '-q', 'backup')
    assert.equal((await git(old, 'rev-list', 'HEAD', '--not', '--remotes')).stdout, '', 'every commit of the old checkout is on a remote')
    const refused = await migrate(old, next)
    assert.equal(refused.code, 1, refused.out); assert.match(refused.out, new RegExp(`candidate: ${baseline}`))
    const own = await migrate('--baseline', snapshotCommit, old, next)
    assert.equal(own.code, 1, own.out); assert.match(own.out, /not in the history of NEW\/kit/)
    assert.ok(!(await exists(join(next, 'kit.lock'))))
    const { code, out } = await migrate('--baseline', baseline, old, next)
    assert.equal(code, 0, out)
    assert.equal(await readFile(join(next, 'docs/project-owned.md'), 'utf8'), '# Project document\n')
  })
})

const listing = async dir => (await exec('bash', ['-c', 'cd "$1" && find . -path ./kit -prune -o -type f -print', 'sh', dir])).stdout.trim().split('\n').map(path => path.slice(2))
const MIGRATED = ['.claude/agents/demo-backend.md', '.claude/settings.json', '.claude/workflows/run-n-rounds.js', '.ignore', 'CLAUDE.md', 'agents/_shared/verify-discipline.md',
  'agents/backend.md', 'agents/lessons.md', 'agents/lifecycle.md', 'agents/pm.local.md', 'agents/roster.md', 'charter.md', 'kit-upgrade-review.md', 'kit.lock', 'memory/pm.md',
  'messages/2026-09-24.md', 'migration-review/CLAUDE.md.diff', 'migration-review/docs/process-index.md.diff', 'pm-decisions.md', 'profiles/project.md', 'profiles/review.json',
  'profiles/stack.md', 'reference.yaml', 'scripts/notify-owner.sh']

test('the team is moved as it is, with a roster or without one, by a kit whose bootstrap refuses to staff a specialist team', async () => {
  for (const roster of [true, false]) {
    await withLegacy(async ({ old, next }) => {
      if (!roster) await rm(join(old, 'agents/roster.md'))
      const tools = join(dirname(old), 'tools'), bootstrap = join(tools, 'scripts/bootstrap-team.sh')
      for (const path of ['scripts', 'src']) await cp(join(ROOT, path), join(tools, path), { recursive: true })
      await writeFile(bootstrap, (await readFile(bootstrap, 'utf8')).replace('\n', '\ncase "$*" in *specialist*) echo "FAIL - args"; exit 1 ;; esac\n'))
      const { code, out } = await migrateWith(join(tools, 'scripts/migrate-to-instance.sh'), '--project-name', 'Demo', old, next)
      assert.equal(code, 0, out)
      assert.deepEqual((await listing(next)).sort(), [...MIGRATED].sort())
      const text = await readFile(join(next, 'agents/roster.md'), 'utf8')
      if (roster) assert.equal(text, '# Demo roster\n')
      else assert.match(text, /^\| backend \| agents\/backend\.md \|.*ask:first_start/m, 'each role file that moved is a row, and its status is a question for the owner')
    })
  }
})

const rosterFiles = async next => (await readdir(join(next, 'agents'))).filter(name => name.startsWith('roster'))

// `script` runs in front of a call of one of the tools whose last two arguments, $from and $to, match.
// By default that is the call with which the migration puts its own temporary file into place.
async function withRosterMove(old, script, { tools = ['mv', 'link', 'node'], calls = '*" "*/agents/roster.md' } = {}) {
  const bin = join(dirname(old), 'bin')
  for (const tool of tools) {
    const real = tool === 'node' ? `"${process.execPath}"` : `$(PATH=/usr/bin:/bin command -v ${tool})`
    await write(bin, { [tool]: `#!/bin/bash\nreal=${real}\n[ $# -ge 2 ] || exec "$real" "$@"\nfrom="\${@: -2:1}"; to="\${!#}"\ncase "$from $to" in ${calls}) ${script} ;; esac\nexec "$real" "$@"\n` })
    await exec('chmod', ['+x', join(bin, tool)])
  }
  return { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }
}

test('a roster the migration cannot finish, or is interrupted at, is not left behind', async () => {
  for (const [how, end] of [['fails', 'exit 1'], ['is interrupted', 'kill -TERM $PPID; exit 0']]) {
    await withLegacy(async ({ old, next }) => {
      await rm(join(old, 'agents/roster.md'))
      const run = await exec('bash', [MIGRATE, old, next], await withRosterMove(old, end)).then(() => 'migrated', () => 'failed')
      assert.equal(run, 'failed', how)
      assert.deepEqual(await rosterFiles(next), [], how)
    })
  }
})

test('a roster someone else creates just before the migration publishes its own is kept as it is', async () => {
  await withLegacy(async ({ old, next }) => {
    await rm(join(old, 'agents/roster.md'))
    const { code, out } = await exec('bash', [MIGRATE, old, next], await withRosterMove(old, 'printf "# Mine\\n" > "$to"'))
      .then(r => ({ code: 0, out: r.stdout }), e => ({ code: e.code, out: e.stdout }))
    assert.equal(await readFile(join(next, 'agents/roster.md'), 'utf8'), '# Mine\n')
    assert.deepEqual(await rosterFiles(next), ['roster.md'])
    assert.equal(code, 1, out); assert.match(out, /^FAIL - seed: .*agents\/roster\.md/m)
  })
})

test('a roster someone else puts in place of the published one survives a bootstrap that fails', async () => {
  for (const [how, change] of [['replaced', 'printf "# Mine\\n" > "$to.new"; /bin/mv "$to.new" "$to"'], ['edited in place', 'printf "# Mine\\n" > "$to"']]) {
    await withLegacy(async ({ old, next }) => {
      await rm(join(old, 'agents/roster.md')); await rm(join(next, 'kit/CLAUDE.instance.template.md'))
      const { code, out } = await exec('bash', [MIGRATE, old, next], await withRosterMove(old, `"$real" "$@" || exit 1; ${change}; exit 0`))
        .then(r => ({ code: 0, out: r.stdout }), e => ({ code: e.code, out: e.stdout }))
      assert.equal(code, 1, out); assert.match(out, /^FAIL - bootstrap: /m, how)
      assert.deepEqual(await rosterFiles(next), ['roster.md'], how)
      assert.equal(await readFile(join(next, 'agents/roster.md'), 'utf8'), '# Mine\n', how)
    })
  }
})

test('a roster someone else writes while a failed migration takes back its own survives', async () => {
  const replace = text => `printf "# ${text}\\n" > "$roster.new"; /bin/mv "$roster.new" "$roster"`
  const compared = change => [`roster="\${to%/agents/*}/agents/roster.md"; "$real" "$@"; code=$?; ${change}; exit $code`, { tools: ['cmp'], calls: '*/agents/roster.md*' }]
  const setAside = (before, after) => [`roster="$from"; ${before}; "$real" "$@" || exit 1; ${after}; exit 0`, { tools: ['mv'], calls: '*/agents/roster.md" "*' }]
  for (const [how, [script, seam], left] of [
    ['replaced right after it compared equal', compared(replace('Mine'))],
    ['edited in place during the comparison', compared('printf "# Mine\\n" > "$roster"')],
    ['replaced right before it is set aside', setAside(replace('Mine'), ':')],
    ['replaced again after that', setAside(replace('Theirs'), replace('Mine')), '# Theirs\n'],
  ]) {
    await withLegacy(async ({ old, next }) => {
      await rm(join(old, 'agents/roster.md')); await rm(join(next, 'kit/CLAUDE.instance.template.md'))
      const { code, out } = await exec('bash', [MIGRATE, old, next], await withRosterMove(old, script, seam))
        .then(r => ({ code: 0, out: r.stdout }), e => ({ code: e.code, out: e.stdout }))
      assert.equal(code, 1, out); assert.match(out, /^FAIL - bootstrap: /m, how); assert.match(out, /RESULT: MIGRATION-FAILED\n$/, how)
      assert.equal(await readFile(join(next, 'agents/roster.md'), 'utf8').catch(() => 'gone'), '# Mine\n', how)
      const others = (await rosterFiles(next)).filter(name => name !== 'roster.md')
      assert.equal(others.length, left ? 1 : 0, `${how}: ${others}`)
      if (!left) return
      assert.equal(await readFile(join(next, 'agents', others[0]), 'utf8'), left, how)
      assert.ok(out.split('\n').some(line => line.startsWith('FAIL - ') && line.includes(`agents/${others[0]}`)), out)
    })
  }
})

test('the roster is written to a file the migration created itself, never over one already there, and has the mode of a checked-out file', async () => {
  await withLegacy(async ({ old, next }) => {
    await rm(join(old, 'agents/roster.md'))
    const seen = join(dirname(old), 'seen')
    await exec('bash', [MIGRATE, old, next], await withRosterMove(old, `[ -s "$from" ] && [ ! -e "$to" ] && echo own > "${seen}"`))
    assert.equal(await readFile(seen, 'utf8'), 'own\n')
    assert.deepEqual(await rosterFiles(next), ['roster.md'])
    const mode = async path => (await stat(join(next, path))).mode & 0o777
    assert.equal(await mode('agents/roster.md'), await mode('kit/charter.template.md'))
  })
})

test('a role file the team uses and the new kit no longer ships comes along, edited or not', async () => {
  for (const named of ['agents/roster.md', '.claude/agents/demo-qa.md', null]) {
    await withLegacy(async ({ old, next }) => {
      if (named) await write(old, { [named]: 'Read agents/qa.md.\n' })
      await git(join(next, 'kit'), 'rm', '-q', 'agents/backend.md', 'agents/qa.md'); await git(join(next, 'kit'), 'commit', '-q', '-m', 'roles removed')
      const { code, out } = await migrate(old, next)
      assert.equal(code, 0, out)
      assert.match(await readFile(join(next, 'agents/backend.md'), 'utf8'), /Basile/, 'the edited one')
      assert.equal(await exists(join(next, 'agents/qa.md')), Boolean(named), `named by ${named}`)
      if (named) assert.equal(await readFile(join(next, 'agents/qa.md'), 'utf8'), KIT['agents/qa.md'])
      assert.doesNotMatch(out, /SKIP - agents\//)
    })
  }
})

test('a roster path that is no regular file is refused before anything is written, and left as it is', async () => {
  for (const [side, kind] of [['next', 'directory'], ['next', 'dangling link'], ['old', 'directory'], ['old', 'dangling link']]) {
    await withLegacy(async roots => {
      const { old, next } = roots, roster = join(roots[side], 'agents/roster.md'), what = `${kind} in ${side}`
      await rm(join(old, 'agents/roster.md')); await mkdir(dirname(roster), { recursive: true })
      if (kind === 'directory') await write(roster, { 'notes.md': 'mine\n' })
      else await symlink('nowhere.md', roster)
      const { code, out } = await migrate('--project-name', 'Demo', old, next)
      assert.equal(code, 1, `${what}: ${out}`); assert.match(out, /^FAIL - roster: .*agents\/roster\.md is not a regular file/m, what)
      if (kind === 'directory') {
        assert.deepEqual(await readdir(roster), ['notes.md'], what)
        assert.equal(await readFile(join(roster, 'notes.md'), 'utf8'), 'mine\n', what)
      } else assert.equal(await readlink(roster), 'nowhere.md', what)
      assert.ok(!(await exists(join(next, 'charter.md'))), what)

      await rm(roster, { recursive: true })
      const rerun = await migrate('--project-name', 'Demo', old, next)
      assert.equal(rerun.code, 0, `${what}, once it is out of the way: ${rerun.out}`)
    })
  }
})

test('a failed bootstrap leaves no seeded roster, and keeps a roster the team had', async () => {
  for (const had of ['none', 'old', 'next']) {
    await withLegacy(async ({ old, next }) => {
      if (had !== 'old') await rm(join(old, 'agents/roster.md'))
      if (had === 'next') await write(next, { 'agents/roster.md': '# Demo roster\n' })
      await rm(join(next, 'kit/CLAUDE.instance.template.md'))
      const { code, out } = await migrate(old, next)
      assert.equal(code, 1, out); assert.match(out, /mandatory seed kit\/CLAUDE\.instance\.template\.md missing/)
      assert.match(out, /^FAIL - bootstrap: .*start again in a fresh instance root/m)
      assert.deepEqual(await rosterFiles(next), had === 'none' ? [] : ['roster.md'], had)
      if (had !== 'none') assert.equal(await readFile(join(next, 'agents/roster.md'), 'utf8'), '# Demo roster\n', had)
    })
  }
})

test('the owner of a migrated single-root team can switch it to Router/Worker', async t => {
  const team = fixture(t, { specialist: true }), dir = await mkdtemp(join(await realpath(tmpdir()), 'ai-team-migrate-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const old = join(dir, 'AI.Team'), next = join(dir, 'Product.team')
  await cp(team.kit, old, { recursive: true })
  // The kit the old deployment was made from still shipped this role file; the new one does not.
  await cp(join(team.root, 'agents/backend.md'), join(old, 'agents/backend.md'))
  await git(old, 'init', '-q'); await git(old, 'add', '-A'); await git(old, 'commit', '-q', '-m', 'kit')
  await mkdir(next); await exec('git', ['clone', '-q', old, join(next, 'kit')])
  await git(join(next, 'kit'), 'rm', '-q', 'agents/backend.md'); await git(join(next, 'kit'), 'commit', '-q', '-m', 'role removed')
  for (const path of ['charter.md', 'profiles/project.md', 'profiles/stack.md', 'agents/roster.md', 'agents/_shared/verify-discipline.md', '.claude/agents/tag-list-fixture-backend.md'])
    await cp(join(team.root, path), join(old, path))
  const { code, out } = await migrate('--project-name', 'Tag List Fixture', old, next)
  assert.equal(code, 0, out)

  const change = { to: 'router-worker', request: { spec: team.spec }, teamRoot: join(next, 'kit'), instanceRoot: next, productRoot: team.product }
  const proposal = proposeSwitch(change)
  assert.equal(proposal.errors, undefined, JSON.stringify(proposal.errors))
  assert.equal(switchMode({ ...change, atTerminal: true, confirm: proposal.digest }).errors, undefined)
  const mode = JSON.parse(await readFile(join(next, 'profiles/team-mode.json'), 'utf8'))
  assert.deepEqual([mode.mode, mode.status], ['router-worker', 'live'])
  for (const path of ['agents/roster.md', 'agents/backend.md', '.claude/agents/tag-list-fixture-backend.md'])
    assert.deepEqual(await readFile(join(next, 'holiday/specialist', path)), await readFile(join(old, path)), path)
})
