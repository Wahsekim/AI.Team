// The steps a PM runs after the engine, as a table: when each is done and why the chain stops there, read from the records the
// real commands leave (chain-steps.mjs, chain-state.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { stepsOf, FROM_OUTPUT } from '../src/router-worker/chain-steps.mjs';
import { chainState } from '../src/router-worker/chain-state.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { reviewBrief } from '../src/router-worker/review-brief.mjs';
import { objectReview } from '../src/router-worker/review-objection.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { claimBrief } from '../src/router-worker/external-call-state.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { git, afterBatch } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, edits, engineRun, runBatch, checker, transcriptOf, reportOf, remark, failing } from './fixtures/router-worker/review.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';

const TWO = [ticket('T-1', ['src/list/a.js']), ticket('T-2', ['src/list/b.js'])], FILES = edits(['src/list/a.js', 'src/list/b.js']);
const stepIn = (s, name) => stepsOf(s).find(step => step.name === name);
const at = (f, name, runId, o) => { const s = chainState(f.root, runId), step = stepIn(s, name); return { applies: step.applies(s), done: step.done(s, o), stop: step.stop === FROM_OUTPUT ? FROM_OUTPUT : step.stop(s) }; };
const json = (f, file) => JSON.parse(f.read(file));
const reseal = (f, file, change) => { const { digest: _, ...body } = change(json(f, file)), record = { ...body, digest: digest(body) }; writeFileSync(join(f.root, file), JSON.stringify(record)); return record; };
const reviewed = (f, change = report => report) => { const made = f.brief('code'); assert.equal(made.errors, undefined, JSON.stringify(made.errors)); const transcript = transcriptOf(f, made, { report: change(reportOf(made), made) }); return { made, transcript, verdict: f.judge('code', transcript) }; };
const highOn = id => (report, made) => failing(report, id, made.record.ruleIds[0]);
const itemOf = change => report => ({ ...report, items: report.items.map(item => ({ ...item, ...change })) });

test('on a clean batch each step is not done before its command and done after it, and nothing stops the chain', async t => {
  const f = live(t), remote = join(f.base, 'forge.git');
  git(f.base, 'init', '-q', '--bare', remote); git(f.product, 'remote', 'add', 'origin', remote);
  git(f.product, 'push', '-q', 'origin', 'work:main'); git(f.product, 'remote', 'set-head', 'origin', 'main');
  const { open, result, guardianBrief } = await engineRun(f, TWO, FILES), file = name => join(f.base, name), state = () => chainState(f.root, open.runId);
  writeFileSync(file('RESULT.json'), JSON.stringify(result));
  const o = { root: f.root, result: file('RESULT.json'), attestation: file('ATTESTATION.json'), observer: 'Fixture PM', coverage: 'attended', agents: {}, session: join(f.projectsRoot, 'sess'), meter: file('METER.json'), pushed: 'origin/work', pipeline: 'passed', merged: true };
  let made, transcript;
  // What stands between two commands: the reviewer's own work, and what the PM does on the remote.
  const between = { 'review-code': () => { const [entry] = json(f, 'rw-batch-review-code.json').entries; made = { record: entry, brief: readFileSync(join(f.root, `reviews/briefs/${open.runId}/code-1.md`), 'utf8') };
    transcript = transcriptOf(f, made); o.agents = { code: /agent-(.+)\.jsonl$/.exec(transcript)[1] }; },
  measure: () => meterOf({ ...f, open, guardianBrief }, [11000, 6000, 12000, 7000, 5000]),
  pushed: () => git(f.product, 'push', '-q', 'origin', 'work'), merged: () => git(f.product, 'push', '-q', 'origin', 'work:main') };
  // Two pairs share one record: reconcile writes the attestation, settle keeps the meter.
  const recordedBy = { attest: 'reconcile', measure: 'settle' }, ran = [];
  const doneOf = name => stepIn(state(), name).done(state(), o);
  for (let step; (step = stepsOf(state()).find(entry => !ran.includes(entry.name)));) {
    between[step.name]?.();
    const s = state(), { name } = step, argv = step.argv(s, o);
    assert.equal(step.applies(s), true, name); assert.equal(step.done(s, o), false, `${name} before its command`);
    const run = spawnSync(process.execPath, [join(f.kit, 'scripts', argv[0]), ...argv.slice(1)], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: f.base } });
    assert.equal(run.status, name === 'after' ? 2 : 0, `${name}: ${run.stderr}${run.stdout.slice(-500)}`);
    assert.equal(step.soft(state(), run.status), name === 'after', `${name}: only the exit 2 of after is explained by the records`);
    if (name === 'measure') { const meter = JSON.parse(run.stdout); writeFileSync(o.meter, JSON.stringify({ ...meter, subagents: [...meter.subagents, { agentId: o.agents.code, workflowRunId: null, agentType: made.record.wrapper, file: transcript, harnessEq: 40000, finished: true }] })); }
    ran.push(name);
    assert.equal(doneOf(name), !recordedBy[name], `${name} after its command`);
    for (const [first, second] of Object.entries(recordedBy)) if (second === name) assert.equal(doneOf(first), true, `${first} once ${second} ran`);
    if (step.stop !== FROM_OUTPUT) assert.equal(step.stop(state()), null, name);
    for (const path of step.show) assert.notEqual(path.split('.').reduce((value, key) => value?.[key], state()), undefined, `${name} shows ${path}`);
  }
  assert.deepEqual(ran, ['after', 'attest', 'reconcile', 'brief-code', 'review-code', 'resolve', 'commit', 'measure', 'settle', 'pushed', 'pipeline', 'merged']);
  assert.deepEqual(stepsOf(state()).filter(step => !step.done(state(), o)).map(step => step.name), [], 'read from the archive, every step stays done');
  const messages = readdirSync(join(f.root, 'messages')).filter(name => f.read(`messages/${name}`).includes(open.runId)); assert.equal(messages.length, 1);
  writeFileSync(join(f.root, 'messages', messages[0]), '');
  assert.deepEqual([doneOf('attest'), doneOf('reconcile')], [false, false], 'a reconcile that died before the message block');
});

test('after stops on a finding, a proposed limit and work stuck in the tree, with the digest of its record', async t => {
  const f = live(t), { after } = await runBatch(f, TWO, { ...FILES, 'src/other.js': '// stray\n' });
  assert.deepEqual(after.findings.map(finding => finding.code), ['VERIFICATION_NOT_RUN', 'WRITE_OUTSIDE_PATHS']);
  const found = at(f, 'after');
  assert.deepEqual([found.done, found.stop.why, found.stop.digest], [true, 'finding', after.digest]);
  const without = { ...after, findings: [] };
  for (const [why, change] of [['limit', { limits: [{ limit: 'attemptsPerTicket', proposal: { attemptsPerTicket: 3 } }] }], ['stuck', { setAside: [{ ticket: 'T-2', state: 'in-tree', paths: ['src/list/b.js'] }] }]]) {
    const record = reseal(f, 'rw-batch-after.json', () => ({ ...without, ...change }));
    assert.deepEqual([at(f, 'after').stop.why, at(f, 'after').stop.digest], [why, record.digest]);
  }
  reseal(f, 'rw-batch-after.json', () => ({ ...without, limits: [{ limit: 'staffing.exec.maxTurns', proposal: null }] }));
  assert.equal(at(f, 'after').stop, null, 'a limit with nothing proposed is no stop');
});

test('a batch held whole stops at after and has no brief, review, resolve or commit; once aborted it is still settled', async t => {
  const f = live(t), { open, result } = await engineRun(f, TWO, FILES);
  git(f.product, 'commit', '-q', '--allow-empty', '-m', 'someone else');
  const after = afterBatch({ ...f.common, result });
  assert.equal(after.holdAll, true);
  assert.equal(at(f, 'after').stop.why, 'all-held');
  const applying = () => { const s = chainState(f.root, open.runId); return stepsOf(s).filter(step => step.applies(s)).map(step => step.name); };
  assert.deepEqual(applying(), ['after', 'attest', 'reconcile', 'measure', 'settle']);
  const aborted = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'abort', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(aborted.status, 0, aborted.stderr);
  assert.deepEqual(applying(), ['after', 'attest', 'reconcile', 'measure', 'settle']);
});

test('a batch in which no ticket passed is no stop, and goes from reconcile to commit', async t => {
  const f = live(t), { open } = await runBatch(f, [TWO[0]], { 'src/list/a.js': '// a\n' }, {}, { verifier: () => ({ pass: false, staticPass: false, e2ePass: false, summary: 'broken', commandsRun: [], failures: ['a test fails'] }) });
  const s = chainState(f.root, open.runId);
  assert.deepEqual(stepsOf(s).filter(step => step.applies(s)).map(step => step.name), ['after', 'attest', 'reconcile', 'commit', 'measure', 'settle']);
  assert.equal(f.commit().errors, undefined);
  assert.equal(at(f, 'commit').done, true);
  assert.equal(at(f, 'pushed').applies, false, 'a batch that committed nothing is not delivered');
});

test('an accepted report stops on a HIGH finding or an AMBER verdict while it can still be contested, and not on a LOW finding', async t => {
  for (const [why, change] of [['high-finding', highOn('T-2')], ['amber', itemOf({ verdict: 'AMBER', low: [remark('a name is unclear')] })], [null, itemOf({ low: [remark('a name is unclear')] })]]) {
    const f = live(t); await runBatch(f, TWO, FILES);
    const { verdict } = reviewed(f, change), found = at(f, 'review-code');
    assert.equal(verdict.outcome, 'accepted', JSON.stringify(verdict));
    assert.equal(found.done, true);
    assert.deepEqual([found.stop?.why ?? null, found.stop?.digest ?? null], why ? [why, json(f, 'rw-batch-reviews.json').entries[0].digest] : [null, null]);
    assert.equal(at(f, 'resolve').done, false, 'the provisional verdict is not finalized');
    if (why === 'high-finding') { f.resolve(); assert.equal(at(f, 'review-code').stop, null, 'a verdict resolve finalized'); }
  }
});

test('a refused report asks for a second brief, and a second one refused is a review not obtained', async t => {
  const f = live(t); await runBatch(f, TWO, FILES);
  assert.equal(reviewed(f, () => null).verdict.outcome, 'refused');
  assert.deepEqual([at(f, 'review-code').done, at(f, 'review-code').stop.why, at(f, 'brief-code').done], [true, 'refused', false]);
  const second = f.brief('code');
  assert.deepEqual([at(f, 'brief-code').done, at(f, 'review-code').done, at(f, 'review-code').stop], [true, false, null], 'the second brief waits for its verdict');
  assert.equal(f.judge('code', transcriptOf(f, second, { report: null })).outcome, 'not-obtained');
  assert.deepEqual([at(f, 'brief-code').done, at(f, 'review-code').done, at(f, 'review-code').stop.why], [true, true, 'not-obtained']);
});

test('an objected review stops until its second answer is judged; resolve is done although it held a ticket, and says so', async t => {
  const f = live(t); await runBatch(f, TWO, FILES); const { verdict } = reviewed(f, highOn('T-2')), [{ id }] = verdict.tickets[1].findings;
  const objected = objectReview({ ...f.common, reviewer: 'code', objection: { contested: [{ id, reason: 'The value is a placeholder.', evidence: [{ path: 'src/list/b.js', lines: [1, 1] }] }] } });
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  assert.deepEqual([at(f, 'review-code').stop.why, at(f, 'review-code').stop.digest], ['objected', json(f, 'rw-batch-reviews.json').reviews.code.digest]);
  assert.equal(f.noAnswer('code', 'the agent is gone').errors, undefined);
  assert.equal(at(f, 'review-code').stop, null, 'a final verdict can be contested no more');
  const resolution = f.resolve(), found = at(f, 'resolve');
  assert.deepEqual([found.done, found.stop.why, found.stop.digest, found.stop.show.held.map(entry => entry.ticket)], [true, 'held', resolution.digest, ['T-2']]);
});

test('a brief made with a failed verification command stops the brief and, once judged, the review', async t => {
  const f = live(t); await runBatch(f, TWO, FILES);
  const run = ({ commands }) => commands.map((command, i) => ({ command, exit: i ? 0 : 1, timedOut: false, outputDigest: digest(''), tail: '' }));
  const made = reviewBrief({ ...f.common, reviewer: 'code', run }), brief = at(f, 'brief-code');
  assert.deepEqual([brief.done, brief.stop.why, brief.stop.digest], [true, 'verification-failed', made.record.digest]);
  assert.equal(f.judge('code', transcriptOf(f, made)).outcome, 'accepted');
  assert.deepEqual([at(f, 'review-code').stop.why, at(f, 'review-code').stop.digest], ['verification-failed', made.record.digest]);
});

test('a brief routed external is done only once a verdict or a fallback to the internal reviewer is on record', async t => {
  const f = live(t), { open } = await runBatch(f, TWO, FILES), setting = { ...DEFAULT_SETTING, released: true, profiled: true };
  const { digest: batchDigest } = reseal(f, 'rw-batch.json', batch => ({ ...batch, externalReviewer: { setting, digest: digest(setting) } }));
  reseal(f, 'rw-batch-after.json', after => ({ ...after, batchDigest }));
  const { record } = f.brief('code'), ids = { runId: open.runId, reviewer: 'code', attempt: 1 }, claim = { briefDigest: record.briefDigest, claimedAt: new Date().toISOString() };
  assert.equal(at(f, 'brief-code').done, false, 'kept and claimed by no one');
  claimBrief(f.root, ids, { seq: 1, route: 'external', provider: 'codex', ...claim });
  assert.equal(at(f, 'brief-code').done, false, 'claimed for a call whose answer is not judged');
  claimBrief(f.root, ids, { seq: 2, route: 'internal', provider: 'internal', ...claim, supersedes: 1, reason: { row: 'r', code: 'c', detail: 'd' } });
  assert.equal(at(f, 'brief-code').done, true);
  writeFileSync(join(f.root, 'rw-batch-external.json'), '{');
  assert.equal(at(f, 'brief-code').done, false, 'claims that cannot be read');
});

test('no step whose record was changed or cannot be read is done, and it still applies', async t => {
  const f = live(t), { open } = await runBatch(f, TWO, FILES); reviewed(f); f.resolve();
  const damaged = (file, names, text = `${f.read(file).trimEnd().slice(0, -1)}, "added": 1}`) => { const whole = f.read(file); writeFileSync(join(f.root, file), text);
    for (const name of names) assert.deepEqual([at(f, name, open.runId).applies, at(f, name, open.runId).done], [true, false], `${name} with ${file} ${text === '{' ? 'cut' : 'changed'}`);
    writeFileSync(join(f.root, file), whole); };
  const DAMAGE = { 'rw-batch-after.json': ['after', 'resolve', 'commit'], 'rw-batch-reviews.json': ['brief-code', 'review-code'], 'rw-batch-review-code.json': ['brief-code', 'review-code'], 'rw-batch-resolution.json': ['resolve'] };
  const inner = file => JSON.stringify({ ...json(f, file), entries: json(f, file).entries.map(entry => ({ ...entry, added: 1 })) });
  for (const [file, names] of Object.entries(DAMAGE)) { assert.ok(names.every(name => at(f, name).done || name === 'commit'), file); damaged(file, names, '{'); damaged(file, names, /review/.test(file) ? inner(file) : undefined); }
  damaged('rw-batch.json', ['after', 'resolve', 'commit', 'settle']);
  const archived = f.commit(); assert.equal(archived.errors, undefined);
  writeFileSync(join(f.root, `batches/${open.runId}/settlement.json`), '{'); assert.equal(at(f, 'settle').done, false);
  const log = join(f.root, `batches/${open.runId}/delivery.jsonl`); writeFileSync(log, `${JSON.stringify({ stage: 'batch-delivery', runId: open.runId, state: 'merged', digest: 'sha256:0' })}\n`);
  for (const name of ['pushed', 'pipeline', 'merged']) assert.deepEqual(at(f, name), { applies: true, done: false, stop: null }, name);
  writeFileSync(join(f.root, 'rw-batch-commits.json'), JSON.stringify({ runId: open.runId, commits: [] }));
  assert.equal(at(f, 'commit').done, false, 'a clearing of the root that did not finish');
  damaged(`batches/${open.runId}/commit.json`, ['commit']);
});

test('a settlement in review, or one that proposes a limit, is done and stops; one marked not metered is done', async t => {
  const f = live(t), { open } = await runBatch(f, TWO, FILES); reviewed(f); f.resolve(); f.commit();
  const file = `batches/${open.runId}/settlement.json`, bound = json(f, `batches/${open.runId}/after.json`), body = { schemaVersion: 1, stage: 'batch-settled', runId: open.runId, batchDigest: bound.batchDigest, afterDigest: bound.digest, status: 'clear', findings: [], limits: [] };
  const settled = change => { writeFileSync(join(f.root, file), '{}'); const record = reseal(f, file, () => ({ ...body, ...change })); const { done, stop } = at(f, 'settle'); return [done, at(f, 'measure').done, stop?.why ?? null, stop ? stop.digest === record.digest : null]; };
  assert.deepEqual(settled({ status: 'review' }), [true, true, 'review', true]);
  assert.deepEqual(settled({ limits: [{ limit: 'authorizationPerTicket', proposal: { authorizationPerTicket: 90000 } }] }), [true, true, 'limit', true]);
  assert.deepEqual(settled({ stage: 'batch-not-metered', reason: 'transcripts gone' }), [true, true, null, null]);
});

test('a delivery state is recorded only from the states it may follow, and never twice in a row', async t => {
  const f = live(t), { open } = await runBatch(f, TWO, FILES); reviewed(f); f.resolve(); f.commit();
  const log = join(f.root, `batches/${open.runId}/delivery.jsonl`);
  const runs = (last, o) => { const body = { schemaVersion: 1, stage: 'batch-delivery', runId: open.runId, state: last }; if (last) writeFileSync(log, `${JSON.stringify({ ...body, digest: digest(body) })}\n`);
    return ['pushed', 'pipeline', 'merged'].filter(name => { const { applies, done } = at(f, name, open.runId, o); return applies && !done; }); };
  assert.deepEqual(runs(null, { pipeline: 'passed' }), ['pushed', 'merged']);
  assert.deepEqual(runs('pushed', { pipeline: 'passed' }), ['pipeline', 'merged']);
  assert.deepEqual(runs('pipeline-failed', { pipeline: 'passed' }), ['pushed', 'pipeline', 'merged']);
  assert.equal(at(f, 'pipeline').stop.why, 'pipeline-failed');
  assert.match(stepIn(chainState(f.root, open.runId), 'merged').refuse(chainState(f.root, open.runId)), /failed pipeline/, 'recorded by another command after this chain went past the pipeline');
  assert.deepEqual(runs('pipeline-failed', { pipeline: 'failed' }), ['pushed', 'merged']);
  assert.deepEqual(runs('pipeline-passed', { pipeline: 'failed' }), ['merged']);
  for (const last of ['merged', 'abandoned']) assert.deepEqual(runs(last, { pipeline: 'passed' }), []);
});

// The batch committed, settled and given up for delivery, so that the next one may open.
const finished = (f, runId) => { reviewed(f); for (const done of [f.resolve(), f.commit(), markNotMetered({ ...f.common, reason: 'fixture', runId }), recordDelivery({ ...f.common, runId, state: 'abandoned', note: 'fixture' })]) assert.equal(done.errors, undefined, JSON.stringify(done.errors)); };

test('a step that names no batch is refused for an archived batch, and the batch open in the root stays as it is', async t => {
  const f = live(t), first = await runBatch(f, [TWO[0]], edits(['src/list/a.js'])), X = first.open.runId; finished(f, X);
  const second = await runBatch(f, [TWO[1]], edits(['src/list/b.js']), { runId: 'run-second' }), Y = second.open.runId;
  assert.equal(reviewed(f, highOn('T-2')).verdict.outcome, 'accepted');
  const whole = chainState(f.root, X), o = { root: f.root, agents: { code: 'a1' } };
  assert.deepEqual([whole.inRoot, stepsOf(whole).filter(step => step.applies(whole) && !step.done(whole, o)).map(step => step.name)], [false, ['attest', 'reconcile']]);
  for (const name of ['reviews.json', 'resolution.json', 'commit.json']) writeFileSync(join(f.root, `batches/${X}/${name}`), '{');
  const before = f.tree(), s = chainState(f.root, X);
  for (const name of ['brief-code', 'review-code', 'resolve', 'commit']) {
    const step = stepIn(s, name);
    assert.deepEqual([step.applies(s), step.done(s, o)], [true, false], name);
    assert.match(step.refuse(s), new RegExp(`${Y}.*${X}`), `${name} names both batches`);
    assert.throws(() => step.argv(s, o), new RegExp(Y), `${name} gives no command line`);
  }
  for (const name of ['after', 'attest', 'reconcile', 'measure', 'settle', 'pushed']) assert.equal(stepIn(s, name).refuse(s), null, `${name} names its batch`);
  const open = chainState(f.root, Y);
  assert.deepEqual(stepsOf(open).filter(step => step.refuse(open)).map(step => step.name), []);
  assert.equal(at(f, 'review-code', Y).stop.why, 'high-finding');
  assert.equal(f.tree(), before);
});

test('an archived batch is attested by its run id and reconciled from its own return', async t => {
  const f = live(t), { open } = await runBatch(f, TWO, FILES); reviewed(f); f.resolve(); assert.equal(f.commit().errors, undefined);
  const o = { root: f.root, attestation: join(f.base, 'ATTESTATION.json'), observer: 'Fixture PM', coverage: 'partial', q4: ['the owner paused the run'] };
  for (const name of ['attest', 'reconcile']) {
    assert.equal(at(f, name, open.runId).done, false, name);
    const s = chainState(f.root, open.runId), [script, ...rest] = stepIn(s, name).argv(s, o), run = spawnSync(process.execPath, [join(f.kit, 'scripts', script), ...rest], { encoding: 'utf8' });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
  }
  assert.deepEqual([at(f, 'attest', open.runId).done, at(f, 'reconcile', open.runId).done], [true, true]);
});

test('an elective brief adds the steps of its reviewer', async t => {
  const f = live(t), { open } = await runBatch(f, TWO, FILES), names = () => stepsOf(chainState(f.root, open.runId)).map(step => step.name).filter(name => /security/.test(name));
  assert.deepEqual(names(), []);
  assert.equal(f.brief('security', ['T-1']).errors, undefined);
  assert.deepEqual(names(), ['brief-security', 'review-security']);
  assert.deepEqual([at(f, 'brief-security').done, at(f, 'review-security').done], [true, false]);
});

test('reviews that cannot be read as a whole keep the brief and review steps of each reviewer after named', async t => {
  const f = live(t); await runBatch(f, TWO, FILES);
  const { digest: batchDigest } = reseal(f, 'rw-batch.json', batch => ({ ...batch, review: { ...batch.review, reviewers: null } }));
  reseal(f, 'rw-batch-after.json', after => ({ ...after, batchDigest }));
  assert.equal(at(f, 'after').done, true);
  for (const name of ['brief-code', 'review-code', 'resolve']) assert.deepEqual([at(f, name).applies, at(f, name).done], [true, false], name);
});

test('what a halted run left to act on is shown with after, and is no stop', async t => {
  const f = live(t), blocked = { outcome: 'blocked', progress: false, filesTouched: [], decisionsCount: 1, selfReportTokens: 100, blocked: true, terminalStop: true, notes: 'needs the owner' };
  const { after } = await runBatch(f, [TWO[0]], {}, {}, { worker: () => blocked }), step = stepIn(chainState(f.root), 'after');
  assert.ok(after.account.blockers.includes('halt-requires-acknowledgement'), JSON.stringify(after.account.blockers));
  assert.ok(step.show.includes('after.record.account.blockers'));
  assert.equal(at(f, 'after').stop, null);
});

test('a failed command of a brief is no stop once a later brief of the batch ran them again', async t => {
  const f = live(t); await runBatch(f, TWO, FILES);
  const run = ({ commands }) => commands.map(command => ({ command, exit: 1, timedOut: false, outputDigest: digest(''), tail: '' }));
  reviewBrief({ ...f.common, reviewer: 'code', run });
  assert.equal(at(f, 'brief-code').stop.why, 'verification-failed');
  assert.equal(f.brief('security', ['T-1']).errors, undefined);
  assert.equal(at(f, 'brief-code').stop, null, 'resolve reads the latest brief of any reviewer');
  assert.equal(reviewBrief({ ...f.common, reviewer: 'code', run }).errors, undefined);
  assert.equal(at(f, 'brief-code').stop.why, 'verification-failed', 'made after the other one');
});

test('a failed command of a brief stays a stop when the later brief did not run every command, as resolve reads it', async t => {
  const f = live(t); await runBatch(f, TWO, FILES);
  const run = ({ commands }) => commands.map(command => ({ command, exit: 1, timedOut: false, outputDigest: digest(''), tail: '' }));
  const { record } = reviewBrief({ ...f.common, reviewer: 'code', run }); assert.equal(f.brief('security', ['T-1']).errors, undefined);
  const file = 'rw-batch-review-security.json', whole = f.read(file), [{ digest: _, ...body }] = json(f, file).entries, partial = { ...body, dropped: ['a command no longer confirmed'] };
  writeFileSync(join(f.root, file), JSON.stringify({ ...json(f, file), entries: [{ ...partial, digest: digest(partial) }] }));
  assert.deepEqual([at(f, 'brief-code').stop?.why, at(f, 'brief-code').stop?.digest, at(f, 'brief-security').stop], ['verification-failed', record.digest, null]);
  for (const reviewer of ['code', 'security']) { const [entry] = json(f, `rw-batch-review-${reviewer}.json`).entries, path = join(f.root, `reviews/briefs/${entry.runId}/${reviewer}-1.md`);
    assert.equal(f.judge(reviewer, transcriptOf(f, { record: entry, file: path, brief: readFileSync(path, 'utf8') })).outcome, 'accepted'); }
  assert.match(JSON.stringify(f.resolve().errors), /A verification command failed/);
  writeFileSync(join(f.root, file), whole); assert.equal(at(f, 'review-code').stop, null); assert.equal(f.resolve().errors, undefined);
});

// What the PM types for a step, as the runbook spells it.
const typed = step => { const [script, command] = step.argv({ runId: 'R', open: true, delivery: { state: 'absent' } }, { root: '.', agents: {} }); return script === 'rw-batch.mjs' ? command : script; };
const doc = path => readFileSync(new URL(`../docs/design/router-worker/${path}`, import.meta.url), 'utf8');
const STEPS = stepsOf({ reviewers: ['code'] });

test('"The order of a batch" names each step of the table in the row the table gives, and the rows are in its order', () => {
  const section = title => doc('batch.md').split(`\n## ${title}\n`)[1].split('\n## ')[0];
  const rows = new Map([...section('The order of a batch').matchAll(/^\| (\d+) \| PM \| (.+) \|$/gm)].map(([, number, what]) => [Number(number), what]));
  // The runbook writes these two otherwise: row 4 has the attestation as the file reconcile takes, row 5 points to "The review".
  const spelled = { attest: 'ATTESTATION.json', 'review-brief': 'the review steps below', review: 'the review steps below' };
  assert.deepEqual(STEPS.filter(step => !rows.get(step.runbook)?.includes(spelled[typed(step)] ?? (typed(step).endsWith('.mjs') ? typed(step) : `\`${typed(step)}`))).map(step => step.name), []);
  assert.deepEqual(STEPS.map(step => step.runbook), STEPS.map(step => step.runbook).sort((a, b) => a - b));
  const review = section('The review'), places = ['1. `review-brief ', '3. `review ', '`resolve`. It'].map(text => review.indexOf(text));
  assert.ok(places.every((place, i) => place > (places[i - 1] ?? -1)), places.join());
});

test('the lines a PM joins today run the commands in the order of the table', () => {
  const lines = [...doc('reference/joined-commands.md').matchAll(/^```sh\n([\s\S]*?)^```/gm)].map(match => match[1]).join('');
  const joined = [...lines.matchAll(/scripts\/(rw-batch\.mjs|reconcile-run\.mjs|measure-spawn\.mjs)(?: ([a-z-]+))?/g)].map(([, script, command]) => script === 'rw-batch.mjs' ? command : script);
  assert.deepEqual(joined, STEPS.map(typed).filter(name => !['after', 'review'].includes(name)), 'after and review end their Bash call');
});
