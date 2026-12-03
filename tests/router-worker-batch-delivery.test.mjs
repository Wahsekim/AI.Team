// What happens to a batch's commits after settle (push, pipeline, merge) is recorded by deliver, and before waits for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, refusal, runBatch, batchOf, edits, checker } from './fixtures/router-worker/review.mjs';

// A team whose product has a remote, a bare repository standing for the forge, with main as its default branch.
function remoted(t) {
  const f = live(t), remote = join(f.base, 'forge.git');
  git(f.base, 'init', '-q', '--bare', remote);
  git(f.product, 'remote', 'add', 'origin', remote); git(f.product, 'push', '-q', 'origin', 'work:main'); git(f.product, 'remote', 'set-head', 'origin', 'main');
  return { ...f, deliver: (runId, state, extra = {}) => recordDelivery({ ...f.common, runId, state, ...extra }), next: () => f.before(batchOf(ticket('US-02', ['src/list/b.js']))) };
}
// One batch run, committed and settled, as the PM leaves it before delivering it.
async function settled(f, agents) {
  const { open } = await runBatch(f, [ticket('US-01', ['src/list/a.js'])], edits(['src/list/a.js']), {}, agents);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  return open.runId;
}
const lines = (f, runId) => readFileSync(join(f.root, 'batches', runId, 'delivery.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));

test('a committed batch blocks the next before until deliver records it merged; pushed and merged are checked against the remote refs', async t => {
  const f = remoted(t), runId = await settled(f);
  const blocked = refusal(await f.next());
  assert.equal(blocked?.code, 'PREVIOUS_BATCH_UNDELIVERED', JSON.stringify(blocked));
  assert.match(blocked.reason, new RegExp(`Batch ${runId} committed 1 commit\\(s\\) and has no final delivery state \\(last: none recorded\\)`));
  assert.match(blocked.reason, /rw-batch\.mjs deliver --instance <instance-root> --run \S+ --state merged/);
  assert.match(blocked.reason, /--state abandoned --note/);

  assert.match(refusal(f.deliver(runId, 'pushed', { ref: 'origin/work' }))?.reason ?? '', /origin\/work is not a remote-tracking branch of the product/, 'nothing was pushed yet');
  git(f.product, 'push', '-q', 'origin', 'work');
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'deliver', '--instance', f.root, '--run', runId, '--state', 'pushed', '--ref', 'origin/work'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const pushed = JSON.parse(cli.stdout);
  assert.equal(pushed.state, 'pushed'); assert.equal(pushed.evidence.verified, true);
  assert.equal(pushed.evidence.remoteRef, 'refs/remotes/origin/work'); assert.equal(pushed.evidence.tip, git(f.product, 'rev-parse', 'origin/work').trim());
  assert.match(refusal(await f.next())?.reason ?? '', /no final delivery state \(last: pushed on origin\/work/);

  const failed = f.deliver(runId, 'pipeline-failed', { ref: '!7', note: 'the lint stage fails' });
  assert.equal(failed.errors, undefined, JSON.stringify(failed.errors));
  assert.equal(failed.evidence.verified, false); assert.match(failed.evidence.by, /the PM's statement/);

  assert.match(refusal(f.deliver(runId, 'merged', { ref: '!7' }))?.reason ?? '', /not all on the default branch of a remote/, 'not merged yet');
  git(f.product, 'push', '-q', 'origin', 'work:main');
  const merged = f.deliver(runId, 'merged', { ref: '!7' });
  assert.equal(merged.errors, undefined, JSON.stringify(merged.errors));
  assert.equal(merged.evidence.remoteRef, 'refs/remotes/origin/main');
  assert.deepEqual(lines(f, runId).map(line => line.state), ['pushed', 'pipeline-failed', 'merged']);
  assert.ok(lines(f, runId).every(({ digest: sealed, ...body }) => sealed === digest(body)), 'each line is sealed');
  assert.match(f.ledger(), new RegExp(`BATCH ${runId} DELIVERY merged \\(!7\\): verified, its 1 commit\\(s\\) are on refs/remotes/origin/main`));
  assert.match(refusal(f.deliver(runId, 'abandoned', { note: 'too late' }))?.reason ?? '', /already has its final delivery state \(merged\)/);

  const opened = await f.next();
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
});

test('a batch recorded abandoned, with a note, no longer blocks', async t => {
  const f = remoted(t), runId = await settled(f);
  assert.match(refusal(f.deliver(runId, 'abandoned'))?.reason ?? '', /abandoned is recorded with --note/);
  assert.equal(f.deliver(runId, 'abandoned', { note: 'replaced by a later batch' }).errors, undefined);
  assert.equal((await f.next()).errors, undefined);
});

test('a batch that committed nothing needs no delivery', async t => {
  const f = remoted(t), runId = await settled(f, checker(1));
  assert.match(refusal(f.deliver(runId, 'abandoned', { note: 'x' }))?.reason ?? '', /committed nothing; it needs no delivery/);
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-qfd');
  assert.equal((await f.next()).errors, undefined);
});

test('a batch settled before the kit recorded delivery does not block', async t => {
  const f = remoted(t), runId = await settled(f), path = join(f.root, 'batches', runId, 'settlement.json');
  const { digest: _, delivery, ...body } = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(delivery, 'a settlement made now records delivery');
  writeFileSync(path, JSON.stringify({ ...body, digest: digest(body) }, null, 2) + '\n');
  assert.equal((await f.next()).errors, undefined);
});

test('a product with no remote has nothing to deliver to', async t => {
  const f = live(t);
  const { open } = await runBatch(f, [ticket('US-01', ['src/list/a.js'])], edits(['src/list/a.js']));
  assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  assert.equal((await f.before(batchOf(ticket('US-02', ['src/list/b.js'])))).errors, undefined);
});
