import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const SCRIPT = fileURLToPath(new URL('../scripts/check-module-size.mjs', import.meta.url))
const CEILING = 52000

function check(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'module-size-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', root])
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text) }
  execFileSync('git', ['-C', root, 'add', '-A'])
  return spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' })
}

test('a module over the ceiling fails, with its name, its size, the ceiling and the fix', t => {
  const r = check(t, { 'src/a/large.mjs': 'x'.repeat(CEILING + 1), 'src/small.mjs': 'x' })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /FAIL - src\/a\/large\.mjs is 52001 bytes; the ceiling is 52000\. Split the module by responsibility/)
  assert.doesNotMatch(r.stdout, /small/)
})

test('the size counts bytes, not characters', t => {
  const r = check(t, { 'src/accents.mjs': '\u00e9'.repeat(CEILING / 2 + 1) })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /src\/accents\.mjs is 52002 bytes/)
})

test('a module at the ceiling and large files that are not modules of src pass', t => {
  const large = 'x'.repeat(CEILING + 1)
  const r = check(t, { 'src/full.mjs': 'x'.repeat(CEILING), 'src/data.json': large, 'tests/large.test.mjs': large, 'scripts/large.mjs': large })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /RESULT: CLEAN: 1 module\(s\)/)
})

test('a module whose name Git would quote is measured too', t => {
  const r = check(t, { 'src/caf\u00e9.mjs': 'x'.repeat(CEILING + 1) })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /src\/caf\u00e9\.mjs is 52001 bytes/)
})
