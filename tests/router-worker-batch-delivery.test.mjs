// What happens to a batch's commits after settle (push, pipeline, merge) is recorded by deliver, and before waits for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { recordDelivery, deliveryOf } from '../src/router-worker/batch-deliver.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, refusal, runBatch, batchOf, edits, checker, codeReviewed } from './fixtures/router-worker/review.mjs';

// A team whose product has a remote, a bare repository standing for the forge, with main as its default branch.
function remoted(t) {
  const f = live(t), remote = join(f.base, 'forge.git');
  git(f.base, 'init', '-q', '--bare', remote);
  git(f.product, 'remote', 'add', 'origin', remote); git(f.product, 'push', '-q', 'origin', 'work:main'); git(f.product, 'remote', 'set-head', 'origin', 'main');
  return { ...f, deliver: (runId, state, extra = {}) => recordDelivery({ ...f.common, runId, state, ...extra }), next: () => f.before(batchOf(ticket('US-02', ['src/list/b.js']))) };
}
// One batch run, committed and settled, as the PM leaves it before delivering it.
async function settled(f, agents, tickets = [ticket('US-01', ['src/list/a.js'])], files = edits(tickets.flatMap(entry => entry.paths))) {
  const { open, after } = await runBatch(f, tickets, files, {}, agents);
  if (after.commits.length) codeReviewed(f);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  return open.runId;
}
// A clone of the forge standing for the forge's own merge of the pushed work onto main; `merge` runs in it, then the product fetches.
function forgeMerge(f, merge) {
  git(f.product, 'push', '-q', 'origin', 'work');
  const forge = join(f.base, `forge-${Math.random().toString(36).slice(2)}`);
  git(f.base, 'clone', '-q', join(f.base, 'forge.git'), forge); git(forge, 'checkout', '-q', 'main');
  merge(forge); git(forge, 'push', '-q', 'origin', 'main'); git(f.product, 'fetch', '-q', 'origin');
  return git(f.product, 'rev-parse', 'origin/main').trim();
}
const unrelated = (forge, name) => { writeFileSync(join(forge, name), `${name}\n`); git(forge, 'add', name); git(forge, 'commit', '-q', '-m', `forge: ${name}`); };
const lines = (f, runId) => readFileSync(join(f.root, 'batches', runId, 'delivery.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));

test('pushed is recorded on a branch whose name holds a ticket mark such as #12', async t => {
  const f = remoted(t), runId = await settled(f), branch = 'feat/T#12-labels';
  git(f.product, 'push', '-q', 'origin', `work:refs/heads/${branch}`);
  const pushed = f.deliver(runId, 'pushed', { ref: `origin/${branch}` });
  assert.equal(pushed.errors, undefined, JSON.stringify(pushed.errors));
  assert.deepEqual([pushed.state, pushed.evidence.verified, pushed.evidence.remoteRef], ['pushed', true, `refs/remotes/origin/${branch}`]);
  for (const ref of ['origin/a b', 'origin/a..b', 'origin/-x', '#/x']) assert.match(refusal(f.deliver(runId, 'pushed', { ref }))?.reason ?? '', /is not a remote-tracking branch of the product/, ref);
});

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

  assert.match(refusal(f.deliver(runId, 'merged', { ref: '!7' }))?.reason ?? '', /not on refs\/remotes\/origin\/main: not by ancestry, not as the same patches/, 'not merged yet');
  git(f.product, 'push', '-q', 'origin', 'work:main');
  const merged = f.deliver(runId, 'merged', { ref: '!7' });
  assert.equal(merged.errors, undefined, JSON.stringify(merged.errors));
  assert.equal(merged.evidence.remoteRef, 'refs/remotes/origin/main'); assert.equal(merged.evidence.method, 'ancestry');
  assert.deepEqual(lines(f, runId).map(line => line.state), ['pushed', 'pipeline-failed', 'merged']);
  assert.ok(lines(f, runId).every(({ digest: sealed, ...body }) => sealed === digest(body)), 'each line is sealed');
  assert.match(f.ledger(), new RegExp(`BATCH ${runId} DELIVERY merged \\(!7\\): verified \\(ancestry\\), its 1 commit\\(s\\) are on refs/remotes/origin/main`));
  assert.match(refusal(f.deliver(runId, 'abandoned', { note: 'too late' }))?.reason ?? '', /already has its final delivery state \(merged\)/);

  const opened = await f.next();
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
});

test('a batch recorded abandoned, with a note, no longer blocks', async t => {
  const f = remoted(t), runId = await settled(f);
  assert.equal(refusal(await f.next())?.code, 'PREVIOUS_BATCH_UNDELIVERED', 'it blocks before it is abandoned');
  assert.match(refusal(f.deliver(runId, 'abandoned'))?.reason ?? '', /abandoned is recorded with --note/);
  assert.equal(f.deliver(runId, 'abandoned', { note: 'replaced by a later batch' }).errors, undefined);
  assert.equal((await f.next()).errors, undefined);
});

test('a rebase merge is verified as the same patches, a squash merge by its patch id', async t => {
  const f = remoted(t), runId = await settled(f, undefined, [ticket('US-01', ['src/list/a.js']), ticket('US-03', ['src/list/c.js'])]);
  const shas = JSON.parse(readFileSync(join(f.root, 'batches', runId, 'commit.json'), 'utf8')).commits.map(commit => commit.sha);
  assert.equal(shas.length, 2);
  const tip = forgeMerge(f, forge => { unrelated(forge, 'NOTES.md'); git(forge, 'cherry-pick', `${shas[0]}^..${shas[1]}`); });
  const rebased = f.deliver(runId, 'merged', { ref: '!7' });
  assert.equal(rebased.errors, undefined, JSON.stringify(rebased.errors));
  assert.deepEqual({ ...rebased.evidence }, { verified: true, method: 'cherry', matched: shas, remoteRef: 'refs/remotes/origin/main', tip });

  const g = remoted(t), squashedRun = await settled(g, undefined, [ticket('US-01', ['src/list/a.js']), ticket('US-03', ['src/list/c.js'])]);
  const squash = forgeMerge(g, forge => { git(forge, 'merge', '-q', '--squash', 'origin/work'); git(forge, 'commit', '-q', '-m', 'squashed'); unrelated(forge, 'NOTES.md'); });
  const squashed = g.deliver(squashedRun, 'merged', { ref: '!8' });
  assert.equal(squashed.errors, undefined, JSON.stringify(squashed.errors));
  assert.equal(squashed.evidence.method, 'squash-patch-id'); assert.deepEqual(squashed.evidence.matched, [git(g.product, 'rev-parse', `${squash}^`).trim()]);
  assert.match(g.ledger(), new RegExp(`BATCH ${squashedRun} DELIVERY merged \\(!8\\): verified \\(squash-patch-id\\)`));
  assert.equal((await g.next()).errors, undefined);
});

// The batch's two commits, made again on the forge with a.js differing only by a space inside its line: as two commits, or squashed into one.
const tickets = [ticket('US-01', ['src/list/a.js']), ticket('US-03', ['src/list/c.js'])], respaced = { 'src/list/a.js': '//src/list/a.js\n' }, same = edits(['src/list/c.js']);
const write = (forge, files, message) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(forge, path)), { recursive: true }); writeFileSync(join(forge, path), text); git(forge, 'add', path); } git(forge, 'commit', '-q', '-m', message); };
for (const [shape, merge] of [['rebased', forge => { write(forge, respaced, 'a'); write(forge, same, 'c'); }], ['squashed', forge => write(forge, { ...respaced, ...same }, 'squashed')]]) {
  test(`a change on the remote that differs from the batch only by whitespace inside a line is not the batch (${shape})`, async t => {
    const f = remoted(t), runId = await settled(f, undefined, tickets);
    forgeMerge(f, merge);
    assert.match(refusal(f.deliver(runId, 'merged', { ref: '!7' }))?.reason ?? '', /recorded as your statement with --ref <merge request> --note/);
    assert.equal(refusal(await f.next())?.code, 'PREVIOUS_BATCH_UNDELIVERED');
  });
}

test('a textconv driver of the product does not make different content the same patch', async t => {
  const f = remoted(t);
  git(f.product, 'config', 'diff.head.textconv', 'head -c 2'); mkdirSync(join(f.product, '.git/info'), { recursive: true }); writeFileSync(join(f.product, '.git/info/attributes'), '*.js diff=head\n');
  const runId = await settled(f);
  forgeMerge(f, forge => write(forge, { 'src/list/a.js': '// other content\n' }, 'a'));
  assert.match(refusal(f.deliver(runId, 'merged', { ref: '!7' }))?.reason ?? '', /recorded as your statement with --ref <merge request> --note/);
});

test('a merge the kit cannot match is recorded as the PM\'s statement, with --ref and --note; --ref names a non-default target', async t => {
  const f = remoted(t), runId = await settled(f);
  forgeMerge(f, forge => unrelated(forge, 'OTHER.md'));
  assert.match(refusal(f.deliver(runId, 'merged', { ref: '!7' }))?.reason ?? '', /recorded as your statement with --ref <merge request> --note/);
  const stated = f.deliver(runId, 'merged', { ref: '!7', note: 'conflicts resolved in the merge request' });
  assert.equal(stated.errors, undefined, JSON.stringify(stated.errors));
  assert.equal(stated.evidence.verified, false); assert.deepEqual(stated.evidence.searched, ['refs/remotes/origin/main']);
  assert.match(f.ledger(), new RegExp(`BATCH ${runId} DELIVERY merged \\(!7\\): the PM's statement; the kit found the batch's commits on none of refs/remotes/origin/main; conflicts resolved`));
  assert.match(refusal(f.deliver(runId, 'abandoned', { note: 'x' }))?.reason ?? '', /already has its final delivery state \(merged\)/, 'still final');

  const g = remoted(t), developRun = await settled(g);
  assert.match(refusal(g.deliver(developRun, 'merged', { ref: 'origin/develop' }))?.reason ?? '', /origin\/develop is not a remote-tracking branch/);
  git(g.product, 'push', '-q', 'origin', 'work:develop'); git(g.product, 'fetch', '-q', 'origin');
  const develop = g.deliver(developRun, 'merged', { ref: 'origin/develop' });
  assert.equal(develop.errors, undefined, JSON.stringify(develop.errors));
  assert.equal(develop.evidence.remoteRef, 'refs/remotes/origin/develop'); assert.equal(develop.evidence.method, 'ancestry');
});

test('whether delivery is needed is decided at settle: removing the remote later does not lift it', async t => {
  const f = remoted(t), runId = await settled(f);
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'batches', runId, 'settlement.json'), 'utf8')).delivery.remotes, ['origin']);
  git(f.product, 'remote', 'remove', 'origin');
  assert.equal(refusal(await f.next())?.code, 'PREVIOUS_BATCH_UNDELIVERED');
});

test('a batch that committed nothing needs no delivery', async t => {
  const f = remoted(t), runId = await settled(f, checker(1));
  assert.match(refusal(f.deliver(runId, 'abandoned', { note: 'x' }))?.reason ?? '', /committed nothing; it needs no delivery/);
  assert.match(refusal(f.deliver(runId, 'abandoned'))?.reason ?? '', /committed nothing; it needs no delivery/, 'said before a note is asked for');
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-qfd');
  assert.equal((await f.next()).errors, undefined);
});

test('the deliver command exits 2 on a refusal, records nothing, and says what follows a batch that committed nothing', async t => {
  const f = remoted(t), runId = await settled(f, checker(1)), ledger = f.ledger();
  const deliver = (...argv) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'deliver', '--instance', f.root, ...argv], { encoding: 'utf8' });
  const refusals = [['--run', runId, '--state', 'abandoned', '--note', 'x'], ['--run', runId, '--state', 'abandoned'], ['--run', runId, '--state', 'shipped'], ['--run', 'run-unknown-01', '--state', 'merged']].map(argv => deliver(...argv));
  for (const run of refusals) assert.deepEqual([run.status, run.stdout, JSON.parse(run.stderr).errors[0].code], [2, '', 'DELIVERY_REFUSED']);
  assert.equal(f.ledger(), ledger); assert.deepEqual(deliveryOf(f.root, runId).lines, []);
  assert.match(JSON.parse(refusals[0].stderr).errors[0].reason, /committed nothing; it needs no delivery.*Record no state for it.*next batch does not wait for it/);
});

test('a batch settled before the kit recorded delivery does not block', async t => {
  const f = remoted(t), runId = await settled(f), path = join(f.root, 'batches', runId, 'settlement.json');
  const { digest: _, delivery, ...body } = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(delivery, 'a settlement made now records delivery');
  writeFileSync(path, JSON.stringify({ ...body, digest: digest(body) }, null, 2) + '\n');
  assert.equal((await f.next()).errors, undefined);
});

test('a product with no remote at settle has nothing to deliver to, even once a remote is added', async t => {
  const f = live(t);
  const { open } = await runBatch(f, [ticket('US-01', ['src/list/a.js'])], edits(['src/list/a.js']));
  codeReviewed(f);
  assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'batches', open.runId, 'settlement.json'), 'utf8')).delivery.remotes, []);
  git(f.base, 'init', '-q', '--bare', join(f.base, 'forge.git')); git(f.product, 'remote', 'add', 'origin', join(f.base, 'forge.git'));
  assert.equal((await f.before(batchOf(ticket('US-02', ['src/list/b.js'])))).errors, undefined);
});

test('without --ref, merged is checked on each remote\'s own default branch, not on a branch named like another remote\'s default', async t => {
  const f = remoted(t), mirror = join(f.base, 'mirror.git');
  git(f.base, 'init', '-q', '--bare', mirror);
  git(f.product, 'remote', 'add', 'mirror', mirror); git(f.product, 'push', '-q', 'mirror', 'work:integration'); git(f.product, 'remote', 'set-head', 'mirror', 'integration');
  const runId = await settled(f);
  git(f.product, 'push', '-q', 'origin', 'work:integration');
  const refused = refusal(f.deliver(runId, 'merged'));
  assert.equal(refused?.code, 'DELIVERY_REFUSED', JSON.stringify(refused));
  assert.match(refused.reason, /not on refs\/remotes\/mirror\/integration, refs\/remotes\/origin\/main:/);
  assert.equal(refusal(await f.next())?.code, 'PREVIOUS_BATCH_UNDELIVERED');
  git(f.product, 'push', '-q', 'origin', 'work:main');
  const merged = f.deliver(runId, 'merged');
  assert.equal(merged.errors, undefined, JSON.stringify(merged.errors));
  assert.equal(merged.evidence.remoteRef, 'refs/remotes/origin/main'); assert.equal(merged.evidence.method, 'ancestry');
  assert.equal((await f.next()).errors, undefined);
});

test('a remote with no HEAD is checked on its main and master', async t => {
  const f = remoted(t), runId = await settled(f);
  git(f.product, 'remote', 'set-head', 'origin', '--delete');
  assert.equal(git(f.product, 'for-each-ref', 'refs/remotes/origin/HEAD'), '');
  assert.equal(refusal(f.deliver(runId, 'merged'))?.code, 'DELIVERY_REFUSED', 'origin/main does not hold the batch');
  git(f.product, 'push', '-q', 'origin', 'work:master');
  const merged = f.deliver(runId, 'merged');
  assert.equal(merged.errors, undefined, JSON.stringify(merged.errors));
  assert.equal(merged.evidence.remoteRef, 'refs/remotes/origin/master'); assert.equal(merged.evidence.method, 'ancestry');
  assert.equal((await f.next()).errors, undefined);
});

test('a local init.defaultBranch does not make a remote branch of that name a merge target', async t => {
  const f = remoted(t), runId = await settled(f);
  git(f.product, 'config', 'init.defaultBranch', 'develop'); git(f.product, 'push', '-q', 'origin', 'work:develop');
  assert.equal(refusal(f.deliver(runId, 'merged'))?.code, 'DELIVERY_REFUSED');
  assert.equal(refusal(await f.next())?.code, 'PREVIOUS_BATCH_UNDELIVERED');
});

// cafe with a single-byte accent: e9 and e8 are both invalid UTF-8.
const city = byte => ({ 'src/list/city.txt': Buffer.from([0x63, 0x61, 0x66, byte, 0x0a]) }), cityTicket = [ticket('US-01', ['src/list/city.txt'])];
test('content that is not UTF-8 is compared as bytes: a different byte is not the batch, the same bytes rebased are', async t => {
  const f = remoted(t), runId = await settled(f, undefined, cityTicket, city(0xe9));
  forgeMerge(f, forge => write(forge, city(0xe8), 'city'));
  assert.match(refusal(f.deliver(runId, 'merged', { ref: '!7' }))?.reason ?? '', /recorded as your statement with --ref <merge request> --note/);
  assert.equal(refusal(await f.next())?.code, 'PREVIOUS_BATCH_UNDELIVERED');

  const g = remoted(t), rebasedRun = await settled(g, undefined, cityTicket, city(0xe9));
  const shas = JSON.parse(readFileSync(join(g.root, 'batches', rebasedRun, 'commit.json'), 'utf8')).commits.map(commit => commit.sha);
  const tip = forgeMerge(g, forge => { unrelated(forge, 'NOTES.md'); git(forge, 'cherry-pick', shas[0]); });
  const rebased = g.deliver(rebasedRun, 'merged', { ref: '!8' });
  assert.equal(rebased.errors, undefined, JSON.stringify(rebased.errors));
  assert.deepEqual({ ...rebased.evidence }, { verified: true, method: 'cherry', matched: shas, remoteRef: 'refs/remotes/origin/main', tip });
});

test('a remote HEAD that names a branch decides alone: main is not a merge target by its name', async t => {
  const f = remoted(t), runId = await settled(f);
  git(f.product, 'push', '-q', 'origin', 'refs/remotes/origin/main:refs/heads/develop'); git(f.product, 'remote', 'set-head', 'origin', 'develop');
  git(f.product, 'push', '-q', 'origin', 'work:main');
  assert.match(refusal(f.deliver(runId, 'merged'))?.reason ?? '', /not on refs\/remotes\/origin\/develop:/);
  const named = f.deliver(runId, 'merged', { ref: 'origin/main' });
  assert.equal(named.errors, undefined, JSON.stringify(named.errors));
  assert.equal(named.evidence.remoteRef, 'refs/remotes/origin/main');
});

test('a remote HEAD that names no branch of that remote is read as no HEAD', async t => {
  const f = remoted(t), runId = await settled(f);
  git(f.product, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/heads/work');
  assert.match(refusal(f.deliver(runId, 'merged'))?.reason ?? '', /not on refs\/remotes\/origin\/main:/, 'the local branch holds the batch, and is no merge target');
  assert.equal(refusal(await f.next())?.code, 'PREVIOUS_BATCH_UNDELIVERED');
  // The forge renamed its default branch: the old name is gone and HEAD still names it.
  git(f.product, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master');
  git(f.product, 'push', '-q', 'origin', 'work:main');
  const merged = f.deliver(runId, 'merged');
  assert.equal(merged.errors, undefined, JSON.stringify(merged.errors));
  assert.equal(merged.evidence.remoteRef, 'refs/remotes/origin/main');
  assert.equal((await f.next()).errors, undefined);
});

// Two sections with the same lines around enabled=: a change to one section has the same patch as the change to the other.
const settings = (section, limit = 4) => ['north', 'south'].map(name => [`[${name}]`, 'mode=auto', 'locale=en', `limit=${name === 'south' ? limit : 4}`, `enabled=${name === section ? 'yes' : 'no'}`, 'retries=2', 'interval=60', 'log=normal', ''].join('\n')).join('\n');
async function configured(t, files) {
  const f = remoted(t);
  write(f.product, { 'settings.ini': settings(null) }, 'base settings'); git(f.product, 'push', '-q', 'origin', 'work:main');
  const runId = await settled(f, undefined, Object.keys(files).map((path, i) => ticket(`US-0${i + 1}`, [path])), files);
  return { f, runId, shas: JSON.parse(readFileSync(join(f.root, 'batches', runId, 'commit.json'), 'utf8')).commits.map(commit => commit.sha) };
}
test('the same patch in the wrong section of a file is not the batch, rebased or squashed', async t => {
  const { f, runId } = await configured(t, { 'settings.ini': settings('north') });
  forgeMerge(f, forge => write(forge, { 'settings.ini': settings('south') }, 'south'));
  assert.match(refusal(f.deliver(runId, 'merged', { ref: '!7' }))?.reason ?? '', /recorded as your statement with --ref <merge request> --note/);
  assert.equal(refusal(await f.next())?.code, 'PREVIOUS_BATCH_UNDELIVERED');

  const { f: g, runId: squashedRun } = await configured(t, { 'settings.ini': settings('north'), 'src/list/c.js': '//src/list/c.js\n' });
  forgeMerge(g, forge => write(forge, { 'settings.ini': settings('south'), 'src/list/c.js': '//src/list/c.js\n' }, 'squashed'));
  assert.match(refusal(g.deliver(squashedRun, 'merged', { ref: '!8' }))?.reason ?? '', /recorded as your statement with --ref <merge request> --note/);
  assert.equal(refusal(await g.next())?.code, 'PREVIOUS_BATCH_UNDELIVERED');
});

test('the batch replayed onto a file the target changed elsewhere is the batch', async t => {
  const { f, runId, shas } = await configured(t, { 'settings.ini': settings('north') });
  const tip = forgeMerge(f, forge => { write(forge, { 'settings.ini': settings(null, 5) }, 'south limit'); git(forge, 'cherry-pick', shas[0]); });
  const rebased = f.deliver(runId, 'merged', { ref: '!7' });
  assert.equal(rebased.errors, undefined, JSON.stringify(rebased.errors));
  assert.deepEqual({ ...rebased.evidence }, { verified: true, method: 'cherry', matched: shas, remoteRef: 'refs/remotes/origin/main', tip });
});

test('a batch partly fast-forwarded and partly replayed is the batch; without the replay it is not', async t => {
  const twoFiles = [ticket('US-01', ['src/list/a.js']), ticket('US-03', ['src/list/c.js'])];
  const f = remoted(t), runId = await settled(f, undefined, twoFiles);
  const shas = JSON.parse(readFileSync(join(f.root, 'batches', runId, 'commit.json'), 'utf8')).commits.map(commit => commit.sha);
  const tip = forgeMerge(f, forge => { git(forge, 'merge', '-q', '--ff-only', shas[0]); unrelated(forge, 'NOTES.md'); git(forge, 'cherry-pick', shas[1]); });
  const mixed = f.deliver(runId, 'merged', { ref: '!7' });
  assert.equal(mixed.errors, undefined, JSON.stringify(mixed.errors));
  assert.deepEqual({ ...mixed.evidence }, { verified: true, method: 'cherry', matched: shas, remoteRef: 'refs/remotes/origin/main', tip });
  assert.equal((await f.next()).errors, undefined);

  const g = remoted(t), halfRun = await settled(g, undefined, twoFiles);
  const first = JSON.parse(readFileSync(join(g.root, 'batches', halfRun, 'commit.json'), 'utf8')).commits[0].sha;
  forgeMerge(g, forge => { git(forge, 'merge', '-q', '--ff-only', first); unrelated(forge, 'NOTES.md'); });
  assert.equal(refusal(g.deliver(halfRun, 'merged', { ref: '!8' }))?.code, 'DELIVERY_REFUSED');
});

// A merge driver that keeps one side resolves every merge to the candidate, chosen by an attribute, by merge.default, or over a built-in's name.
for (const [how, setup] of [
  ['merge=keep', product => { git(product, 'config', 'merge.keep.driver', 'true'); writeFileSync(join(product, '.git/info/attributes'), 'settings.ini merge=keep\n'); }],
  ['merge.default', product => { git(product, 'config', 'merge.keep.driver', 'true'); git(product, 'config', 'merge.default', 'keep'); }],
  ['merge.text.driver', product => { git(product, 'config', 'merge.text.driver', 'true'); writeFileSync(join(product, '.git/info/attributes'), 'settings.ini merge=text\n'); }],
]) {
  test(`a merge driver of the product that keeps one side does not make the wrong section the batch (${how})`, async t => {
    const { f, runId } = await configured(t, { 'settings.ini': settings('north') });
    mkdirSync(join(f.product, '.git/info'), { recursive: true }); setup(f.product);
    forgeMerge(f, forge => write(forge, { 'settings.ini': settings('south') }, 'south'));
    assert.equal(refusal(f.deliver(runId, 'merged', { ref: '!7' }))?.code, 'DELIVERY_REFUSED');
  });
}

test('a newer commit with the same patch that lacks the rest of the batch does not hide the replay that holds it', async t => {
  const twoFiles = [ticket('US-01', ['src/list/a.js']), ticket('US-03', ['src/list/c.js'])];
  const f = remoted(t), runId = await settled(f, undefined, twoFiles);
  const shas = JSON.parse(readFileSync(join(f.root, 'batches', runId, 'commit.json'), 'utf8')).commits.map(commit => commit.sha);
  const later = (forge, ...args) => assert.equal(spawnSync('git', ['-C', forge, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: '2099-01-01T00:00:00Z' } }).stderr, '');
  forgeMerge(f, forge => {
    git(forge, 'checkout', '-q', '-b', 'release'); later(forge, 'cherry-pick', shas[1]);
    git(forge, 'checkout', '-q', 'main'); git(forge, 'cherry-pick', `${shas[0]}^..${shas[1]}`); git(forge, 'merge', '-q', '--no-edit', 'release');
  });
  const merged = f.deliver(runId, 'merged', { ref: '!7' });
  assert.equal(merged.errors, undefined, JSON.stringify(merged.errors));
  assert.equal(merged.evidence.method, 'cherry');
});

test('a delivery log that cannot be read, or holds a line no digest can be taken of, is a changed log and not an empty one', t => {
  const root = mkdtempSync(join(tmpdir(), 'rw-delivery-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(deliveryOf(root, 'run-a'), { lines: [], last: null }, 'no log: nothing was recorded');
  mkdirSync(join(root, 'batches/run-a/delivery.jsonl'), { recursive: true });
  assert.equal(deliveryOf(root, 'run-a').broken, true, 'a folder where the log belongs');
  mkdirSync(join(root, 'batches/run-b')); writeFileSync(join(root, 'batches/run-b/delivery.jsonl'), '{"stage":"batch-delivery","runId":"run-b","state":"merged","digest":"sha256:0","commits":1e999}\n');
  assert.equal(deliveryOf(root, 'run-b').broken, true, 'a number no JSON holds');
});
