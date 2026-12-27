// The PM's start state (scripts/pm-start.mjs, src/pm-start/): the slices the load order names, never a log whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { lifecycleSlice, lastLines, memorySlice, indexOf, startDigest } from '../src/pm-start/digest.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/pm-start.mjs', import.meta.url)), TODO = fileURLToPath(new URL('../scripts/owner-todo.mjs', import.meta.url)),
  HELPER = fileURLToPath(new URL('../scripts/helper.mjs', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/dashboard/rw-instance', import.meta.url));
const entry = n => [`## [${String(n).padStart(3, '0')}] Worker (exec) - 2026-11-0${1 + n % 9}T10:00:00Z`, `- Ticket: T-${n}`, `- Brief: brief of ${n}, which the start state leaves out`, '- Model: per roster',
  `- Status: ${n === 11 ? 'failed' : 'completed'}`, `- Tokens: ${n * 1000}                     # harness-measured`, `- Variance: +${n}%`, `- Outcome: fixed #${n} and more`, '- Progress: yes',
  '- Handoffs:', ...(n === 12 ? ['    - qa needs fixtures for T-12', '    - security: needs the threat model'] : []), `- Retry-of: ${n === 11 ? '009' : 'none'}`, '- Round-trip: none', `- Notes: ${n === 11 ? 'coaching trigger queued' : ''}`, ''].join('\n');
const entries = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => entry(from + i)).join('\n');
const LIFECYCLE = `# Agent Lifecycle Log\n\n## Counter\n\nNext NNN to assign: **013**\n\n${entries(1, 12)}`;
const DECISIONS = Array.from({ length: 25 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')} decision ${i + 1}`).join('\n\n') + '\n';
const MEMORY = '# PM Memory\n\n## Counters\n\n```yaml\nfeature_cycles_since_hardening: 3\n```\n\n**Counter rules:** kept.\n\n---\n\n## 2026-11-01 - cycle 001\n\n### State\n- first\n\n## 2026-11-02 - cycle 002\n\n### State\n- second\n\n## 2026-11-03 - cycle 003\n\n### State\n- third\n';
const ESCALATION = { id: 'esc-1', ticket: 'T-7', kind: 'attempts-exhausted', runIds: ['rw-1', 'rw-2'] };
const LESSONS = '# Lessons Index\n\nHow to read it.\n\n## Format\n\nL00 | pattern\n\n## Index\n\nL01 | check the base tree first\nL02 | name the file\n';

test('the slices are the ones the load order names', () => {
  const slice = lifecycleSlice(LIFECYCLE);
  assert.deepEqual([slice.counter, slice.total, slice.entries.length], ['013', 12, 10]);
  assert.equal(slice.entries[0], '[003] Worker (exec) - 2026-11-04T10:00:00Z | Ticket: T-3 | Status: completed | Tokens: 3000 | Variance: +3% | Outcome: fixed #3 and more | Progress: yes',
    'the template\'s padded comment is cut, a # in a value is kept, and a field that says none or nothing is left out');
  assert.match(slice.entries.at(-2), /Status: failed .* \| Retry-of: 009 \| Notes: coaching trigger queued$/);
  assert.match(slice.entries.at(-1), /^\[012\] .* \| Progress: yes \| Handoffs: qa needs fixtures for T-12; security: needs the threat model$/);
  assert.equal(lifecycleSlice('Next NNN to assign: 7\n## [006] W - t\n- Handoffs: qa needs x\n- Status: completed\n').entries[0], '[006] W - t | Handoffs: qa needs x | Status: completed', 'a handoff on one line');
  // What a PM writes by hand: a note that starts with "none", a field continued on indented lines, other bullets, a blank line before the items.
  const hand = ['## [007] W - t', '- Notes: none of the checks ran', '  variance +80%; coach queued', '- Retry-of: None (first try)', '- Diverged-from: 005 - smaller scope', '- Round-trip: 2', '- Handoffs:', '', '  * dev needs A', '      + nested B', '- Outcome: none', '- Model: opus', '  not a kept field'].join('\n');
  assert.equal(lifecycleSlice('## [008] W - t\n- Notes: none-blocking warning\n- Status: failed\n\n  <!-- rotation note -->\n\n### BATCH 2026-11-09 rw-x\n').entries[0], '[008] W - t | Notes: none-blocking warning | Status: failed', 'free text after a blank line is not the field\'s');
  assert.equal(lifecycleSlice('## [009] W - t\n- Notes:   # fill in\n- Outcome: none\n\n  <!-- rotation note -->\n- Handoffs:\n\n  * a\n\n  * b\n    more on b\n\n  free text\n').entries[0], '[009] W - t | Handoffs: a; b; more on b', 'a list with blank lines between its items is whole; free text after a blank line is nobody\'s');
  assert.equal(lifecycleSlice(hand).entries[0], '[007] W - t | Notes: none of the checks ran; variance +80%; coach queued | Diverged-from: 005 - smaller scope | Round-trip: 2 | Handoffs: dev needs A; nested B');
  assert.equal(lifecycleSlice('Next NNN to assign: 7\n').counter, '7'); assert.deepEqual(lifecycleSlice('no entries here'), { counter: null, total: 0, entries: [] });
  assert.deepEqual(lastLines(DECISIONS), Array.from({ length: 20 }, (_, i) => `2026-11-${String(i + 6).padStart(2, '0')} decision ${i + 6}`), 'blank lines are not counted');
  const memory = memorySlice(MEMORY);
  assert.equal(memory.counters, '## Counters\n\n```yaml\nfeature_cycles_since_hardening: 3\n```\n\n**Counter rules:** kept.');
  assert.deepEqual([memory.total, memory.blocks], [3, ['## 2026-11-02 - cycle 002\n\n### State\n- second', '## 2026-11-03 - cycle 003\n\n### State\n- third']]);
  assert.deepEqual(memorySlice('# PM Memory\n'), { counters: null, total: 0, blocks: [] });
  assert.equal(indexOf(LESSONS), 'L01 | check the base tree first\nL02 | name the file'); assert.equal(indexOf('L01 | only lines\n'), null);
});

test('what the dashboard collected is printed as it is: the last batches, an unsettled one, escalations, and a list that could not be read', () => {
  const row = (n, tokens = 'derived') => ({ runId: `rw-${n}`, phase: 'committed', halt: null, tickets: 2, passed: 2, commits: 2, tokens: { state: tokens } });
  const todo = (id, kind) => ({ id, kind, title: `Title ${id}`, blocks: [{ ticket: 'T-1', step: 'exec' }, { note: 'next batch' }] });
  const collected = { collectedAt: '2026-11-24T18:00:00.000Z', project: { name: { value: 'Sample' }, mode: { value: 'router-worker · live' } }, history: [row(1), row(2), row(3), row(4, 'counting')],
    batch: { value: { runId: 'rw-4', delivery: { value: null, reason: 'no delivery recorded yet: rw-batch.mjs deliver' } } },
    attended: { value: { afterBatch: true, entries: Array.from({ length: 12 }, (_, i) => ({ number: String(i + 1), title: `W${i + 1}`, ticket: null, status: 'completed' })) } },
    escalations: { state: 'available', value: [todo('E1', 'escalation')] }, todos: { state: 'unavailable', value: null, reason: 'owner-todo.json is not readable: bad' } };
  const said = startDigest({ collected, files: { missing: [], lifecycle: null, decisions: 'one\n', memory: '# PM Memory\n\nnotes\n', lessons: 'L01 | x\n' } });
  assert.match(said, /## Batches \(4 on record, the last 3 shown\)\nrw-2: committed, 2 of 2 ticket\(s\) passed, 2 commit\(s\), settled\nrw-3: .*\nrw-4: committed, 2 of 2 ticket\(s\) passed, 2 commit\(s\), not settled\ndelivery of rw-4: no delivery recorded yet: rw-batch\.mjs deliver\n/);
  assert.match(said, /## Attended work since the last batch \(12, the last 10 shown\)\n\[3\] W3 \| no ticket \| completed\n/); assert.doesNotMatch(said, /\[2\] W2/);
  assert.match(said, /## Owner to-dos and escalations open \(1\+\)\nnot read: owner-todo\.json is not readable: bad\nE1 escalation: Title E1 \(blocks: T-1 exec; next batch\)\n/);
  assert.match(said, /## pm-decisions\.md \(4 bytes, 2 lines\): the last 1 lines that are not blank\none\n/);
  assert.match(said, /no "## Counters" block found\n\nno dated block found: a block starts with "## YYYY-MM-DD"\n/); assert.match(said, /no "## Index" section found/);
  assert.doesNotMatch(said, /undefined|\[object Object\]/);
  // A log with no batch header: every entry would be attended work, and the lifecycle slice already shows the last of it.
  assert.doesNotMatch(startDigest({ collected: { ...collected, attended: { value: { afterBatch: false, entries: collected.attended.value.entries } } }, files: { missing: [], lifecycle: null, decisions: null, memory: null, lessons: null } }), /Attended work/);
});

test('CLI: prints the batches, open owner to-dos and the slices of each log, and reads nothing whole', t => {
  const inst = mkdtempSync(join(tmpdir(), 'pm-start-')); t.after(() => rmSync(inst, { recursive: true, force: true }));
  cpSync(FIXTURE, inst, { recursive: true });
  const run = (...argv) => spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8' });
  assert.equal(run().status, 1); assert.equal(run('--instance', inst, 'extra').status, 1);
  for (const bad of [join(inst, 'absent'), join(inst, 'profiles/team-mode.json')]) { const refused = run('--instance', bad); assert.deepEqual([refused.status, refused.stdout], [2, '']); assert.match(refused.stderr, /^pm-start: not a folder: /); }
  const bare = run('--instance', inst);
  assert.equal(bare.status, 0, bare.stderr);
  assert.match(bare.stdout, /^# Start state: Sample Project \(router-worker · live\), /);
  assert.match(bare.stdout, /## Missing files \(bootstrap incomplete\)\nagents\/lifecycle\.md\npm-decisions\.md\nmemory\/pm\.md\nagents\/lessons\.md\n/);
  assert.match(bare.stdout, /## Batches \(1 on record, the last 1 shown\)\nrw-3c9e1a42-L101-n2k8q4vz: archived, halted \(failure-policy halt at iter 1\), 0 of 1 ticket\(s\) passed, 0 commit\(s\), settled\ndelivery of rw-3c9e1a42-L101-n2k8q4vz: \S/);
  assert.doesNotMatch(bare.stdout, /Attended work/);

  for (const dir of ['agents', 'memory']) mkdirSync(join(inst, dir), { recursive: true });
  // Entries 9 and 10 are the batch's own, written by the engine under its header; 11 and 12 are attended work since.
  writeFileSync(join(inst, 'agents/lifecycle.md'), `# Agent Lifecycle Log\n\nNext NNN to assign: **013**\n\n${entries(1, 8)}\n### BATCH 2026-11-09 rw-3c9e1a42-L101-n2k8q4vz N=2\n## [009] Worker (exec) - T-9 completed\n## [010] Worker (check) - T-9 completed\n\n${entries(11, 12)}`);
  writeFileSync(join(inst, 'pm-decisions.md'), DECISIONS.replaceAll('\n', '\r\n')); writeFileSync(join(inst, 'memory/pm.md'), MEMORY); writeFileSync(join(inst, 'agents/lessons.md'), LESSONS);
  const todo = (...argv) => spawnSync(process.execPath, [TODO, ...argv, '--instance', inst], { encoding: 'utf8', input: JSON.stringify({ kind: 'environment', title: `To-do ${argv.length}`, why: 'needed', blocks: [{ ticket: 'T-1', step: 'exec' }, { note: 'next batch' }], steps: [{ text: 'Do it.' }], message: 'm' }) });
  assert.equal(todo('add').status, 0); assert.equal(todo('add').status, 0); assert.equal(todo('done', '1').status, 0);
  const full = run('--instance', inst);
  assert.equal(full.status, 0, full.stderr); assert.doesNotMatch(full.stdout, /Missing files|\r/);
  assert.match(full.stdout, /## Owner to-dos and escalations open \(1\)\n2 environment: To-do 1 \(blocks: T-1 exec; next batch\)\n\n/);
  assert.match(full.stdout, /## Attended work since the last batch \(2\)\n\[011\] Worker \(exec\) - 2026-11-03T10:00:00Z \| T-11 \| failed\n\[012\] /);
  assert.match(full.stdout, /## agents\/lifecycle\.md \(\d+ bytes, \d+ lines\): next entry 013, the last 10 of 12 entries\n\[003\] /);
  assert.match(full.stdout, /\n\[009\] Worker \(exec\) - T-9 completed\n\[010\] Worker \(check\) - T-9 completed\n\[011\] .* \| Status: failed \| /);
  assert.doesNotMatch(full.stdout, /\n\[002\] Worker \(exec\) - \S+ \| Ticket/); assert.doesNotMatch(full.stdout, /brief of|per roster|harness-measured/);
  assert.match(full.stdout, /## pm-decisions\.md \(\d+ bytes, \d+ lines\): the last 20 lines that are not blank\n2026-11-06 decision 6\n/); assert.doesNotMatch(full.stdout, /decision 5\n/);
  assert.match(full.stdout, /## memory\/pm\.md \(\d+ bytes, \d+ lines\): counters and the last 2 of 3 dated blocks\n## Counters\n/);
  assert.match(full.stdout, /- second\n## 2026-11-03 - cycle 003/); assert.doesNotMatch(full.stdout, /cycle 001/);
  assert.match(full.stdout, /## agents\/lessons\.md \(\d+ bytes, \d+ lines\): the index\nL01 \| check the base tree first\nL02 \| name the file\n/); assert.doesNotMatch(full.stdout, /How to read it/);

  const record = JSON.parse(readFileSync(join(inst, 'owner-todo.json'), 'utf8')), [first, second] = record.items;
  const open = items => { writeFileSync(join(inst, 'owner-todo.json'), JSON.stringify({ ...record, items })); return /## Owner to-dos and escalations open [^]*?\n\n/.exec(run('--instance', inst).stdout)[0]; };
  const bad = { ...second, id: 9, origin: 'x' }, notRead = i => `not read: owner-todo\\.json items\\[${i}\\]: the to-do has an unknown key: origin .*\\n`;
  assert.match(open([bad, second, { ...second, id: 3 }]), new RegExp(`open \\(2\\+\\)\n${notRead(0)}2 environment: .*\n3 environment: `));
  assert.match(open([bad]), new RegExp(`open \\(\\?\\)\n${notRead(0)}\n$`));
  assert.match(open(Array.from({ length: 7 }, (_, i) => ({ ...bad, id: i + 1 }))), new RegExp(`open \\(\\?\\)\n${[0, 1, 2, 3, 4].map(notRead).join('')}not read: and 2 more\n\n$`));
  assert.match(open([{ ...bad, [`a\n## b${'x'.repeat(50000)}`]: 1, origin: undefined }]), /open \(\?\)\nnot read: .{1,200}\n\n$/, 'a key of the file writes no line of its own');
  // An item left out may be closed: the count stays a lower bound next to an open escalation.
  mkdirSync(join(inst, 'reviews'), { recursive: true });
  writeFileSync(join(inst, 'reviews/escalations.jsonl'), `${JSON.stringify(ESCALATION)}\n`);
  assert.match(open([{ ...first, origin: 'x' }]), new RegExp(`open \\(1\\+\\)\n${notRead(0)}E1 escalation: `));
  rmSync(join(inst, 'reviews/escalations.jsonl'));

  // What cannot be read is one line and exit 2, never a stack.
  writeFileSync(join(inst, 'owner-todo.json'), '{"schemaVersion":2}');
  assert.match(run('--instance', inst).stdout, /## Owner to-dos and escalations open \(\?\)\nnot read: owner-todo\.json is not readable: /);
  rmSync(join(inst, 'pm-decisions.md')); mkdirSync(join(inst, 'pm-decisions.md'));
  const unread = run('--instance', inst); assert.deepEqual([unread.status, unread.stdout], [2, '']); assert.match(unread.stderr, /^pm-start: pm-decisions\.md cannot be read: .*\n$/);
  rmSync(join(inst, 'pm-decisions.md'), { recursive: true }); writeFileSync(join(inst, 'profiles/team-mode.json'), '{bad');
  const broken = run('--instance', inst); assert.deepEqual([broken.status, broken.stdout], [2, '']); assert.match(broken.stderr, /^pm-start: the records of the instance cannot be read: .*\n$/);
});

test('CLI: refuses an instance with a batch the dashboard could only show as unavailable, and takes one without a team mode file', t => {
  const inst = mkdtempSync(join(tmpdir(), 'pm-start-')); t.after(() => rmSync(inst, { recursive: true, force: true }));
  cpSync(FIXTURE, inst, { recursive: true });
  const run = () => spawnSync(process.execPath, [SCRIPT, '--instance', inst], { encoding: 'utf8' });
  const after = join(inst, 'batches/rw-3c9e1a42-L101-n2k8q4vz/after.json'), kept = readFileSync(after, 'utf8');
  writeFileSync(after, JSON.stringify({ ...JSON.parse(kept), tickets: {} })); rmSync(join(inst, 'batches/rw-3c9e1a42-L101-n2k8q4vz/settlement.json'), { force: true });
  const refused = run(); assert.deepEqual([refused.status, refused.stdout], [2, '']); assert.match(refused.stderr, /^pm-start: the records of the instance cannot be read: batches\/rw-3c9e1a42-L101-n2k8q4vz: /);
  cpSync(FIXTURE, inst, { recursive: true }); rmSync(join(inst, 'profiles/team-mode.json'));
  const noTeam = run(); assert.equal(noTeam.status, 0); assert.match(noTeam.stdout, /^# Start state: .* \(no Router\/Worker team installed\), /);
});

test('CLI: lists the helper hand-backs that are not read, by id, date and size, and nothing of their text', t => {
  const inst = mkdtempSync(join(tmpdir(), 'pm-start-')); t.after(() => rmSync(inst, { recursive: true, force: true }));
  cpSync(FIXTURE, inst, { recursive: true });
  const run = () => spawnSync(process.execPath, [SCRIPT, '--instance', inst], { encoding: 'utf8' });
  const helper = (input, ...argv) => spawnSync(process.execPath, [HELPER, '--instance', inst, ...argv], { encoding: 'utf8', input });
  const handBack = text => helper(text, '--handback').stdout.trim().split(' ').at(-1);
  assert.doesNotMatch(run().stdout, /hand-back/, 'no hand-back, no section');
  const read = handBack('Settled long ago.\n'), text = '\n\n  SENTINEL one\rSENTINEL two \u001b[31mSENTINEL three\r\nSENTINEL four\n', open = handBack(text), long = handBack('y'.repeat(4000));
  assert.equal(helper('', '--read-handback', read).status, 0);
  writeFileSync(join(inst, 'helper-handbacks/.DS_Store'), 'x'); writeFileSync(join(inst, 'elsewhere.md'), 'SENTINEL elsewhere');
  symlinkSync(join(inst, 'elsewhere.md'), join(inst, 'helper-handbacks/abcdef.md')); symlinkSync(join(inst, 'absent.md'), join(inst, 'helper-handbacks/fedcba.md')); mkdirSync(join(inst, 'helper-handbacks/aaaaaa.md'));
  const said = run(); assert.equal(said.status, 0, said.stderr);
  assert.match(said.stdout, /## Helper hand-backs not read \(2\)\nThe PM reads each one now with helper\.mjs --read-handback <id> and acts on it \(agents\/pm\.md, "Helper Session"\)\.\n/);
  for (const [id, bytes] of [[open, Buffer.byteLength(text)], [long, 4000]]) assert.match(said.stdout, new RegExp(`\n${id} \\d{4}-\\d{2}-\\d{2}, ${bytes} bytes\n`));
  assert.doesNotMatch(said.stdout, /SENTINEL|yyy|[\r\u001b]|Settled long ago|DS_Store/); assert.doesNotMatch(said.stdout, /abcdef|fedcba|aaaaaa/, 'a link and a folder are no hand-backs');
  for (const id of [open, long]) assert.equal(helper('', '--read-handback', id).status, 0);
  assert.doesNotMatch(run().stdout, /hand-back/, 'all read, no section');
  rmSync(join(inst, 'helper-handbacks'), { recursive: true }); mkdirSync(join(inst, 'other')); symlinkSync(join(inst, 'other'), join(inst, 'helper-handbacks'));
  const linked = run(); assert.deepEqual([linked.status, linked.stdout], [2, '']); assert.match(linked.stderr, /^pm-start: helper-handbacks cannot be read: .* is a symbolic link, which is not followed\n$/);
  rmSync(join(inst, 'helper-handbacks')); writeFileSync(join(inst, 'helper-handbacks'), 'not a folder');
  const unread = run(); assert.deepEqual([unread.status, unread.stdout], [2, '']); assert.match(unread.stderr, /^pm-start: helper-handbacks cannot be read: .*\n$/);
});
