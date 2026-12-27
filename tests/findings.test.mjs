// The findings register: confirmed problems, who found each first, and how each will be detected.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readFindings, countsOf } from '../src/findings/store.mjs'

const SCRIPT = fileURLToPath(new URL('../scripts/finding.mjs', import.meta.url))

const OWNER = { title: 'The board shows a closed ticket as running', foundBy: 'owner', firstSeen: { kind: 'owner-report', ref: '2026-11-02' } }
const SYSTEM = { title: 'Runs closed without token figures', foundBy: 'system', firstSeen: { kind: 'signal', ref: 'not-metered' }, detection: { signal: 'not-metered' } }

const instance = t => {
  const dir = mkdtempSync(join(tmpdir(), 'findings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const run = (inst, args, input = '') => spawnSync(process.execPath, [SCRIPT, ...args, '--instance', inst], { input, encoding: 'utf8' })
const add = (inst, finding) => run(inst, ['add'], JSON.stringify(finding))
const record = inst => JSON.parse(readFileSync(join(inst, 'findings.json'), 'utf8'))
const refused = (r, pattern) => {
  assert.equal(r.status, 2, `refused: ${r.stdout}`)
  assert.match(r.stderr, pattern)
  assert.ok(!/^\s+at /m.test(r.stderr), `a message, not a stack trace: ${r.stderr}`)
}

test('an owner finding is added pending, then detected and adopted; list counts it', t => {
  const inst = instance(t)
  const added = add(inst, OWNER)
  assert.equal(added.status, 0, added.stderr)
  assert.match(added.stdout, /F-001/)
  assert.match(run(inst, ['list']).stdout, /1 finding: 0 found by the system first, 1 by the owner first, 1 owner finding without a detection/)

  assert.equal(run(inst, ['detect', 'F-001', '--signal', 'board-stale']).status, 0)
  const adopted = run(inst, ['adopt', 'F-001', '--change', 'lesson L-12 in agents/lessons.md', '--signal', 'board-stale', '--run', 'rw-0001'])
  assert.equal(adopted.status, 0, adopted.stderr)
  assert.match(adopted.stdout, /A-001/)

  const listed = JSON.parse(run(inst, ['list', '--json']).stdout)
  assert.deepEqual(listed, record(inst), '--json prints the record')
  const [item] = listed.items
  assert.equal(item.id, 'F-001')
  assert.equal(item.foundBy, 'owner')
  assert.deepEqual(item.firstSeen, OWNER.firstSeen)
  assert.deepEqual(item.detection, { signal: 'board-stale' })
  assert.equal(item.adoptions.length, 1)
  assert.deepEqual({ ...item.adoptions[0], at: undefined }, { id: 'A-001', at: undefined, change: 'lesson L-12 in agents/lessons.md', signal: 'board-stale', run: 'rw-0001' })
  assert.ok(!Number.isNaN(Date.parse(item.recordedAt)) && !Number.isNaN(Date.parse(item.adoptions[0].at)))
  assert.match(run(inst, ['list']).stdout, /0 owner findings without a detection/)
  assert.ok(!existsSync(join(inst, 'findings.json.lock')), 'the lock is released')
})

test('an owner finding can be added as undetectable, and adopt without a run stores null', t => {
  const inst = instance(t)
  assert.equal(add(inst, { ...OWNER, detection: { undetectable: 'only the owner sees the screen' } }).status, 0)
  assert.equal(run(inst, ['adopt', 'F-001', '--change', 'commit 0abc123', '--signal', 'board-stale']).status, 0)
  assert.equal(record(inst).items[0].adoptions[0].run, null)
  refused(run(inst, ['detect', 'F-001', '--signal', 'board-stale']), /F-001 .*already/)
})

test('ids are assigned in order and adoption ids are unique across the record', t => {
  const inst = instance(t)
  add(inst, OWNER); add(inst, SYSTEM)
  run(inst, ['adopt', 'F-002', '--change', 'commit 1', '--signal', 'not-metered'])
  run(inst, ['adopt', 'F-001', '--change', 'commit 2', '--signal', 'board-stale'])
  const items = record(inst).items
  assert.deepEqual(items.map(item => item.id), ['F-001', 'F-002'])
  assert.deepEqual(items.map(item => item.adoptions.map(a => a.id)), [['A-002'], ['A-001']])
  assert.deepEqual(countsOf(readFindings(inst)), { total: 2, system: 1, owner: 1, pending: 1 })
})

test('a duplicate title is refused, naming the finding it repeats', t => {
  const inst = instance(t)
  add(inst, OWNER)
  refused(add(inst, { ...SYSTEM, title: `  ${OWNER.title.toUpperCase()} ` }), /F-001.*first finder/)
  refused(add(inst, { ...SYSTEM, title: OWNER.title.replaceAll(' ', '   ') }), /F-001.*first finder/)
  assert.equal(record(inst).items.length, 1)
})

test('a malformed finding is refused with the field to fix', t => {
  const inst = instance(t)
  refused(add(inst, { ...SYSTEM, detection: null }), /system finding .*signal/)
  refused(add(inst, { ...SYSTEM, detection: { undetectable: 'no way' } }), /system finding .*signal/)
  refused(add(inst, { ...OWNER, foundBy: 'coach' }), /foundBy must be owner or system/)
  refused(add(inst, { ...OWNER, title: '  ' }), /title/)
  refused(add(inst, { ...OWNER, colour: 'red' }), /unknown key: colour/)
  refused(add(inst, { ...OWNER, detection: { signal: 'x', undetectable: 'y' } }), /detection .*one of/)
  refused(add(inst, { ...OWNER, detection: { signal: ' padded ' } }), /signal/)
  refused(add(inst, { ...OWNER, detection: { signal: 'two words' } }), /signal/)
  refused(add(inst, { ...OWNER, detection: { signal: 'two\nlines' } }), /signal/)
  refused(add(inst, { ...OWNER, title: 'One line\rand a second' }), /title must be one line/)
  refused(add(inst, { ...OWNER, firstSeen: { kind: 'rumour', ref: 'x' } }), /firstSeen.kind/)
  refused(add(inst, { ...OWNER, firstSeen: { kind: 'lifecycle' } }), /firstSeen.ref/)
  refused(run(inst, ['add'], 'not json'), /not valid/)
  assert.ok(!existsSync(join(inst, 'findings.json')), 'nothing was written')
})

test('detect and adopt refuse an unknown id and a missing value; there is no close or delete', t => {
  const inst = instance(t)
  add(inst, OWNER)
  refused(run(inst, ['detect', 'F-009', '--signal', 'x']), /no finding F-009/)
  refused(run(inst, ['detect', 'F-001']), /--signal .*--undetectable/)
  refused(run(inst, ['detect', 'F-001', '--signal', 'x', '--undetectable', 'y']), /--signal .*--undetectable/)
  refused(run(inst, ['adopt', 'F-001', '--signal', 'x']), /--change/)
  refused(run(inst, ['adopt', 'F-001', '--change', 'c']), /--signal/)
  refused(run(inst, ['close', 'F-001']), /usage/)
  refused(run(inst, ['constructor', 'F-001']), /usage/)
  refused(run(inst, ['detect', 'F-001', '--signal', '--undetectable']), /--signal needs a value/)
  refused(run(inst, ['detect', 'F-001', '--signal', 'x', '--signal', 'y']), /--signal is given twice/)
  refused(run(inst, ['adopt', 'F-001', '--change', '--signal', 'x']), /--change needs a value/)
  assert.equal(record(inst).items[0].detection, null, 'a refused detect resolves nothing')
  refused(spawnSync(process.execPath, [SCRIPT, 'list'], { encoding: 'utf8' }), /--instance/)
})

test('the reader refuses a record the script did not write, and gives an empty record when absent', t => {
  const inst = instance(t)
  assert.deepEqual(readFindings(inst), { schemaVersion: 1, items: [] })
  assert.deepEqual(countsOf(readFindings(inst)), { total: 0, system: 0, owner: 0, pending: 0 })
  add(inst, OWNER)
  const good = record(inst)
  const broken = edit => { writeFileSync(join(inst, 'findings.json'), JSON.stringify(edit(structuredClone(good)))); return () => readFindings(inst) }
  assert.throws(broken(r => ({ ...r, schemaVersion: 2 })), /schemaVersion/)
  assert.throws(broken(r => { r.items[0].foundBy = 'someone'; return r }), /items\[0\].*foundBy/)
  assert.throws(broken(r => { r.items.push({ ...r.items[0], title: 'Another' }); return r }), /F-001/)
  assert.throws(broken(r => { r.items[0].id = '1'; return r }), /id/)
  assert.throws(broken(r => { r.items[0].id = ['F-001']; return r }), /id must be F-<number>/)
  assert.throws(broken(r => { r.items[0].id = 'F-9007199254740992'; return r }), /id must be F-<number>/)
  assert.throws(broken(r => { r.items[0].extra = 1; return r }), /unknown key: extra/)
  assert.throws(broken(r => { r.items[0].adoptions = [{ id: 'A-001', at: 'yesterday', change: 'c', signal: 's', run: null }]; return r }), /at/)
  const last = edit => { writeFileSync(join(inst, 'findings.json'), JSON.stringify(edit(structuredClone(good)))); return readFileSync(join(inst, 'findings.json'), 'utf8') }
  const full = last(r => { r.items[0].id = 'F-999999999'; return r })
  refused(add(inst, SYSTEM), /no finding id is left after F-999999999/)
  assert.equal(readFileSync(join(inst, 'findings.json'), 'utf8'), full, 'a refused add writes nothing')
  writeFileSync(join(inst, 'findings.json'), '{')
  refused(run(inst, ['list']), /findings\.json is not readable/)
  refused(add(inst, SYSTEM), /findings\.json is not readable/)
})

test('two add calls at once both land', async t => {
  const inst = instance(t)
  const one = finding => new Promise(done => {
    const child = spawn(process.execPath, [SCRIPT, 'add', '--instance', inst])
    child.on('close', done)
    child.stdin.end(JSON.stringify(finding))
  })
  const codes = await Promise.all([one(OWNER), one(SYSTEM), one({ ...OWNER, title: 'A third problem' })])
  assert.deepEqual(codes, [0, 0, 0])
  const items = record(inst).items
  assert.deepEqual(items.map(item => item.id).sort(), ['F-001', 'F-002', 'F-003'])
})

test('list --unadopted prints the findings no change was adopted against, the newest first, twenty at most, each on one bounded line', t => {
  const inst = instance(t)
  assert.equal(run(inst, ['list', '--unadopted']).stdout, 'No finding without an adoption.\n')
  for (let n = 1; n <= 23; n++) assert.equal(add(inst, { ...OWNER, title: n === 23 ? `Problem 23 ${'x'.repeat(164)}${'😀'.repeat(60)}` : `Problem ${n}` }).status, 0)
  assert.equal(run(inst, ['adopt', 'F-022', '--change', 'lesson L-12', '--signal', 'board-stale']).status, 0)
  const lines = run(inst, ['list', '--unadopted']).stdout.trimEnd().split('\n')
  assert.deepEqual(lines.slice(0, -1).map(line => line.slice(0, 5)), ['F-023', 'F-021', ...Array.from({ length: 18 }, (_, i) => `F-${String(20 - i).padStart(3, '0')}`)])
  assert.equal(lines[1], 'F-021  owner  pending  Problem 21')
  assert.ok(lines[0].length <= 200 && lines[0].endsWith('…'), `a long title is cut: ${lines[0].length}`)
  assert.ok(!lines[0].includes('\uFFFD'), 'the cut splits no character')
  assert.equal(lines.at(-1), '22 findings without an adoption, the 20 newest shown')
  assert.equal(run(inst, ['adopt', 'F-023', '--change', 'c', '--signal', 's']).status, 0)
  for (let n = 1; n <= 20; n++) if (n !== 5) assert.equal(run(inst, ['adopt', `F-${String(n).padStart(3, '0')}`, '--change', 'c', '--signal', 's']).status, 0)
  assert.equal(run(inst, ['list', '--unadopted']).stdout, 'F-021  owner  pending  Problem 21\nF-005  owner  pending  Problem 5\n2 findings without an adoption\n')
  refused(run(inst, ['list', '--unadopted', '--json']), /usage/)
  refused(run(inst, ['list', '--unadopted', '--unadopted']), /--unadopted is given twice/)
  refused(run(inst, ['add', '--unadopted'], JSON.stringify(SYSTEM)), /usage/)
})
