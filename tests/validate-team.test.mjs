// Deployment-integrity tests for scripts/validate-team.sh (remediation plan P0-08).
// Builds throwaway fixture trees and asserts the validator's exit code + verdict:
// a deployment missing ANY bootstrap-mandatory artifact must FAIL, never pass green.
// Run: node --test tests/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { readFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)
const VALIDATOR = fileURLToPath(new URL('../scripts/validate-team.sh', import.meta.url))

async function runValidator(root, ...modeArgs) {
  try {
    const { stdout } = await exec('bash', [VALIDATOR, ...modeArgs, root])
    return { code: 0, out: stdout }
  } catch (e) {
    return { code: e.code, out: (e.stdout || '') + (e.stderr || '') }
  }
}

async function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel)
    await mkdir(dirname(abs), { recursive: true })
    await writeFile(abs, content)
  }
}

const COMPLETE_DEPLOYMENT = {
  'charter.md': '# Charter\n\nLoop modes and budget table live here.\n',
  'CLAUDE.md': '# Team index\n',
  'profiles/project.md': '# Project profile\n',
  'profiles/stack.md': '# Stack profile\n',
  // Status is the LAST column (matches an earlier team's Recommended Roster
  // shape — the R5-05 contract reads role_id from the first cell, status from
  // the last). Every active row needs agents/<role_id>.md + a dispatch path.
  'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| builder | .claude/agents/proj-builder.md | active |\n',
  // Role files must carry the seed sections (R6-07c): Base Agent + overlay/
  // dispatch guidance — a bare title stub is hollow staffing.
  'agents/builder.md': '# Builder role\n\n## Base Agent\n\nsynthetic\n\n## Project Overlay\n\nScope, verify gates, and handoff format for the builder role.\n\n## Dispatch Assembly\n\nBrief = base agent + overlay + templates.md section.\n',
  'agents/_shared/verify-discipline.md': '# Verify discipline\n',
  'agents/lifecycle.md': '# Lifecycle\n\n## [001] bootstrap — deployed\n\nNext NNN to assign: 002\n',
  'agents/lessons.md': '# Lessons index\n',
  'memory/pm.md': '# PM memory\n',
  'pm-decisions.md': '# PM decisions\n',
  // A wrapper body routes the
  // runtime at the role file + profiles (R7-04a — an empty or role-file-less
  // body is a shell, not an instantiation).
  '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: builder for tests\nmodel: sonnet\neffort: "high"\nmaxTurns: 40\ntools: Read, Grep, Bash, Write, Edit\npermissionMode: default\n---\n\nRead before work: agents/builder.md, profiles/project.md, profiles/stack.md.\n',
}

const FRESH_KIT = {
  'charter.template.md': '# Charter template {{PROJECT_NAME}}\n',
  'profiles/project.template.md': '# {{PROJECT_NAME}}\n',
}

const MANDATORY = [
  'CLAUDE.md',
  'charter.md',
  'profiles/project.md',
  'profiles/stack.md',
  'agents/roster.md',
  'agents/_shared/verify-discipline.md',
  'agents/lifecycle.md',
  'agents/lessons.md',
  'memory/pm.md',
  'pm-decisions.md',
]

async function withFixture(files, fn) {
  const root = await mkdtemp(join(tmpdir(), 'ai-team-validator-'))
  try {
    await writeTree(root, files)
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('fresh kit passes in kit/auto mode with KIT-VALID verdict', async () => {
  await withFixture(FRESH_KIT, async root => {
    const { code, out } = await runValidator(root)
    assert.equal(code, 0, out)
    assert.match(out, /KIT-VALID/)
  })
})

test('fresh kit FAILS under --mode deployment (incomplete deployment must not validate)', async () => {
  await withFixture(FRESH_KIT, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /DEPLOYMENT-INCOMPLETE/)
    assert.match(out, /mandatory-artifacts/)
  })
})

test('complete deployment passes --mode deployment with DEPLOYMENT-STRUCTURALLY-COMPLETE verdict', async () => {
  await withFixture(COMPLETE_DEPLOYMENT, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /DEPLOYMENT-STRUCTURALLY-COMPLETE/)
    assert.match(out, /WARN - team-mode: this is an earlier team, not a Router\/Worker one; its mode was removed .*migrate-to-instance\.sh first .*team-mode\.mjs switch rw REQUEST\.json, or switch rw alone when holiday\/router-worker holds a packed team/, 'an earlier team is warned, never failed; a single-root one is sent to the migration first')
    await mkdir(join(root, 'holiday'), { recursive: true }); await writeFile(join(root, 'holiday/.switch-in-progress.json'), '{}')
    assert.doesNotMatch((await runValidator(root, '--mode', 'deployment')).out, /WARN - team-mode/, 'a team in the middle of a switch is not told to switch')
  })
})

test('complete deployment auto-detects as deployment', async () => {
  await withFixture(COMPLETE_DEPLOYMENT, async root => {
    const { code, out } = await runValidator(root)
    assert.equal(code, 0, out)
    assert.match(out, /validating as deployment/)
    assert.match(out, /DEPLOYMENT-STRUCTURALLY-COMPLETE/)
  })
})

for (const artifact of MANDATORY) {
  test(`deployment missing ${artifact} -> exit 1, DEPLOYMENT-INCOMPLETE`, async () => {
    const files = { ...COMPLETE_DEPLOYMENT }
    delete files[artifact]
    await withFixture(files, async root => {
      const { code, out } = await runValidator(root, '--mode', 'deployment')
      assert.equal(code, 1, `expected FAIL when ${artifact} is missing:\n${out}`)
      assert.match(out, /DEPLOYMENT-INCOMPLETE/)
    })
  })
}

test('staleness check never claims a missing state file is fresh', async () => {
  const files = { ...COMPLETE_DEPLOYMENT }
  delete files['memory/pm.md']
  await withFixture(files, async root => {
    const { out } = await runValidator(root, '--mode', 'deployment')
    assert.ok(!/PASS - staleness:.*memory\/pm\.md/.test(out), `misleading staleness PASS:\n${out}`)
  })
})

test('roster pointing at a nonexistent wrapper FAILS', async () => {
  const files = { ...COMPLETE_DEPLOYMENT }
  delete files['.claude/agents/proj-builder.md']
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-wrappers/)
  })
})

test('roster ROW referencing missing browser-access.md FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': COMPLETE_DEPLOYMENT['agents/roster.md'] + '| ux | needs agents/_shared/browser-access.md | dormant |\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /browser-access-ref/)
  })
})

test('N-06 false-red: PROSE mention of browser-access.md (kit docs style) does NOT fail a non-UI deployment', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/pm.md': 'For UI projects, ensure agents/_shared/browser-access.md exists, instantiated from the seed.\n',
    'agents/roster.md': COMPLETE_DEPLOYMENT['agents/roster.md'] + '\nUI verifies would follow agents/_shared/browser-access.md (only if UI roles are hired).\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, `conditional prose must not be read as config:\n${out}`)
  })
})

test('profiles reference to missing browser-access.md FAILS (operative config)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'profiles/project.md': '# Project\nui_verify_discipline: agents/_shared/browser-access.md\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /browser-access-ref/)
  })
})

test('N-06 false-green: EMPTY mandatory artifact fails (hollow deployment)', async () => {
  const files = { ...COMPLETE_DEPLOYMENT, 'profiles/stack.md': '' }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /mandatory-artifacts.*empty/)
  })
})

test('N-06 false-green: no wrapper rows AND no inline instantiation fails (no dispatch path)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\nNo wrappers configured yet.\n',
  }
  delete files['.claude/agents/proj-builder.md']
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /no sanctioned dispatch path/)
  })
})

test('N-06 false-red: roster PROSE mentioning INLINE_BASE_AGENT_MODE.md does not demand the file', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': COMPLETE_DEPLOYMENT['agents/roster.md']
      + '\nAll-purpose dispatch is a fallback only (inline mode — .claude/agents/INLINE_BASE_AGENT_MODE.md on every row).\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, `prose must not be read as inline-mode declaration:\n${out}`)
  })
})

test('roster ROW declaring inline mode without the file FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| builder | .claude/agents/INLINE_BASE_AGENT_MODE.md | active |\n',
  }
  delete files['.claude/agents/proj-builder.md']
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-wrappers/)
  })
})

test('R-05: shell wrapper with only a name fails the frontmatter schema', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\n---\n\nShell wrapper.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /wrapper-frontmatter/)
    assert.match(out, /missing:.*description/)
  })
})

test('R-05: wrapper without tools/permissionMode passes with a least-privilege WARN', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: b\nmodel: sonnet\neffort: "high"\nmaxTurns: 40\n---\nRead agents/builder.md before work.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - wrapper-frontmatter.*inherits ALL tools/)
  })
})

test('F-05: empty frontmatter VALUES fail (key alone is a shell, not config)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription:\nmodel:\neffort:\nmaxTurns: 40\n---\nBody.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /wrapper-frontmatter/)
    assert.match(out, /description/)
  })
})

test('F-05: wrapper without a positive-integer maxTurns fails (template contract)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: b\nmodel: sonnet\neffort: "high"\nmaxTurns: 0\n---\nBody.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /maxTurns/)
  })
})

test('F-05/R5-06: one-byte INLINE_BASE_AGENT_MODE.md is not a dispatch configuration', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| builder | .claude/agents/INLINE_BASE_AGENT_MODE.md | active |\n',
    '.claude/agents/INLINE_BASE_AGENT_MODE.md': 'x',
  }
  delete files['.claude/agents/proj-builder.md']
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /missing-or-hollow/)
    assert.match(out, /roster-wrappers/)
  })
})

test('R5-05: active roster row with no wrapper path, main session, or inline mode FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': COMPLETE_DEPLOYMENT['agents/roster.md'] + '| qa | — | active |\n',
    'agents/qa.md': '# QA role\n\n## Base Agent\n\nsynthetic\n\n## Project Overlay\n\nQA scope.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-contract/)
    assert.match(out, /qa\(no-dispatch-path/)
  })
})

test('R5-05: active roster row whose agents/<role_id>.md is missing FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': COMPLETE_DEPLOYMENT['agents/roster.md'] + '| qa | .claude/agents/proj-qa.md | active |\n',
    '.claude/agents/proj-qa.md': '---\nname: proj-qa\ndescription: qa for tests\nmodel: sonnet\neffort: medium\nmaxTurns: 40\ntools: Read, Grep, Bash\npermissionMode: default\n---\n\nRead agents/qa.md before work.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-contract/)
    assert.match(out, /agents\/qa\.md missing-or-empty/)
  })
})

test('R5-05: dormant (active if UI) row does NOT trigger the active-row checks', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': COMPLETE_DEPLOYMENT['agents/roster.md'] + '| ux | (not yet) | dormant (active if UI) |\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, `status keyword is the FIRST word of the cell — parenthetical 'active' must not count:\n${out}`)
  })
})

test('R5-06: wrapper with name: "" (YAML-empty value) FAILS the frontmatter schema', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: ""\ndescription: b\nmodel: sonnet\neffort: high\nmaxTurns: 40\ntools: Read\npermissionMode: default\n---\nBody.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /wrapper-frontmatter/)
    assert.match(out, /missing:.*name/)
  })
})

test('R5-06: wrapper with unterminated frontmatter (no closing ---) FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: b\nmodel: sonnet\neffort: high\nmaxTurns: 40\n\nBody without a closing fence.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /unterminated-frontmatter/)
  })
})

test('R5-06: wrapper with effort: low-medium FAILS (not a runtime effort value)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: b\nmodel: sonnet\neffort: low-medium\nmaxTurns: 40\ntools: Read\npermissionMode: default\n---\nBody.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /invalid-effort:low-medium/)
  })
})

test('R6-06a: prose before the frontmatter block FAILS (strict flat subset: line 1 is ---)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': 'Intro prose the runtime would treat as body.\n---\nname: proj-builder\ndescription: b\nmodel: sonnet\neffort: high\nmaxTurns: 40\ntools: Read\npermissionMode: default\n---\nBody.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /no-frontmatter-at-line-1/)
    assert.match(out, /strict flat frontmatter subset/)
  })
})

test('R6-06c: unquoted trailing comments on values PASS (effort: high # note, maxTurns: 40 # cap)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: builder for tests\nmodel: sonnet\neffort: high # supported enum\nmaxTurns: 40 # turn cap\ntools: Read, Grep, Bash\npermissionMode: default\n---\nRead agents/builder.md before work.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, `comments must be stripped before validation, not read as values:\n${out}`)
    assert.match(out, /PASS - wrapper-frontmatter/)
  })
})

test('R6-06c: comment-only value is empty — description: # no value FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: # no value\nmodel: sonnet\neffort: high\nmaxTurns: 40\ntools: Read\npermissionMode: default\n---\nBody.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /missing:.*description/)
  })
})

test('R6-06d: duplicate key FAILS (model: sonnet + model: "" must not false-green on the first value)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: b\nmodel: sonnet\nmodel: ""\neffort: high\nmaxTurns: 40\ntools: Read\npermissionMode: default\n---\nBody.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /duplicate-key:model/)
  })
})

test('R6-07a: README.md referenced as an active row wrapper FAILS (kit fixture, not a wrapper)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| builder | .claude/agents/README.md | active |\n',
    '.claude/agents/README.md': '# Wrapper directory readme\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-wrappers/)
    assert.match(out, /README\.md\(not-a-dispatch-wrapper/)
  })
})

test('R6-07a: role-wrapper.template.md referenced as an active row wrapper FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| builder | .claude/agents/role-wrapper.template.md | active |\n',
    '.claude/agents/role-wrapper.template.md': '---\nname: "{{PROJECT_AGENT_SLUG}}"\n---\nSeed body.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-wrappers/)
    assert.match(out, /role-wrapper\.template\.md\(not-a-dispatch-wrapper/)
  })
})

// Mirrors the real seed (agents/_seeds/INLINE_BASE_AGENT_MODE.template.md):
// heading, 'Base Agent' requirement, dispatch assembly rule, >= 200 bytes —
// a genuine bootstrap copy of the seed must satisfy inline_mode_ok (R6-07d).
const GENUINE_INLINE =
  '# Inline Base Agent Mode\n\n'
  + 'Use this file only when the runtime cannot install one concrete Claude wrapper per role.\n\n'
  + 'The PM dispatches workers by reading each role file in `agents/`. Each active role file must contain:\n\n'
  + '1. the base agency-agent path, or `synthetic`;\n'
  + '2. the project-specific overlay;\n'
  + '3. the dispatch assembly rule.\n\n'
  + 'This mode is valid only while every active role file has a verified `Base Agent` section.\n'

test('R6-07a: bare INLINE_BASE_AGENT_MODE.md as a WRAPPER path FAILS even when the file is genuine', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| builder | .claude/agents/INLINE_BASE_AGENT_MODE.md | active |\n',
    '.claude/agents/INLINE_BASE_AGENT_MODE.md': GENUINE_INLINE,
  }
  delete files['.claude/agents/proj-builder.md']
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /inline-mode-file-used-as-wrapper-path/)
  })
})

test('R6-07d control: sanctioned inline-mode roster note + genuine seed copy PASSES', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| builder | inline mode — .claude/agents/INLINE_BASE_AGENT_MODE.md | active |\n',
    '.claude/agents/INLINE_BASE_AGENT_MODE.md': GENUINE_INLINE,
  }
  delete files['.claude/agents/proj-builder.md']
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, `a genuine bootstrap inline instantiation must validate:\n${out}`)
  })
})

test('R6-07d: hollow inline file (heading + padding, no base-agent/dispatch text) FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| builder | inline mode — .claude/agents/INLINE_BASE_AGENT_MODE.md | active |\n',
    '.claude/agents/INLINE_BASE_AGENT_MODE.md': '# Inline Mode\n\n' + 'filler text that pads the file well past the size floor. '.repeat(6),
  }
  delete files['.claude/agents/proj-builder.md']
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /missing-or-hollow/)
  })
})

test('R6-07c: one-byte role file FAILS the roster contract (hollow staffing)', async () => {
  const files = { ...COMPLETE_DEPLOYMENT, 'agents/builder.md': '#' }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-contract/)
    assert.match(out, /builder\(agents\/builder\.md hollow/)
  })
})

test('R-05: deployment lifecycle without a counter line FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/lifecycle.md': '# Lifecycle\n\n## [001] bootstrap — deployed\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /lifecycle-counter/)
  })
})

test('lifecycle entries from the method cutoff on FAIL without a Method line; older and engine entries are exempt', async () => {
  const ledger = entries => `# Lifecycle\n\n## [001] builder - 2026-01-01T00:00:00Z\n- Brief: old\n\nMethod required from: [002]\n\n${entries}\nNext NNN to assign: 005\n`
  const engine = '### BATCH 2026-01-02 rw-x — 1 round\n## [003] proj-exec worker — passed, ~1 tok, done\n## [004] guardian (chaos) — status: ok\n'
  const run = text => withFixture({ ...COMPLETE_DEPLOYMENT, 'agents/lifecycle.md': text }, root => runValidator(root, '--mode', 'deployment'))
  let { code, out } = await run(ledger(`## [002] builder - 2026-01-02T00:00:00Z\n- Brief: new\n- Method: none\n\n${engine}`))
  assert.equal(code, 0, out); assert.match(out, /PASS - lifecycle-method: every entry from \[002\] on records its method/)
  ;({ code, out } = await run(ledger(`## [002] builder - 2026-01-02T00:00:00Z\n- Brief: new\n- Method: matt/diagnosing-bugs\n\n${engine}`)))
  assert.equal(code, 0, out)
  ;({ code, out } = await run(ledger(`## [002] builder - 2026-01-02T00:00:00Z\n- Brief: new\n- Method: none           # copied with the template's comment\n\n${engine}`)))
  assert.equal(code, 0, out)
  ;({ code, out } = await run(ledger(`## [002] builder - 2026-01-02T00:00:00Z\n- Brief: new\n\n${engine}`)))
  assert.equal(code, 1, out); assert.match(out, /FAIL - lifecycle-method: entries from \[002\] on without a '- Method: <id> \| none' line: 002 /)
  ;({ code, out } = await run(ledger(`## [002] builder - 2026-01-02T00:00:00Z\n- Brief: new\n- Method:\n\n${engine}`)))
  assert.equal(code, 1, out)
  ;({ code, out } = await withFixture(COMPLETE_DEPLOYMENT, root => runValidator(root, '--mode', 'deployment')))
  assert.equal(code, 0, out); assert.match(out, /WARN - lifecycle-method: no 'Method required from: \[NNN\]' line/)
  for (const marker of ['"[002]"', "'[002]'", '`[002]`']) {
    ;({ code, out } = await run(ledger(`## [002] builder - 2026-01-02T00:00:00Z\n- Brief: new\n\n${engine}`).replace('from: [002]', `from: ${marker}`)))
    assert.equal(code, 1, out); assert.match(out, /FAIL - lifecycle-method: entries from \[002\] on without/, `a quoted marker reads as the bare one: ${marker}`)
  }
  ;({ code, out } = await run(ledger(`## [002] builder - 2026-01-02T00:00:00Z\n- Brief: new\n- Method: none (a one-line fix)\n\n${engine}`)))
  assert.equal(code, 0, out)
  ;({ code, out } = await run(ledger(`## [002] builder - 2026-01-02T00:00:00Z\n- Brief: new\n- Method: (a one-line fix)\n\n${engine}`)))
  assert.equal(code, 1, out); assert.match(out, /a reason may follow in parentheses/)
})

test('a charter cap restated in a review brief the kit wrote is not drift; one restated in a team file is', async () => {
  const charter = '# Charter\n\n| Per-spawn worker cap | 200000 |\n'
  const run = extra => withFixture({ ...COMPLETE_DEPLOYMENT, 'charter.md': charter, ...extra }, root => runValidator(root, '--mode', 'deployment'))
  let { code, out } = await run({ 'reviews/briefs/rw-x/security-1.md': '# Brief\n\nThe charter, whole: Per-spawn worker cap 200000\n' })
  assert.equal(code, 0, out); assert.match(out, /PASS - drift-caps/)
  ;({ code, out } = await run({ 'agents/notes.md': 'Workers stop at 200000 tokens.\n' }))
  assert.equal(code, 1, out); assert.match(out, /FAIL - drift-caps: charter cap value restated outside the charter table: 200000:\[agents\/notes\.md/)
})

test('a log over its byte cap is a WARN that names the command, never a FAIL', async () => {
  const run = extra => withFixture({ ...COMPLETE_DEPLOYMENT, ...extra }, root => runValidator(root, '--mode', 'deployment'))
  let { code, out } = await run({})
  assert.equal(code, 0, out); assert.match(out, /PASS - log-caps/); assert.doesNotMatch(out, /WARN - log-caps/)
  for (const [path, cap] of [['pm-decisions.md', 100000], ['agents/lifecycle.md', 100000], ['memory/pm.md', 40000]]) {
    ({ code, out } = await run({ [path]: COMPLETE_DEPLOYMENT[path] + 'x'.repeat(cap) + '\n' }))
    assert.equal(code, 0, out); assert.match(out, new RegExp(`WARN - log-caps: ${path.replace('.', '\\.')} is \\d+ bytes, over its cap of ${cap}: .*node scripts/rotate\\.mjs --instance \\.`)); assert.doesNotMatch(out, /PASS - log-caps/)
  }
  ({ out } = await withFixture(FRESH_KIT, root => runValidator(root)))
  assert.match(out, /SKIP - log-caps/)
})

test('an archive of pm-decisions.md is not drift, in the root where earlier kits put it or under agents/archive/', async () => {
  const text = '2026-11-01 est 200000 tok\n\n| S | 45-75K |\n\nmodel: sonnet\n', charter = '# Charter\n\n| Per-spawn worker cap | 200000 |\n'
  const run = path => withFixture({ ...COMPLETE_DEPLOYMENT, 'charter.md': charter, [path]: text }, root => runValidator(root, '--mode', 'deployment'))
  for (const path of ['pm-decisions-archive-2026-10-01_2026-10-31.md', 'agents/archive/pm-decisions-archive-2026-10-01_2026-10-31-0a1b2c3d.md']) {
    const { code, out } = await run(path)
    assert.equal(code, 0, out); for (const check of ['caps', 'bands', 'models']) assert.match(out, new RegExp(`PASS - drift-${check}`))
  }
  for (const path of ['docs/pm-decisions-archive-2026-10.md', 'pm-decisions-archive-old.md/notes.md']) {
    const { code, out } = await run(path)
    assert.equal(code, 1, out); for (const check of ['caps', 'bands', 'models']) assert.match(out, new RegExp(`FAIL - drift-${check}`), path)
  }
})

test('a root given with a trailing slash is judged as the same root without it', async () => {
  const { code, out } = await withFixture(COMPLETE_DEPLOYMENT, root => runValidator(root + '//', '--mode', 'deployment'))
  assert.equal(code, 0, out); assert.match(out, /PASS - drift-models/)
})

test('the Git work trees of other branches under .claude/worktrees/ are not drift; any other folder there is', async () => {
  const copy = { '.claude/worktrees/fix.x/.git': 'gitdir: /elsewhere/.git/worktrees/fix.x\n', '.claude/worktrees/fix.x/docs/notes.md': '| S | 45-75K |\n\nmodel: sonnet\n' }
  const run = extra => withFixture({ ...COMPLETE_DEPLOYMENT, ...copy, ...extra }, root => runValidator(root, '--mode', 'deployment'))
  let { code, out } = await run({})
  assert.equal(code, 0, out); assert.match(out, /PASS - drift-bands/); assert.match(out, /PASS - drift-models/)
  ;({ code, out } = await run({ '.claude/worktrees/fixax/docs/notes.md': '| S | 45-75K |\n' }))
  assert.equal(code, 1, out); assert.match(out, /FAIL - drift-bands: [^\n]*: \.claude\/worktrees\/fixax\/docs\/notes\.md \n/)
})

test('a ticket diff quoted in a review brief is not band or model drift; the same lines in a team file are', async () => {
  const quoted = '# Brief\n\n model: gpt-4o\n-model: sonnet\n| S | 45-75K |\n'
  const run = path => withFixture({ ...COMPLETE_DEPLOYMENT, [path]: quoted }, root => runValidator(root, '--mode', 'deployment'))
  let { code, out } = await run('reviews/briefs/rw-x/architect-1.md')
  assert.equal(code, 0, out); assert.match(out, /PASS - drift-bands/); assert.match(out, /PASS - drift-models/)
  ;({ code, out } = await run('docs/reviews/notes.md'))
  assert.equal(code, 1, out); assert.match(out, /FAIL - drift-bands: .*docs\/reviews\/notes\.md/); assert.match(out, /FAIL - drift-models: .*docs\/reviews\/notes\.md/)
})

test('invalid --mode value fails fast', async () => {
  await withFixture(FRESH_KIT, async root => {
    const { code, out } = await runValidator(root, '--mode', 'bogus')
    assert.equal(code, 1, out)
    assert.match(out, /--mode must be/)
  })
})

test('lifecycle duplicate entry numbers still FAIL in deployment mode', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/lifecycle.md': '# Lifecycle\n\n## [001] a\n## [001] b\n\nNext NNN to assign: 002\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /lifecycle-duplicates/)
  })
})

test('R7-04a: wrapper with valid frontmatter but NO body FAILS (frontmatter-only shell)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: b\nmodel: sonnet\neffort: high\nmaxTurns: 40\ntools: Read\npermissionMode: default\n---\n\n  \n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /wrapper-frontmatter/)
    assert.match(out, /empty-body/)
  })
})

test('R7-04a: wrapper body that never references its agents/ role file FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: b\nmodel: sonnet\neffort: high\nmaxTurns: 40\ntools: Read\npermissionMode: default\n---\n\nJust do good work and report back.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /body-missing-role-file-ref/)
  })
})

test('R7-04b: keyword-only one-line role file FAILS (headings required, not keywords)', async () => {
  const files = { ...COMPLETE_DEPLOYMENT, 'agents/builder.md': 'base agent overlay dispatch assembly\n' }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-contract/)
    assert.match(out, /builder\(agents\/builder\.md hollow:no-base-agent-heading/)
  })
})

test('R7-04b: role file with Base Agent heading but no overlay/dispatch/assembly heading FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/builder.md': '# Builder\n\n## Base Agent\n\nsynthetic\n\n## Notes\n\nWords mentioning overlay and dispatch, but no such heading.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /hollow:no-overlay\/dispatch\/assembly-heading/)
  })
})

test('R7-04c: Base Agent section naming neither synthetic nor a path FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/builder.md': '# Builder\n\n## Base Agent\n\nTBD later\n\n## Project Overlay\n\nScope for the builder\n\n## Dispatch Assembly\n\nBrief = base + overlay\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /hollow:base-agent-names-no-base/)
  })
})

test('R7-05a: description: "" # comment FAILS (the quoted scalar is empty, not the comment text)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: "" # comment\nmodel: sonnet\neffort: high\nmaxTurns: 40\ntools: Read\npermissionMode: default\n---\nRead agents/builder.md.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /missing:.*description/)
  })
})

test('R7-05a control: description: "real text" # note PASSES (quoted scalar extracted, comment dropped)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: proj-builder\ndescription: "real text" # note\nmodel: sonnet\neffort: "high" # quoted enum\nmaxTurns: 40\ntools: Read, Grep, Bash\npermissionMode: default\n---\nRead agents/builder.md.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /PASS - wrapper-frontmatter/)
  })
})

test('R7-05b: name: NULL is a null token, not a value (case-insensitive)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-builder.md': '---\nname: NULL\ndescription: b\nmodel: sonnet\neffort: high\nmaxTurns: 40\ntools: Read\npermissionMode: default\n---\nRead agents/builder.md.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /missing:.*name/)
  })
})

test('R7-03a: two ACTIVE roster rows sharing one wrapper FAIL (one wrapper = one role)', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| builder | .claude/agents/proj-builder.md | active |\n| qa | .claude/agents/proj-builder.md | active |\n',
    'agents/qa.md': '# QA role\n\n## Base Agent\n\nsynthetic\n\n## Project Overlay\n\nQA scope.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-binding/)
    assert.match(out, /shared-wrapper\(one-wrapper=one-role\):.*proj-builder\.md/)
  })
})

test('R7-03b: roster model=opus vs wrapper model=sonnet FAILS naming role + both values', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| Role id | Wrapper file | Model | Reasoning | Status |\n|---|---|---|---|---|\n| builder | .claude/agents/proj-builder.md | opus | high | active |\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /roster-binding/)
    assert.match(out, /builder\(model:roster=opus,wrapper=sonnet\)/)
  })
})

test('R7-03b: roster effort mismatch against wrapper frontmatter FAILS', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| Role id | Wrapper file | Model | Reasoning | Status |\n|---|---|---|---|---|\n| builder | .claude/agents/proj-builder.md | sonnet | medium | active |\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /builder\(effort:roster=medium,wrapper=high\)/)
  })
})

test('R7-03b control: concrete roster model/effort matching wrapper frontmatter PASSES', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/roster.md': '# Roster\n\n| Role id | Wrapper file | Model | Reasoning | Status |\n|---|---|---|---|---|\n| builder | .claude/agents/proj-builder.md | sonnet | high | active |\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /PASS - roster-binding/)
  })
})

test('R7-03b: placeholder model cell skips the comparison — no roster-binding FAIL on bootstrap-incomplete rosters', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    // {{...}} in a deployed roster is a check-2 placeholders FAIL (exit 1);
    // the binding check must still SKIP the cell, never add a model-mismatch
    // false-red (the placeholder's inner pipes also shift awk columns —
    // fragments like 'ask:first_start}}' must not be compared either).
    'agents/roster.md': '# Roster\n\n| Role id | Wrapper file | Model | Reasoning | Status |\n|---|---|---|---|---|\n| builder | .claude/agents/proj-builder.md | {{BUILDER_MODEL | ask:first_start}} | high | active |\n',
  }
  await withFixture(files, async root => {
    const { out } = await runValidator(root, '--mode', 'deployment')
    assert.doesNotMatch(out, /FAIL - roster-binding/, `placeholder cells must skip the binding comparison:\n${out}`)
    assert.match(out, /FAIL - placeholders/)
  })
})

test('R7-06: duplicate "Next NNN to assign" counter lines FAIL on deployments', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    'agents/lifecycle.md': '# Lifecycle\n\n## [001] bootstrap — deployed\n\nNext NNN to assign: 002\n\nNext NNN to assign: 005\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /lifecycle-counter/)
    assert.match(out, /must appear EXACTLY once/)
  })
})

test('F-02 (review 2026-09-25): a seed inside .claude/agents FAILS registry-seeds in deployment mode even when the roster never names it', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/role-wrapper.template.md': '---\nname: "{{PROJECT_AGENT_SLUG}}"\ndescription: "{{USE_WHEN_DESCRIPTION}}"\n---\nSeed body.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /FAIL - registry-seeds/)
    assert.match(out, /role-wrapper\.template\.md\(seed-in-registry\)/)
  })
})

test('F-02: a live-named wrapper whose frontmatter name is still a placeholder FAILS registry-seeds', async () => {
  const files = {
    ...COMPLETE_DEPLOYMENT,
    '.claude/agents/proj-qa.md': '---\nname: "{{PROJECT_AGENT_SLUG}}"\ndescription: qa\nmodel: sonnet\neffort: high\nmaxTurns: 40\n---\nBody.\n',
  }
  await withFixture(files, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /registry-seeds/)
    assert.match(out, /proj-qa\.md\(placeholder-agent-name\)/)
  })
})

test('F-02: kit mode also FAILS on a seed in the registry; a clean registry PASSES', async () => {
  await withFixture({ ...FRESH_KIT, '.claude/agents/role-wrapper.template.md': '---\nname: "{{X}}"\n---\n' }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'kit')
    assert.equal(code, 1, out)
    assert.match(out, /FAIL - registry-seeds/)
  })
  await withFixture({ ...FRESH_KIT, '.claude/agents/README.md': '# readme\n', 'agents/_seeds/role-wrapper.template.md': '---\nname: "{{X}}"\n---\n' }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'kit')
    assert.equal(code, 0, out)
    assert.match(out, /PASS - registry-seeds/)
  })
})

// ADR 0009: two-root deployments — instance root with a read-only kit at kit/.
const TWO_ROOT = {
  ...COMPLETE_DEPLOYMENT,
  'agents/roster.md': '# Roster\n\n| role | wrapper | status |\n|---|---|---|\n| pm | main session | active |\n| builder | .claude/agents/proj-builder.md | active |\n',
  'kit.lock': 'instance_schema=1\nkit_commit=unversioned\n',
  '.claude/workflows/run-n-rounds.js': '// engine\n',
  'kit/.claude/workflows/run-n-rounds.js': '// engine\n',
  'kit/charter.template.md': '# Charter template {{PROJECT_NAME}}\n\n| Per-spawn worker cap | 200000 |\n',
  'kit/CLAUDE.md': '# Kit primer\n',
  'kit/README.md': '# Kit\n',
  'kit/agents/pm.md': '# PM\n\n## Base Agent\n\nsynthetic\n\n| T1 | 45-75K |\n',
  'kit/agents/builder.md': '# Builder seed\n\n## Base Agent\n\nsynthetic\n',
  'kit/agents/templates.md': '# Brief templates\n\n- model: opus\n',
  'kit/scripts/validate-team.sh': '#!/bin/bash\n',
  '.ignore': 'kit/tests/\nkit/.github/\n',
  '.claude/settings.json': '{"permissions": {"deny": ["Read(./kit/tests/**)"]}}\n',
}

const gitIn = (dir, ...args) => exec('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args])
async function commitKit(root) {
  const kit = join(root, 'kit')
  await gitIn(kit, 'init', '-q'); await gitIn(kit, 'add', '-A'); await gitIn(kit, 'commit', '-q', '-m', 'kit')
  const head = (await gitIn(kit, 'rev-parse', 'HEAD')).stdout.trim()
  await writeFile(join(root, 'kit.lock'), `instance_schema=1\nkit_commit=${head}\n`)
  return kit
}

test('ADR 0009: complete two-root deployment passes; kit content is not scanned as instance drift', async () => {
  await withFixture(TWO_ROOT, async root => {
    await commitKit(root)
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /PASS - kit-pin:/)
    assert.match(out, /PASS - kit-clean:/)
    assert.match(out, /PASS - kit-shadow:/)
    assert.match(out, /PASS - engine-copy:/)
    assert.match(out, /PASS - roster-contract: 2 active row/)
    assert.doesNotMatch(out, /legacy single-root/)
  })
})

test('a two-root team keeps its own band rows in agents/pm.local.md; band rows anywhere else still fail', async () => {
  const local = '# PM rules of this team\n\n| Tier | Shape | Start band (tokens) |\n|---|---|---|\n| rw-doc-check | document check | 40-55K |\n'
  await withFixture({ ...TWO_ROOT, 'agents/pm.local.md': local }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - drift-bands/)
  })
  await withFixture({ ...TWO_ROOT, 'agents/pm.local.md': local, 'agents/router-worker-router.md': local }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - drift-bands: [^\n]*: agents\/router-worker-router\.md \n/)
  })
  await withFixture({ ...COMPLETE_DEPLOYMENT, 'agents/pm.local.md': local }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - drift-bands: [^\n]*agents\/pm\.local\.md/)
  })
})

test('ADR 0009: an unversioned kit validates with a WARN, never a silent pass', async () => {
  await withFixture(TWO_ROOT, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - kit-pin: .*not a Git checkout/)
  })
})

test('ADR 0009: any write under kit/ fails the deployment (tracked edit or untracked file)', async () => {
  for (const [rel, content] of [['agents/pm.md', '# edited in place\n'], ['agents/lifecycle.md', '# project ledger in the kit\n']]) {
    await withFixture(TWO_ROOT, async root => {
      const kit = await commitKit(root)
      await writeFile(join(kit, rel), content)
      const { code, out } = await runValidator(root, '--mode', 'deployment')
      assert.equal(code, 1, out)
      assert.match(out, new RegExp(`FAIL - kit-clean: .*${rel.replace('.', '\\.')}`))
    })
  }
})

test('ADR 0009: kit HEAD different from kit.lock fails; so does a versioned kit locked as unversioned', async () => {
  await withFixture(TWO_ROOT, async root => {
    const kit = await commitKit(root)
    await writeFile(join(kit, 'NEW.md'), 'upstream change\n')
    await gitIn(kit, 'add', '-A'); await gitIn(kit, 'commit', '-q', '-m', 'upgrade')
    let r = await runValidator(root, '--mode', 'deployment')
    assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL - kit-pin: /)
    await writeFile(join(root, 'kit.lock'), 'instance_schema=1\nkit_commit=unversioned\n')
    r = await runValidator(root, '--mode', 'deployment')
    assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL - kit-pin: /)
  })
})

test('ADR 0009: malformed kit.lock, unsupported schema, or missing kit/ fails', async () => {
  for (const lock of ['', 'instance_schema=2\nkit_commit=unversioned\n', 'instance_schema=1\nkit_commit=zzz\n', 'instance_schema=1\n']) {
    await withFixture({ ...TWO_ROOT, 'kit.lock': lock }, async root => {
      const { code, out } = await runValidator(root, '--mode', 'deployment')
      assert.equal(code, 1, out); assert.match(out, /FAIL - kit-lock: /, JSON.stringify(lock))
    })
  }
  const noKit = Object.fromEntries(Object.entries(TWO_ROOT).filter(([k]) => !k.startsWith('kit/')))
  await withFixture(noKit, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-layout: /)
  })
})

test('ADR 0009: an engine copy that differs from the kit engine fails', async () => {
  await withFixture({ ...TWO_ROOT, '.claude/workflows/run-n-rounds.js': '// stale engine\n' }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - engine-copy: /)
  })
  const noEngine = Object.fromEntries(Object.entries(TWO_ROOT).filter(([k]) => k !== '.claude/workflows/run-n-rounds.js'))
  await withFixture(noEngine, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - engine-copy: /)
  })
})

test('ADR 0009: an instance copy of a kit file is a shadow FAIL; generated files and role files are allowed', async () => {
  for (const rel of ['agents/pm.md', 'agents/templates.md', 'scripts/validate-team.sh', 'charter.template.md', 'kit/agents/lifecycle.md']) {
    if (rel.startsWith('kit/')) {
      // The kit ships ledger seeds only; a live ledger inside kit/ makes the instance ledger a shadow.
      await withFixture({ ...TWO_ROOT, [rel]: '# ledger tracked in the kit\n' }, async root => {
        const { code, out } = await runValidator(root, '--mode', 'deployment')
        assert.equal(code, 1, out); assert.match(out, /FAIL - kit-shadow: .*agents\/lifecycle\.md/)
      })
      continue
    }
    await withFixture({ ...TWO_ROOT, [rel]: '# local copy\n\n## Base Agent\n\nsynthetic\n' }, async root => {
      const { code, out } = await runValidator(root, '--mode', 'deployment')
      assert.equal(code, 1, out); assert.match(out, new RegExp(`FAIL - kit-shadow: .*${rel.replace(/\./g, '\\.')}`))
    })
  }
  await withFixture({ ...TWO_ROOT, 'README.md': '# Instance\n', '.gitignore': 'x\n', 'kit/.gitignore': 'y\n' }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - kit-shadow:/)
  })
})

test('ADR 0009: in a kit checkout only the files the kit tracks can be shadowed', async () => {
  await withFixture({ ...TWO_ROOT, 'kit/.gitignore': '.DS_Store\n' }, async root => {
    const kit = join(root, 'kit'), git = (...args) => exec('git', ['-C', kit, ...args])
    await git('init', '-q'); await git('add', '-A')
    await git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'kit')
    const { stdout: head } = await git('rev-parse', 'HEAD')
    await writeFile(join(root, 'kit.lock'), `instance_schema=1\nkit_commit=${head.trim()}\n`)
    // Finder writes .DS_Store into every folder it shows, the kit's included.
    await writeFile(join(kit, '.DS_Store'), 'finder\n'); await writeFile(join(root, '.DS_Store'), 'finder\n')
    let { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - kit-shadow:/)
    await writeFile(join(root, 'charter.template.md'), '# local copy\n');
    ({ code, out } = await runValidator(root, '--mode', 'deployment'))
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-shadow: .*charter\.template\.md/)
    const exported = process.env.GIT_LITERAL_PATHSPECS
    process.env.GIT_LITERAL_PATHSPECS = '1'
    try { ({ code, out } = await runValidator(root, '--mode', 'deployment')) } finally {
      if (exported === undefined) delete process.env.GIT_LITERAL_PATHSPECS; else process.env.GIT_LITERAL_PATHSPECS = exported
    }
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-shadow: .*charter\.template\.md/, 'an exported GIT_LITERAL_PATHSPECS does not hide a shadow')
  })
})

test('kit-clean reads each git status record whole: a name holding a newline, and both paths of a rename', async () => {
  await withFixture(TWO_ROOT, async root => {
    const kit = await commitKit(root)
    await writeFile(join(kit, '\nab'), 'a name git would split on a newline\n')
    let { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-clean: .*\$'\\nab'/)
    await rm(join(kit, '\nab'))
    const moved = (await gitIn(kit, 'ls-files', '*.md')).stdout.split('\n')[0]
    await gitIn(kit, 'mv', moved, 'renamed.md')
    ;({ code, out } = await runValidator(root, '--mode', 'deployment'))
    // With rename detection off in the user's git config the same change shows as a deletion and an addition.
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-clean: .*renamed\.md/); assert.doesNotMatch(out, /[: ]UDE\.md/)
    await gitIn(kit, 'mv', 'renamed.md', '.DS_Store')
    ;({ code, out } = await runValidator(root, '--mode', 'deployment'))
    assert.equal(code, 1, out, 'a tracked file moved onto a .DS_Store path is a change, not Finder\'s file'); assert.match(out, /FAIL - kit-clean: .*\.DS_Store/)
  })
})

test('ADR 0009: a file the kit ignores, written under kit/, fails kit-clean; Finder\'s .DS_Store does not', async () => {
  await withFixture({ ...TWO_ROOT, 'kit/.gitignore': '.DS_Store\n*.local.md\n/archive/\n' }, async root => {
    const kit = await commitKit(root)
    // Finder leaves .DS_Store in any folder it shows, an ignored one or one whose name git would quote included.
    for (const dir of ['.', 'docs', 'archive', 'My Notes', 'café']) {
      await mkdir(join(kit, dir), { recursive: true }); await writeFile(join(kit, dir, '.DS_Store'), 'finder\n')
    }
    const exported = process.env.GIT_INDEX_FILE
    process.env.GIT_INDEX_FILE = join(root, 'no-such-index')
    let code, out
    try { ({ code, out } = await runValidator(root, '--mode', 'deployment')) } finally {
      if (exported === undefined) delete process.env.GIT_INDEX_FILE; else process.env.GIT_INDEX_FILE = exported
    }
    assert.equal(code, 0, out); assert.match(out, /PASS - kit-clean:/, 'only .DS_Store, and an exported GIT_INDEX_FILE does not redirect the check')
    await writeFile(join(kit, 'archive/old.md'), '# a ledger in an ignored folder\n'); await writeFile(join(kit, 'notes.local.md'), '# project notes in the kit\n');
    ({ code, out } = await runValidator(root, '--mode', 'deployment'))
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-clean: .*ignores.*archive\/old\.md.*notes\.local\.md/)
    await writeFile(join(kit, '.git/index'), 'not an index\n');
    ({ code, out } = await runValidator(root, '--mode', 'deployment'))
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-clean: git status failed in kit\//)
  })
})

test('ADR 0009: a wrapper-dispatched role needs its role file in the instance, not only in kit/', async () => {
  const noRole = Object.fromEntries(Object.entries(TWO_ROOT).filter(([k]) => k !== 'agents/builder.md'))
  await withFixture(noRole, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /FAIL - roster-contract: .*builder\(agents\/builder\.md not-instantiated:copy-it-from-kit\/agents\)/)
  })
})

test('ADR 0009: a single-root deployment still validates and is reported as legacy', async () => {
  await withFixture(COMPLETE_DEPLOYMENT, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - layout: legacy single-root/)
  })
})

test('ADR 0009: open kit-upgrade review items fail the deployment until each is ported or declined', async () => {
  const open = '# Kit upgrade review\n\n- [x] CLAUDE.md <- kit/CLAUDE.instance.template.md (aaaaaaa..bbbbbbb) ported\n- [ ] charter.md <- kit/charter.template.md (aaaaaaa..bbbbbbb)\n'
  await withFixture({ ...TWO_ROOT, 'kit-upgrade-review.md': open }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-review: 1 open .*charter\.md/)
  })
  await withFixture({ ...TWO_ROOT, 'kit-upgrade-review.md': open.replace('- [ ]', '- [x]') }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - kit-review:/)
  })
  await withFixture(TWO_ROOT, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - kit-review:/)
  })  // A review record that cannot be read is not the same as no open items.
  await withFixture(TWO_ROOT, async root => {
    await mkdir(join(root, 'kit-upgrade-review.md'))
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-review: .*not a readable file/)
  })
})

test('a two-root deployment fails while kit tests and CI are not kept out of its searches and reads', async () => {
  await withFixture(TWO_ROOT, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - kit-read-scope:/)
  })
  await withFixture({ ...TWO_ROOT, '.ignore': 'kit/tests/\n' }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /FAIL - kit-read-scope: \.ignore: kit\/\.github\/ missing — run node kit\/scripts\/scope-kit-reads\.mjs \./)
  })
  await withFixture({ ...TWO_ROOT, '.claude/settings.json': '{"permissions": {"allow": ["Read"]}}\n' }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - kit-read-scope: \.claude\/settings\.json: permissions\.deny Read\(\.\/kit\/tests\/\*\*\) missing — run node kit\/scripts\/scope-kit-reads\.mjs \./)
  })
})

test('ADR 0011: the deployment fails on a project review trigger list the kit code refuses, and warns when it is missing', async () => {
  const kitFile = path => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8')
  const kit = Object.fromEntries(['src/router-worker/review-triggers.mjs', 'src/router-worker/ledger-append.mjs', 'src/loop/contracts.mjs', 'src/loop/display.mjs', 'config/router-worker/review.json'].map(path => [`kit/${path}`, kitFile(path)]))
  const project = review => ({ ...TWO_ROOT, ...kit, 'profiles/review.json': JSON.stringify(review) })
  await withFixture(project({ schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['security'], match: { glob: ['src/billing/**'] } }], rules: [], adrs: [] }), async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - review-triggers: kit and project lists valid: 7 trigger\(s\)/)
  })
  await withFixture(project({ schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['coach'], match: { glob: ['src/billing/**'] } }], rules: [], adrs: [] }), async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out); assert.match(out, /FAIL - review-triggers: profiles\/review\.json is not valid: trigger billing: .*reviewer coach is not one/)
  })
  await withFixture({ ...TWO_ROOT, ...kit }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /WARN - review-triggers: profiles\/review\.json missing/)
  })
})

test('a team packed under holiday/ is dormant: its wrappers and tables are not drift findings', async () => {
  await withFixture({
    ...COMPLETE_DEPLOYMENT,
    'holiday/specialist/.claude/agents/proj-qa.md': '---\nname: proj-qa\ndescription: qa\nmodel: opus\neffort: high\nmaxTurns: 40\n---\nRead agents/qa.md.\n',
    'holiday/specialist/agents/qa.md': '# QA\n\n| tier | band |\n|---|---|\n| B | 45-75K |\n',
  }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /PASS - drift-models/)
    assert.match(out, /PASS - drift-bands/)
  })
})

test('a Router/Worker deployment warns on a coaching trigger undrained for two batches and on a deferred hardening workflow over committed tickets', async () => {
  const { digest } = await import('../src/loop/contracts.mjs')
  const sealed = body => JSON.stringify({ ...body, digest: digest(body) })
  const batch = (id, day, first, tickets, triggers) => {
    const at = `2026-11-0${day}T10:00:00.000Z`
    return {
      [`batches/${id}/batch.json`]: sealed({ stage: 'batch-open', runId: id, openedAt: at, args: { nextLifecycleNumber: first } }),
      [`batches/${id}/commit.json`]: sealed({ stage: 'batch-committed', runId: id, committedAt: at, commits: tickets.map((ticket, i) => ({ ticket, sha: `${day}${i}`.padEnd(40, 'a') })) }),
      [`batches/${id}/settlement.json`]: sealed({ stage: 'batch-settled', runId: id, upkeep: { coaching: { triggers } } }),
    }
  }
  const team = (wf18, coaching) => ({
    ...TWO_ROOT,
    'profiles/project.md': `# Project profile\n\nworkflow_status:\n  WF-18: "${wf18}"\n`,
    'memory/pm.md': `# PM memory\n\nlast_coaching_lifecycle_entry: ${coaching}\nlast_hardening_reset_entry: none\n`,
    'agents/lifecycle.md': `# Lifecycle\n\n${Array.from({ length: 30 }, (_, i) => `## [${String(i + 1).padStart(3, '0')}] Worker (worker) - x\n`).join('')}\nNext NNN to assign: 031\n`,
    ...batch('rw-a', 1, 1, ['US-01'], [{ code: 'LIMIT_REACHED', detail: 'authorizationPerTicket' }]),
    ...batch('rw-b', 2, 10, ['US-02'], []),
    ...batch('rw-c', 3, 20, [], []),
  })
  const withKit = (files, fn) => withFixture(files, async root => {
    for (const dir of ['src', 'config', 'scripts/lib']) cpSync(fileURLToPath(new URL(`../${dir}`, import.meta.url)), join(root, 'kit', dir), { recursive: true })
    return fn(root)
  })
  await withKit(team('deferred: no code yet', 'none'), async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - rw-upkeep: batch rw-a settled with coaching due \(LIMIT_REACHED\) and 2 batch\(es\) settled after it .*: dispatch the Coach once/)
    assert.match(out, /WARN - rw-upkeep: WF-18 is "deferred: no code yet" in profiles\/project\.md while batches committed 2 ticket\(s\).*set it to enabled/)
  })
  await withKit(team('enabled', '[030]'), async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - rw-upkeep:/)
  })
  await withKit(team('enabled', '[040]'), async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - rw-upkeep: last_coaching_lifecycle_entry is \[040\] in memory\/pm\.md, at or above the lifecycle counter \(Next NNN to assign: 031\).*set it to the lifecycle entry of the Coach's last dispatch/)
  })
})

// The kit's measure-context.sh and the few kit files the PM, worker and runbook sets read, so a two-root fixture can be measured.
const kitSource = path => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8')
const MEASURED = {
  ...TWO_ROOT,
  ...Object.fromEntries(['scripts/measure-context.sh', 'scripts/read-sets.mjs', 'src/router-worker/reading-list.mjs', 'src/router-worker/worker-rules.mjs', 'src/loop/contracts.mjs', 'src/loop/display.mjs']
    .map(path => [`kit/${path}`, kitSource(path)])),
  'kit/agents/pm.local.template.md': '# PM rules of this team\n',
  'kit/agents/_shared/meta-rules.md': '# Meta rules\n',
  'kit/docs/workflow-catalog.md': '# Workflow catalog\n',
  'kit/decisions/README.md': '# Decisions\n',
  'kit/docs/design/router-worker/batch.md': '# Batch runbook\n',
}
const OVER_PM = { ...MEASURED, 'agents/roster.md': MEASURED['agents/roster.md'] + 'Synthetic staffing note.\n'.repeat(4400) }

test('a two-root deployment measures its context budgets: PASS within them, one WARN per set over, never a FAIL', async () => {
  await withFixture(MEASURED, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - context-budget: every measured read set is within its budget\n/)
  })
  await withFixture(OVER_PM, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.doesNotMatch(out, /^FAIL/m)
    const warn = out.match(/WARN - context-budget: PM wake set exceeds its context budget: ~(\d+) of 25000 tokens, ~(\d+) over; largest instance-owned file: agents\/roster\.md \(~\d+ tok\); trim that file, or record a raised budget in profiles\/context-budget\.json with the reason in a decision record\n/)
    assert.ok(warn, out); assert.equal(Number(warn[2]), Number(warn[1]) - 25000)
    assert.equal(out.match(/^WARN - context-budget/gm).length, 1, 'only the PM set is over')
  })
  await withFixture({ ...OVER_PM, 'profiles/context-budget.json': '{"pm": 40000}\n' }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - context-budget: every measured read set is within its budget \(from profiles\/context-budget\.json: pm=40000\)\n/)
  })
})

test('an incomplete measurement or a malformed budget file is a context-budget WARN quoting the measurement', async () => {
  await withFixture({ ...MEASURED, 'profiles/context-budget.json': '{"pm": "lots"}\n' }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - context-budget: not measured: context-budget: profiles\/context-budget\.json key "pm" must be a positive integer/)
  })
  const { 'kit/docs/workflow-catalog.md': _, ...partial } = MEASURED
  await withFixture(partial, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - context-budget: CONTEXT-MEASUREMENT-INCOMPLETE: required file not found: docs\/workflow-catalog\.md/)
  })
  await withFixture(FRESH_KIT, async root => {
    const { code, out } = await runValidator(root)
    assert.equal(code, 0, out); assert.doesNotMatch(out, /context-budget/)
  })
})

test('a set over budget beside a missing file gets both context-budget WARNs, and a kit script with another wording is reported as not measured', async () => {
  const { 'kit/docs/design/router-worker/batch.md': _, ...overAndPartial } = OVER_PM
  await withFixture(overAndPartial, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - context-budget: PM wake set exceeds its context budget: ~\d+ of 25000 tokens/)
    assert.match(out, /WARN - context-budget: CONTEXT-MEASUREMENT-INCOMPLETE: required file not found: docs\/design\/router-worker\/batch\.md/)
  })
  const older = '#!/usr/bin/env bash\necho "  FAIL - PM wake set exceeds its context budget — trim before adding"\necho "RESULT: CONTEXT-BUDGET-EXCEEDED"\nexit 1\n'
  await withFixture({ ...MEASURED, 'kit/scripts/measure-context.sh': older }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - context-budget: not measured: PM wake set exceeds its context budget — trim before adding\n/)
    assert.equal(out.match(/^WARN - context-budget/gm).length, 1, out)
  })
})

const FINDING = { id: 'F-001', recordedAt: '2026-11-02T09:00:00.000Z', title: 'The board shows a closed ticket as running', foundBy: 'owner', firstSeen: { kind: 'owner-report', ref: '2026-11-02' }, detection: null, adoptions: [] }
const findings = items => JSON.stringify({ schemaVersion: 1, items })

test('findings.json: an owner finding without a detection is a WARN that keeps the verdict; a broken record FAILs with the reader\'s message; none prints nothing', async () => {
  await withFixture(COMPLETE_DEPLOYMENT, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.doesNotMatch(out, /findings/)
  })
  await withFixture({ ...COMPLETE_DEPLOYMENT, 'findings.json': findings([FINDING, { ...FINDING, id: 'F-002', title: 'Another', foundBy: 'system', detection: { signal: 'not-metered' } }]) }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - findings: owner finding\(s\) without a detection: F-001; resolve each with node scripts\/finding\.mjs detect /, 'a single-root team has no kit/ folder')
    assert.match(out, /DEPLOYMENT-STRUCTURALLY-COMPLETE/)
  })
  await withFixture({ ...COMPLETE_DEPLOYMENT, 'findings.json': findings([{ ...FINDING, foundBy: 'someone' }]) }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 1, out)
    assert.match(out, /FAIL - findings: findings\.json is not readable, fix it: items\[0\]: foundBy must be owner or system/)
  })
  await withFixture({ ...COMPLETE_DEPLOYMENT, 'findings.json': findings([{ ...FINDING, detection: { signal: 'board-stale' } }]) }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /PASS - findings: 1 finding: 0 found by the system first, 1 by the owner first; every owner finding has a detection/)
  })
})

test('a lesson clause a check enforces: the clause comes back as a FAIL when its check is gone or stops refusing', async () => {
  const clause = 'Every brief names the file the worker may not touch.'
  const entry = { lesson: 'L26', clause, owningFile: 'agents/builder.md', check: ['node', 'checks/no-marker.mjs'], refuses: 'agents/enforced/L26-refused.json', passes: 'agents/enforced/L26-passes.json', says: 'MARKER_FOUND' }
  const team = {
    ...COMPLETE_DEPLOYMENT,
    'agents/lessons.md': '# Lessons index\n\n- L26 - active - briefs name the untouchable file (owning file: agents/builder.md)\n',
    'checks/no-marker.mjs': "import { readFileSync } from 'node:fs'\nif (JSON.parse(readFileSync(process.argv[2], 'utf8')).marker) { console.log('MARKER_FOUND'); process.exit(1) }\n",
    'agents/enforced/L26-refused.json': '{"marker": true}\n',
    'agents/enforced/L26-passes.json': '{"marker": false}\n',
  }
  const restored = out => {
    assert.match(out, /FAIL - lessons-enforced: L26: /)
    assert.ok(out.includes(`until the check is repaired this rule is in force as text again, in agents/builder.md: ${clause}`), out)
  }
  await withFixture(team, async root => {
    let { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.doesNotMatch(out, /lessons-enforced/, 'no file: nothing to say')

    await writeFile(join(root, 'agents/lessons-enforced.json'), JSON.stringify({ schemaVersion: 1, enforced: [entry] }))
    ;({ code, out } = await runValidator(root, '--mode', 'deployment'))
    assert.equal(code, 0, out); assert.match(out, /PASS - lessons-enforced: 1 clause\(s\) enforced/)

    await writeFile(join(root, 'checks/no-marker.mjs'), 'process.exit(0)\n')
    ;({ code, out } = await runValidator(root, '--mode', 'deployment'))
    assert.equal(code, 1, out); restored(out); assert.match(out, /accepted its counter-example/)

    await rm(join(root, 'checks/no-marker.mjs'))
    ;({ code, out } = await runValidator(root, '--mode', 'deployment'))
    assert.equal(code, 1, out); restored(out); assert.match(out, /checks\/no-marker\.mjs does not exist/)
  })
})

test('a fresh kit skips the enforced lesson clauses', async () => {
  await withFixture(FRESH_KIT, async root => {
    const { code, out } = await runValidator(root)
    assert.equal(code, 0, out); assert.match(out, /SKIP - lessons-enforced: kit mode/)
  })
})

test('a reviewer call the kit recorded with no lifecycle entry is a WARN that keeps the verdict; a team with none prints nothing', async () => {
  const { digest } = await import('../src/loop/contracts.mjs')
  const call = { schemaVersion: 1, stage: 'review-verdict', runId: 'rw-a', reviewer: 'security', attempt: 1, briefAttempt: 1, outcome: 'accepted', judgedAt: '2026-12-16T10:00:00.000Z' }
  const reviews = JSON.stringify({ schemaVersion: 1, runId: 'rw-a', entries: [{ ...call, digest: digest(call) }] })
  const ledger = link => `# Lifecycle\n\nReview entries required from: 2026-12-16\n\n## [001] Security (proj-security) - 2026-12-16T10:00:00Z\n${link}- Tokens: 31000\n\nNext NNN to assign: 002\n`
  await withFixture(COMPLETE_DEPLOYMENT, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.doesNotMatch(out, /review-entries/)
  })
  await withFixture({ ...COMPLETE_DEPLOYMENT, 'agents/lifecycle.md': ledger(''), 'batches/rw-a/reviews.json': reviews }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out)
    assert.match(out, /WARN - review-entries: 1 of 1 reviewer call\(s\) from 2026-12-16 on have no lifecycle entry: rw-a security attempt 1 \(2026-12-16\); add one entry/)
    assert.match(out, /DEPLOYMENT-STRUCTURALLY-COMPLETE/)
  })
  await withFixture({ ...COMPLETE_DEPLOYMENT, 'agents/lifecycle.md': ledger('- Review: rw-a security attempt 1\n'), 'batches/rw-a/reviews.json': reviews }, async root => {
    const { code, out } = await runValidator(root, '--mode', 'deployment')
    assert.equal(code, 0, out); assert.match(out, /PASS - review-entries: each of the 1 reviewer call\(s\) from 2026-12-16 on has its lifecycle entry/)
  })
})
