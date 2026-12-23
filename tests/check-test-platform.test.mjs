import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = fileURLToPath(new URL('../scripts/check-test-platform.mjs', import.meta.url))
const BATCH = ['..', 'src/router-worker/batch.mjs'].join('/')

function check(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'test-platform-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', root])
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text) }
  return spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' })
}

for (const [form, text] of Object.entries({
  'a named import': `import { abortBatch, beforeBatch } from '${BATCH}'\n`,
  'a renamed import': `import { beforeBatch as open } from '${BATCH}'\n`,
  'an import over several lines': `import {\n  abortBatch,\n  beforeBatch,\n} from '${BATCH}'\n`,
  'a namespace import': `import * as batch from '${BATCH}'\n`,
  'a dynamic import': `const { beforeBatch } = await import('${BATCH}')\n`,
  'an opt-out with no reason': `import { beforeBatch } from '${BATCH}' // follows-host:\n`,
})) test(`${form} of the unpinned beforeBatch fails, with its place and the fix`, t => {
  const r = check(t, { 'tests/a.test.mjs': `import { test } from 'node:test'\n${text}` })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /FAIL - tests\/a\.test\.mjs:2 /)
  assert.match(r.stdout, /Import beforeBatch from tests\/fixtures\/router-worker\/standing-team\.mjs/)
})

test('the pinned beforeBatch, other names of the batch module, an opt-out with its reason and the fixture itself pass', t => {
  const r = check(t, {
    'tests/pinned.test.mjs': `import { abortBatch } from '${BATCH}'\nimport { beforeBatch } from './fixtures/router-worker/standing-team.mjs'\n`,
    'tests/host.test.mjs': `import { beforeBatch } from '${BATCH}' // follows-host: asserts what the running platform freezes\n`,
    'tests/fixtures/router-worker/standing-team.mjs': `import { beforeBatch as openBatch } from '../../${BATCH}'\n`,
  })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /RESULT: CLEAN: 2 test file\(s\)/)
})
