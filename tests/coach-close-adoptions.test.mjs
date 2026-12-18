// The close of a Coach dispatch carries what was adopted, and the kit writes it to the findings register (docs/findings.md,
// "Adopted at the Coach's close"). Synthetic teams only: ids, names and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFindings } from '../src/findings/store.mjs';
import { archived, writeArchive } from './fixtures/router-worker/archive.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/lifecycle-entry.mjs', import.meta.url));
const LEDGER = `# Agent Lifecycle Log

## Counter

Next NNN to assign: **041**

---

<!-- Entries below. -->
`;
const REGISTER = { schemaVersion: 1, items: [{ id: 'F-001', recordedAt: '2026-12-01T09:00:00.000Z', title: 'The board shows a closed ticket as running', foundBy: 'owner',
  firstSeen: { kind: 'owner-report', ref: '2026-12-01' }, detection: { signal: 'review-rate' }, adoptions: [] }] };
const ADOPTED = { finding: 'F-001', change: 'lesson L-12 in agents/lessons.md', signal: 'review-rate' };

function team(t) {
  const root = mkdtempSync(join(tmpdir(), 'coach-close-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'agents'));
  writeFileSync(join(root, 'agents/lifecycle.md'), LEDGER);
  writeFileSync(join(root, 'findings.json'), JSON.stringify(REGISTER, null, 2) + '\n');
  return root;
}
const cli = (...argv) => spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8' });
const open = (root, role = 'coach', name = 'Coach') => {
  const run = cli('open', '--instance', root, '--role', role, '--name', name, '--brief', 'drain the coaching queue', '--method', 'none', '--estimate', '40000', '--sub-decisions', '2');
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout).entry;
};
const close = (root, n, ...extra) => cli('close', '--instance', root, '--entry', n, '--status', 'completed', '--tokens', '50000', '--outcome', 'two lessons', '--progress', 'yes', ...extra);
const ledgerOf = root => readFileSync(join(root, 'agents/lifecycle.md'), 'utf8');
const adoptionsOf = root => readFindings(root).items.find(item => item.id === 'F-001').adoptions;

test('a Coach close with adoptions writes each to the register, against the last batch settled, and names them in the entry', t => {
  const root = team(t), n = open(root);
  writeArchive(root, [archived({ runId: 'rw-0001', openedAt: '2026-12-01T08:00:00.000Z' }), archived({ runId: 'rw-0002', openedAt: '2026-12-02T08:00:00.000Z' })]);
  const run = close(root, n, '--adoption', JSON.stringify(ADOPTED));
  assert.equal(run.status, 0, run.stderr);
  const [adoption, ...rest] = adoptionsOf(root);
  assert.deepEqual(rest, []);
  assert.deepEqual({ ...adoption, at: 'T' }, { id: 'A-001', at: 'T', change: ADOPTED.change, signal: ADOPTED.signal, run: 'rw-0002' });
  assert.match(ledgerOf(root), /- Adoptions:\n {4}- A-001 on F-001: lesson L-12 in agents\/lessons\.md \(signal review-rate\)/);
  assert.deepEqual(JSON.parse(run.stdout).adoptions, ['A-001']);
});

test('a Coach close with "none" and a reason writes nothing to the register and closes', t => {
  const root = team(t), n = open(root);
  const before = readFileSync(join(root, 'findings.json'), 'utf8');
  const run = close(root, n, '--no-adoption', 'every signal is in bounds');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(join(root, 'findings.json'), 'utf8'), before);
  assert.match(ledgerOf(root), /- Status: completed[\s\S]*- Adoptions: none, every signal is in bounds/);
});

test('a Coach close with neither is refused, nothing written, with a message that shows both forms', t => {
  const root = team(t), n = open(root), before = ledgerOf(root);
  const run = close(root, n);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /--adoption '\{\\"finding\\":\\"F-001\\".*--no-adoption \\"<reason>\\"/);
  assert.equal(ledgerOf(root), before);
  assert.match(close(root, n, '--adoption', JSON.stringify(ADOPTED), '--no-adoption', 'nothing').stderr, /either .*--adoption.* or --no-adoption/);
  assert.match(close(root, n, '--adoption', JSON.stringify({ ...ADOPTED, finding: 'F-009' })).stderr, /no finding F-009/);
  assert.match(close(root, n, '--adoption', '{"finding": "F-001"}').stderr, /--adoption/);
  assert.deepEqual(adoptionsOf(root), [], 'a refused close adopts nothing');
  assert.equal(ledgerOf(root), before);
});

test('a Coach close given twice adds the adoption once', t => {
  const root = team(t), n = open(root);
  assert.equal(close(root, n, '--adoption', JSON.stringify(ADOPTED)).status, 0);
  // A close that stopped after the register was written and before the ledger: the same close again.
  writeFileSync(join(root, 'agents/lifecycle.md'), ledgerOf(root).replace(/- Status: completed[\s\S]*$/, '- Status: spawned\n'));
  const again = close(root, n, '--adoption', JSON.stringify(ADOPTED));
  assert.equal(again.status, 0, again.stderr);
  assert.equal(adoptionsOf(root).length, 1);
  assert.match(close(root, n, '--adoption', JSON.stringify(ADOPTED)).stderr, /already closed/);
  assert.equal(adoptionsOf(root).length, 1);
});

test('a close of any other role takes no adoption and needs none', t => {
  const root = team(t), n = open(root, 'security', 'Security');
  assert.match(close(root, n, '--no-adoption', 'none').stderr, /only a Coach dispatch/);
  assert.equal(close(root, n).status, 0);
});

test('a dispatch opened with the role in another case is a Coach dispatch at its close', t => {
  for (const role of ['Coach', 'COACH']) {
    const root = team(t), n = open(root, role);
    const bare = close(root, n);
    assert.equal(bare.status, 2, role);
    assert.match(bare.stderr, /is a Coach dispatch/, role);
    assert.equal(close(root, n, '--adoption', JSON.stringify(ADOPTED)).status, 0, role);
    assert.equal(adoptionsOf(root).length, 1, role);
  }
});
