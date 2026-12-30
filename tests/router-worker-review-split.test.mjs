// ADR 0011 decision 4 and ADR 0012 decisions 17, 18, 21 and 22, amended 2026-12-25: a code review whose whole payload is over
// maxPromptBytes is made in several external calls by whole tickets, and judged once as one review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest, bytesDigest } from '../src/loop/contracts.mjs';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { objectExternal, judgeExternalSecond } from '../src/router-worker/review-external.mjs';
import { EXTERNAL_FILE, claimsOf, reviewPaths, disposeRun } from '../src/router-worker/external-call-state.mjs';
import { splitPayloads, mergeReports } from '../src/router-worker/review-split.mjs';
import { payloadInput } from '../src/router-worker/external-inputs.mjs';
import { reviewBrief } from '../src/router-worker/review-brief.mjs';
import { makeSnapshot, removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { setupPaths, recordExecutable } from '../src/router-worker/external-setup.mjs';
import { externalOf, settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { externalAnswerOf } from '../src/router-worker/external-answer.mjs';
import { verdictsOf } from '../src/router-worker/review-judge.mjs';
import { earlierFindings } from '../src/router-worker/held-work.mjs';
import { BATCH_FILE, AFTER_FILE, VERDICTS_FILE, ARCHIVE } from '../src/router-worker/batch-files.mjs';
import { live, ticket, runBatch, refusal, transcriptOf, withRow } from './fixtures/router-worker/review.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { contest } from './fixtures/router-worker/dialogue.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { setup, started, turn, THREAD, OTHER, USAGE } from './support/codex-harness.mjs';
import { FRESH } from './support/second-answer.mjs';

const ROUTE = fileURLToPath(new URL('../src/router-worker/review-route.mjs', import.meta.url));
const EXTERNAL = fileURLToPath(new URL('../src/router-worker/review-external.mjs', import.meta.url));
const ANSWER = fileURLToPath(new URL('./support/route-answer.mjs', import.meta.url)), SECOND_ANSWER = fileURLToPath(new URL('./support/second-answer.mjs', import.meta.url));
const answered = (thread = THREAD, variant = 'pass') => ({ session: true, events: turn(thread), answer: { module: ANSWER, variant } });
const both = (first = 'pass', second = 'pass') => [answered(THREAD, first), answered(OTHER, second)];
const LIMIT_HIT = { events: [...started(OTHER), { type: 'error', message: 'You’ve hit your usage limit. Try again later.' }], exit: 1 };
const text = (name, bytes) => `// ${name}: a line of a synthetic module\n`.repeat(Math.ceil(bytes / 40));
const pathOf = n => `src/list/f${n}.js`, idOf = n => `T-0${n}`;
// One ticket for each size, which changes one file of about that many bytes.
const sized = (sizes, extra = {}) => f => runBatch(f, sizes.map((_, i) => ticket(idOf(i + 1), [pathOf(i + 1)], extra)), Object.fromEntries(sizes.map((bytes, i) => [pathOf(i + 1), text(`f${i + 1}`, bytes)])));

async function routed(t, { calls = both(), sizes = [30000, 30000], batch = sized(sizes), maxPromptBytes = 100000 } = {}) {
  const f = live(t);
  t.after(() => removeSnapshot(join(f.root, 'reviews/external')));
  const { open, guardianBrief } = await batch(f), s = setup(t, calls), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path), identify = candidate => candidate.equals(bytes);
  mkdirSync(base);
  assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: identify }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const setting = { ...DEFAULT_SETTING, roles: ['security', 'architect', 'code'], timeoutSeconds: 60, maxPromptBytes, released: true, profiled: true };
  const testOnly = { setting, base, platform: 'darwin', identify };
  const ids = { runId: open.runId, reviewer: 'code', attempt: 1 };
  return { f, s, base, setting, testOnly, open, guardianBrief, ids, route: (reviewer = 'code', over = {}) => routeBrief({ ...f.common, reviewer, ...over, testOnly }),
    claims: (reviewer = 'code') => claimsOf(f.root, { ...ids, reviewer }), state: () => JSON.parse(f.read(EXTERNAL_FILE)), rewrite: change => writeFileSync(join(f.root, EXTERNAL_FILE), JSON.stringify(change(JSON.parse(f.read(EXTERNAL_FILE))), null, 2) + '\n'), sent: n => s.stdinOf(n).toString('utf8') };
}
const accepted = done => assert.equal(done.verdict?.outcome, 'accepted', JSON.stringify(done.errors ?? done.fallback));
const wentInternal = (r, done, code) => {
  assert.equal(done.errors, undefined, JSON.stringify(done.errors)); assert.match(done.prompt, /^# Batch review brief: /);
  const claim = r.claims().at(-1);
  assert.deepEqual([claim.route, claim.reason.code], ['internal', code], claim.reason?.detail);
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0, 'no answer is used');
  return claim.reason.detail;
};

test('two tickets over the limit together are sent in two calls and judged as one review', async t => {
  const r = await routed(t), done = await r.route();
  accepted(done);
  assert.equal(r.s.callsOf().length, 2);
  assert.deepEqual([done.verdict.attempt, done.verdict.briefAttempt, done.verdict.provider], [1, 1, 'codex']);
  assert.deepEqual(done.verdict.tickets.map(entry => [entry.id, entry.verdict]), [['T-01', 'passed'], ['T-02', 'passed']]);
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 1);
  assert.deepEqual(Object.keys(r.state().calls), ['code-1-first-p1', 'code-1-first-p2']);
  assert.deepEqual(r.claims().map(claim => claim.route), ['external']);
});

test('each call holds its own ticket whole and the other by name, goal, acceptance and paths, with the shared material', async t => {
  const r = await routed(t);
  accepted(await r.route());
  for (const [n, own, other] of [[1, 1, 2], [2, 2, 1]]) {
    const prompt = r.sent(n), [before, others] = prompt.split('## Other tickets of this batch, not yours to judge\n');
    assert.ok(Buffer.byteLength(prompt) <= r.setting.maxPromptBytes);
    assert.ok(before.includes(`### ${idOf(own)}: `) && !before.includes(`### ${idOf(other)}: `));
    const named = others.split('\n## ')[0];
    for (const part of [`### ${idOf(other)}: Ticket ${idOf(other)}`, `Goal: Goal of ${idOf(other)}`, `${idOf(other)} acceptance holds`, pathOf(other)]) assert.ok(named.includes(part), part);
    assert.ok(prompt.includes(`f${own}: a line`)); assert.equal(prompt.includes(`f${other}: a line`), false, 'nothing of the other ticket\'s change is quoted');
    assert.ok(prompt.includes('verified-by-kit') && prompt.includes('## Rules to check'));
  }
});

test('the sealed manifest names the payload of each call and the union of the required files', async t => {
  const r = await routed(t);
  accepted(await r.route());
  const [{ manifest }] = r.claims(), { digest: seal, ...body } = manifest;
  assert.equal(seal, digest(body)); assert.equal(manifest.payload, undefined);
  assert.deepEqual(manifest.parts.map(part => part.tickets), [['T-01'], ['T-02']]);
  assert.deepEqual(manifest.parts.map(part => part.payload), [1, 2].map(n => ({ sha256: bytesDigest(r.s.stdinOf(n)), bytes: r.s.stdinOf(n).length })));
  assert.deepEqual(manifest.parts.map(part => part.whole), [[pathOf(1)], [pathOf(2)]]);
  assert.deepEqual(manifest.required.map(entry => entry.path), [pathOf(1), pathOf(2)]);
});

test('the verdict\'s transcript is one sealed file that names the judged stream of each call', async t => {
  const r = await routed(t), { verdict } = await r.route(), bytes = readFileSync(verdict.transcript.file);
  assert.deepEqual([verdict.transcript.bytes, verdict.transcript.digest], [bytes.length, bytesDigest(bytes)]);
  const { digest: seal, ...body } = JSON.parse(bytes);
  assert.equal(seal, digest(body));
  assert.deepEqual(body.parts.map(part => part.tickets), [['T-01'], ['T-02']]);
  for (const { part, stream } of body.parts) {
    const held = readFileSync(stream.file);
    assert.equal(stream.file, reviewPaths({ instance: r.f.root, ...r.ids, part, base: r.base }).first.stream);
    assert.deepEqual([stream.bytes, stream.digest], [held.length, bytesDigest(held)]);
  }
});

test('tickets are grouped by size: four that batch order would send in three calls are sent in two', async t => {
  const r = await routed(t, { sizes: [6000, 6000, 20000, 20000], maxPromptBytes: 60000 });
  accepted(await r.route());
  assert.equal(r.s.callsOf().length, 2);
  const [{ manifest }] = r.claims();
  assert.deepEqual(manifest.parts.map(part => part.tickets), [['T-01', 'T-03'], ['T-02', 'T-04']]);
  assert.ok(manifest.parts.every(part => part.payload.bytes <= 60000));
});

test('a ticket that alone is over the limit launches nothing, and the whole review goes internal', async t => {
  const r = await routed(t, { sizes: [2000, 60000] }), done = await r.route();
  const detail = wentInternal(r, done, 'PAYLOAD_OVER_LIMIT');
  assert.match(detail, /over maxPromptBytes 100000.*cannot be split by ticket, since T-02 alone cannot be sent: PAYLOAD_OVER_LIMIT: \d+ bytes/);
  assert.equal(r.s.callsOf().length, 0); assert.equal(r.state().failure, null);
});

test('a review of Security over the limit is not split', async t => {
  const r = await routed(t, { batch: sized([30000, 30000], { riskFlags: ['payments'] }) }), done = await r.route('security');
  assert.match(done.fallback, /\(PAYLOAD_OVER_LIMIT\)/); assert.doesNotMatch(done.fallback, /split/);
  assert.equal(r.s.callsOf().length, 0);
});

test('a code review under the limit keeps its one call: the keys, the files, the manifest and the prompt of a review never split', async t => {
  const r = await routed(t, { sizes: [500, 500], calls: [answered()] }), done = await r.route();
  accepted(done);
  assert.deepEqual(Object.keys(r.state().calls), ['code-1-first']);
  assert.deepEqual(readdirSync(join(r.f.root, 'reviews/external', r.open.runId, 'code-1')).sort(), ['first-last.json', 'first-schema.json', 'first.jsonl', 'first.stderr']);
  const [{ manifest }] = r.claims();
  assert.deepEqual(Object.keys(manifest), ['schemaVersion', 'stage', 'runId', 'reviewer', 'attempt', 'payload', 'snapshot', 'required', 'leftOut', 'unheld', 'digest']);
  assert.equal(manifest.payload.sha256, bytesDigest(r.s.stdinOf(1)));
  assert.deepEqual(r.sent(1).split('\n').filter(line => /^## (?!#)/.test(line)), ['## Protocol', '## Tickets', `## Diff from ${JSON.parse(r.f.read('rw-batch.json')).productHead}`, '## Required files',
    '## Rules to check, for each ticket: pass, fail or not-checked, with file and line', '## ADRs to check the change against', '## Verification run by the kit, from the product root', '## Report']);
  assert.equal(done.verdict.transcript.file, reviewPaths({ instance: r.f.root, ...r.ids, base: r.base }).first.stream);
});

test('a second call that fails sends the whole review internal, says how many calls had answered, and makes later reviews internal', async t => {
  const r = await routed(t, { calls: [answered(), LIMIT_HIT] }), done = await r.route();
  const detail = wentInternal(r, done, 'provider');
  assert.match(detail, /^call 2 of 2: .*; 1 of the 2 calls of the split review had answered; no answer of them is used$/);
  assert.equal(r.state().failure.failure, 'provider');
  assert.equal(r.state().calls['code-1-first-p1'].result.usage.input, USAGE.input_tokens, 'the usage of the answered call stays recorded');
  assert.match((await r.route('architect', { tickets: ['T-01'] })).fallback, /batch-failure/);
  assert.equal(r.s.callsOf().length, 2);
});

test('a first call that fails launches no second one', async t => {
  const r = await routed(t, { calls: [LIMIT_HIT, answered(OTHER)] });
  assert.match(wentInternal(r, await r.route(), 'provider'), /^call 1 of 2: .*; 0 of the 2 calls/);
  assert.equal(r.s.callsOf().length, 1);
});

test('a second call that leaves every rule of a ticket unchecked sends the review internal and keeps later reviews external', async t => {
  const r = await routed(t, { calls: [...both('pass', 'unchecked'), answered()], maxPromptBytes: 100000 });
  assert.match(wentInternal(r, await r.route(), 'not-checked'), /call 2 of 2: REVIEW_ALL_NOT_CHECKED: Ticket T-02/);
  assert.equal(r.state().failure, null);
  accepted(await r.route('architect', { tickets: ['T-01'] }));
});

// A kit process of its own, killed after the `nth` write of the external state: the claim, the manifest, then two for each call.
async function killedAfter(t, r, nth, { call = 'routeBrief', ...over } = {}) {
  const runner = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; import { ${call} } from ${JSON.stringify(call === 'routeBrief' ? ROUTE : EXTERNAL)};
    const input = JSON.parse(process.argv[1]), bytes = fs.readFileSync(input.codex), rename = fs.renameSync; let n = 0;
    fs.renameSync = (from, to) => { rename(from, to); if (String(to).endsWith('/' + input.file) && ++n === input.nth) process.kill(process.pid, 'SIGKILL'); };
    syncBuiltinESMExports();
    await ${call}({ ...input.options, testOnly: { setting: input.setting, base: input.base, platform: 'darwin', identify: candidate => candidate.equals(bytes) } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ codex: r.s.pin.path, file: EXTERNAL_FILE, nth, setting: r.setting, base: r.base, options: { ...r.f.common, reviewer: 'code', ...over } })], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  assert.equal(await new Promise(done => child.on('exit', (code, signal) => done(signal ?? code))), 'SIGKILL');
}

test('a kill between two calls is settled as a timeout and never resumed', async t => {
  const r = await routed(t);
  await killedAfter(t, r, 4);
  assert.equal(r.s.callsOf().length, 1);
  assert.match(wentInternal(r, await r.route(), 'timeout'), /^call 2 of 2: .*the kit stopped between two calls.*; 1 of the 2 calls/);
  assert.equal(r.state().failure.failure, 'timeout'); assert.equal(r.s.callsOf().length, 1);
  assert.deepEqual(Object.keys(r.state().calls), ['code-1-first-p1'], 'a call never launched is not recorded as one');
  assert.match((await r.route()).fallback, /between two calls/); assert.equal(r.claims().length, 2);
});

test('after a kill between two calls, another reviewer routed first is internal', async t => {
  const r = await routed(t);
  await killedAfter(t, r, 4);
  assert.match((await r.route('architect', { tickets: ['T-01'] })).fallback, /batch-failure/);
  assert.equal(r.claims().at(-1).reason.code, 'timeout'); assert.equal(r.s.callsOf().length, 1);
});

test('a kill during the second call is settled as a timeout, and one after it judges the settled answers with no new call', async t => {
  const during = await routed(t);
  await killedAfter(t, during, 5);
  assert.match(wentInternal(during, await during.route(), 'timeout'), /^call 2 of 2: .*; 1 of the 2 calls/);
  assert.equal(during.state().calls['code-1-first-p2'].stopped, true);
  const after = await routed(t);
  await killedAfter(t, after, 6);
  assert.equal(verdictsOf(after.f.root, after.open.runId).length, 0);
  accepted(await after.route()); assert.equal(after.s.callsOf().length, 2);
});

// The saved report of call `part`, changed as a damaged file would hold it.
const withReport = (state, part, change) => { const key = `code-1-first-p${part}`, call = state.calls[key]; return { ...state, calls: { ...state.calls, [key]: { ...call, result: { ...call.result, message: change(call.result.message) } } } }; };
const STALE = `sha256:${'0'.repeat(64)}`;
const swapped = state => { const [one, two] = [1, 2].map(part => state.calls[`code-1-first-p${part}`].result.message); return withReport(withReport(state, 1, () => two), 2, () => one); };
const DAMAGE = {
  'the brief digest of the second report': [state => withReport(state, 2, report => ({ ...report, briefDigest: STALE })), /^call 2 of 2: .*REVIEW_REPORT_SHAPE/],
  'a required read of the second report': [state => withReport(state, 2, report => ({ ...report, filesRead: [] })), /^call 2 of 2: the report does not list as read src\/list\/f2\.js/],
  'the reports swapped between the calls': [swapped, /^call 1 of 2: /],
  'the brief digest the second call was launched with': [state => ({ ...state, calls: { ...state.calls, 'code-1-first-p2': { ...state.calls['code-1-first-p2'], briefDigest: STALE } } }), /^call 2 of 2: .*another brief digest/],
};
for (const [name, [change, said]] of Object.entries(DAMAGE)) test(`saved answers are validated again before they are judged after a kill: ${name}`, async t => {
  const r = await routed(t);
  await killedAfter(t, r, 6);
  r.rewrite(change);
  assert.match(wentInternal(r, await r.route(), 'final-message'), said);
  assert.equal(r.state().failure.failure, 'final-message'); assert.equal(r.s.callsOf().length, 2);
});

test('a kill after the last call with a damaged answer: another reviewer routed first is internal', async t => {
  const r = await routed(t);
  await killedAfter(t, r, 6);
  r.rewrite(DAMAGE['a required read of the second report'][0]);
  assert.match((await r.route('architect', { tickets: ['T-01'] })).fallback, /batch-failure/);
  assert.equal(r.claims().at(-1).reason.code, 'final-message'); assert.equal(r.s.callsOf().length, 2);
});

test('an item for a ticket of another call is a malformed final message: in the first call, retried once, the second is not launched; in the last the review goes internal', async t => {
  const first = await routed(t, { calls: both('foreign', 'foreign') });
  assert.match(wentInternal(first, await first.route(), 'final-message'), /^call 1 of 2: .*T-02/);
  assert.equal(first.s.callsOf().length, 2);
  const last = await routed(t, { calls: [...both('pass', 'foreign'), answered(OTHER, 'foreign')] });
  assert.match(wentInternal(last, await last.route(), 'final-message'), /^call 2 of 2: .*T-01/);
  assert.equal(last.s.callsOf().length, 3);
});

const LOST = {
  'the claim removed': r => r.rewrite(({ claims: _gone, ...state }) => state),
  'the whole external state file removed': r => rmSync(join(r.f.root, EXTERNAL_FILE)),
};
for (const [name, lose] of Object.entries(LOST)) test(`an answered call that no claim accounts for means no launch: ${name}`, async t => {
  const r = await routed(t, { calls: [answered(), answered(OTHER), answered(), answered(OTHER)] });
  await killedAfter(t, r, 4);
  lose(r);
  const done = await r.route();
  assert.equal(done.verdict, undefined); assert.match(done.fallback ?? refusal(done).reason, /no claim accounts for/);
  assert.equal(r.s.callsOf().length, 1);
  await r.route(); await r.route('code', { dispatch: true });
  assert.equal(r.s.callsOf().length, 1);
});

test('a review whose second call is lost after it was judged is a failed external review for the next route and the settlement', async t => {
  const r = await routed(t);
  frozenOn(r.f, r.setting);
  accepted(await r.route());
  r.rewrite(({ calls: { 'code-1-first-p2': _gone, ...calls }, ...state }) => ({ ...state, calls }));
  const architect = await r.route('architect', { tickets: ['T-01'] });
  assert.match(architect.fallback, /batch-failure/); assert.equal(r.s.callsOf().length, 2);
  const file = transcriptOf(r.f, architect);
  assert.equal(r.f.judge('architect', file).outcome, 'accepted');
  const settled = committedAndSettled(r, [{ agentId: 'a-review', workflowRunId: null, agentType: architect.record.wrapper, file, harnessEq: 1000, finished: true }]);
  assert.equal(settled.status, 'review');
  assert.match(settled.external.problem, /holds no answered first call of code brief attempt 1/);
});

test('the settlement and the lifecycle usage do not take a split review whose saved answers are missing or damaged', async t => {
  const r = await routed(t);
  accepted(await r.route());
  const kept = r.state(), problem = () => externalOf(join(r.f.root, EXTERNAL_FILE), r.open.runId, true, verdictsOf(r.f.root, r.open.runId)).external.problem;
  assert.equal(problem(), undefined);
  for (const [name, [change, cause]] of Object.entries(DAMAGE)) { r.rewrite(() => change(kept)); const said = problem() ?? ''; assert.match(said, new RegExp(`code brief attempt 1.*${cause.source.slice(1)}`), name); assert.doesNotMatch(said, /no answered first call/, name); }
  r.rewrite(() => { const { 'code-1-first-p2': _gone, ...calls } = kept.calls; return { ...kept, calls }; });
  assert.match(problem(), /holds no answered first call of code brief attempt 1/);
  assert.equal(externalAnswerOf(r.f.root, `${r.open.runId} code attempt 1`).usage.input, 'unavailable');
});

test('a stream of one call that changed since it was settled is not judged', async t => {
  const r = await routed(t);
  await killedAfter(t, r, 6);
  const { stream } = reviewPaths({ instance: r.f.root, ...r.ids, part: 2, base: r.base }).first;
  writeFileSync(stream, `X${readFileSync(stream, 'utf8').slice(1)}`);
  assert.match(refusal(await r.route()).reason, /event stream of code's call is not the one/);
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0);
});

test('the usage of a split review is summed over its calls in its lifecycle entry and listed by call in the settlement', async t => {
  const r = await routed(t);
  accepted(await r.route());
  const { usage } = externalAnswerOf(r.f.root, `${r.open.runId} code attempt 1`);
  assert.deepEqual([usage.input, usage.output, usage.cacheWriteInput], [2 * USAGE.input_tokens, 2 * USAGE.output_tokens, 'unavailable']);
  const read = () => externalOf(join(r.f.root, EXTERNAL_FILE), r.open.runId, true, verdictsOf(r.f.root, r.open.runId)).external;
  assert.deepEqual(read().calls.map(({ reviewer, attempt, call, part, outcome, usage: own }) => [reviewer, attempt, call, part, outcome, own.input]), [1, 2].map(part => ['code', 1, 'first', part, 'answered', USAGE.input_tokens]));
  const { calls: { 'code-1-first-p2': _gone, ...calls }, ...state } = r.state();
  writeFileSync(join(r.f.root, EXTERNAL_FILE), JSON.stringify({ ...state, calls }));
  assert.match(read().problem, /holds no answered first call of code brief attempt 1/);
});

const continued = (thread, answers, extra = {}) => ({ session: true, events: turn(thread), answer: { module: SECOND_ANSWER, variant: { answers, ...extra } } });
const FAILED = { session: true, events: [], exit: 1 };
const highOf = n => `C-${idOf(n)}-1`;
const objectionTo = (...numbers) => ({ contested: numbers.map(n => contest(highOf(n), { evidence: [{ path: pathOf(n), lines: [1, 1] }] })) });
// A split review sealed with one HIGH finding in each call; `calls` are the fake's later calls.
async function contestable(t, calls, over = {}) {
  const r = await routed(t, { calls: [...both('high', 'high'), ...calls], ...over });
  frozenOn(r.f, r.setting);
  const done = await r.route();
  accepted(done);
  return { ...r, first: done.verdict, object: objection => objectExternal({ ...r.f.common, reviewer: 'code', objection, testOnly: r.testOnly }), judge: (accept = []) => judgeExternalSecond({ ...r.f.common, reviewer: 'code', accept }),
    results: () => r.f.lines('reviews/findings.jsonl').map(line => [line.id, line.result]), reasonOf: n => r.f.lines('reviews/findings.jsonl').find(line => line.id === highOf(n)).rationale.reason };
}
const objectedWith = async (r, ...numbers) => { const done = await r.object(objectionTo(...numbers)); assert.equal(done.errors, undefined, JSON.stringify(done.errors)); return done; };
const finalAs = (judged, event) => assert.equal(judged.finalizes, event, JSON.stringify(judged));

test('findings contested in two calls: each thread is continued once with its own findings, and the answers make one second verdict', async t => {
  const r = await contestable(t, [continued(THREAD, ['withdrawn']), continued(OTHER, ['kept'])]);
  assert.match(r.first.next, /review --object/);
  const reasonFor = n => `Reason ${n}: the literal in module ${n} is a placeholder.`, quoted = n => text(`f${n}`, 1);
  const objected = await r.object({ contested: objectionTo(1, 2).contested.map((entry, i) => ({ ...entry, reason: reasonFor(i + 1) })) }), calls = r.s.callsOf();
  assert.equal(objected.second?.outcome, 'answered', JSON.stringify(objected));
  assert.deepEqual(calls.slice(2).map(call => call.argv.at(-2)), [THREAD, OTHER]);
  for (const [call, own, other] of [[3, 1, 2], [4, 2, 1]]) for (const held of [highOf, reasonFor, pathOf, quoted])
    assert.deepEqual([r.sent(call).includes(held(own)), r.sent(call).includes(held(other))], [true, false], `message ${call - 2}: ${held(own)}`);
  assert.notEqual(r.sent(3).trim().split('\n').at(-1), r.sent(4).trim().split('\n').at(-1), 'each message has a digest of its own');
  const judged = await r.judge();
  finalAs(judged, 'second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'withdrawn'], [highOf(2), 'escalated']]);
  assert.match(r.reasonOf(2), /the reviewer kept it/);
  assert.deepEqual(judged.tickets.map(item => [item.id, item.verdict]), [['T-01', 'passed'], ['T-02', 'held-for-owner']]);
  assert.equal(verdictsOf(r.f.root, r.open.runId).filter(entry => entry.finalizes).length, 1);
  const bytes = readFileSync(judged.answerTranscript.file), { digest: seal, ...index } = JSON.parse(bytes);
  assert.deepEqual([judged.answerTranscript.digest, seal], [bytesDigest(bytes), digest(index)]);
  for (const { part, findings, stream } of index.parts) { assert.deepEqual(findings, [highOf(part)]); assert.equal(stream.digest, bytesDigest(readFileSync(reviewPaths({ instance: r.f.root, ...r.ids, part }).second.stream))); }
  assert.equal(r.s.callsOf().length, 4);
});

test('a call with no contested finding gets no message', async t => {
  const r = await contestable(t, [continued(OTHER, ['lowered'])]);
  await objectedWith(r, 2);
  assert.deepEqual(r.s.callsOf().slice(2).map(call => call.argv.at(-2)), [OTHER]);
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'accepted-by-author'], [highOf(2), 'lowered']]);
  assert.deepEqual(Object.keys(r.state().calls).filter(key => key.includes('second')), ['code-1-second-p2']);
});

for (const [failed, stands] of [[1, 2], [2, 1]]) test(`the continuation of call ${failed} fails: its finding is not obtained, the other answer stands, and nothing is sent again`, async t => {
  const calls = [continued(THREAD, ['withdrawn']), continued(OTHER, ['withdrawn'])].with(failed - 1, FAILED), r = await contestable(t, calls);
  assert.equal((await objectedWith(r, 1, 2)).second.outcome, 'partly-answered');
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(Object.fromEntries(r.results()), { [highOf(stands)]: 'withdrawn', [highOf(failed)]: 'escalated' });
  assert.match(r.reasonOf(failed), /^not obtained: /);
  assert.equal(r.s.callsOf().length, 4); assert.equal(r.state().failure, null);
});

const THIRD = '0199aaaa-0000-7000-8000-000000000003';
const withSession = (state, part, session) => { const key = `code-1-first-p${part}`, call = state.calls[key]; return { ...state, calls: { ...state.calls, [key]: { ...call, result: { ...call.result, session } } } }; };
for (const [changed, session] of [[1, OTHER], [2, THREAD]]) test(`two first calls that name one session, call ${changed} changed: neither thread gets a message, both parts' findings go to the owner, and the third call is continued`, async t => {
  const r = await contestable(t, [], { sizes: [30000, 30000, 30000], calls: [...both('high', 'high'), answered(THIRD, 'high'), continued(THIRD, ['withdrawn'])] });
  r.rewrite(state => withSession(state, changed, session));
  const objected = await objectedWith(r, 1, 2, 3);
  assert.deepEqual(r.s.callsOf().slice(3).map(call => call.argv.at(-2)), [THIRD]);
  assert.equal(objected.second.outcome, 'partly-answered');
  assert.ok(r.sent(4).includes(highOf(3)));
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'escalated'], [highOf(2), 'escalated'], [highOf(3), 'withdrawn']]);
  for (const n of [1, 2]) assert.match(r.reasonOf(n), /^continuation refused: .*another call.*same session/);
});

test('the settlement counts nothing for the continuations of a split review that were refused before sending, and the usage of the one that was sent', async t => {
  const r = await contestable(t, [], { sizes: [30000, 30000, 30000], calls: [...both('high', 'high'), answered(THIRD, 'high'), continued(THIRD, ['withdrawn'])] });
  r.rewrite(state => withSession(state, 2, THREAD));
  await objectedWith(r, 1, 2, 3);
  finalAs(await r.judge(), 'second-answer');
  const seconds = externalOf(join(r.f.root, EXTERNAL_FILE), r.open.runId, true, verdictsOf(r.f.root, r.open.runId), JSON.parse(r.f.read(VERDICTS_FILE)).reviews).external.calls.filter(({ call }) => call === 'second');
  assert.deepEqual(seconds.map(({ part, outcome, usage }) => [part, outcome, usage.input, usage.output]), [[1, 'unaccepted', 0, 0], [2, 'unaccepted', 0, 0], [3, 'answered', USAGE.input_tokens, USAGE.output_tokens]]);
});

test('a contested call whose session an uncontested call also names gets no message', async t => {
  const r = await contestable(t, [continued(OTHER, ['withdrawn'])]);
  r.rewrite(state => withSession(state, 1, OTHER));
  const objected = await objectedWith(r, 2);
  assert.equal(objected.second.outcome, 'unaccepted'); assert.match(objected.next, /nothing was sent to the external reviewer/);
  assert.equal(r.s.callsOf().length, 2);
  finalAs(await r.judge(), 'no-second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'accepted-by-author'], [highOf(2), 'escalated']]);
});

test('two first calls with their sessions swapped: neither thread gets the other part\'s findings, and both go to the owner', async t => {
  const r = await contestable(t, [continued(OTHER, ['withdrawn']), continued(THREAD, ['withdrawn'])]);
  r.rewrite(state => withSession(withSession(state, 1, OTHER), 2, THREAD));
  assert.equal((await objectedWith(r, 1, 2)).second.outcome, 'unaccepted');
  assert.equal(r.s.callsOf().length, 2);
  finalAs(await r.judge(), 'no-second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'escalated'], [highOf(2), 'escalated']]);
  for (const n of [1, 2]) assert.match(r.reasonOf(n), /^continuation refused: .*not the thread its seal names/);
});

test('every continuation fails: no second answer, and each contested finding goes to the owner', async t => {
  const r = await contestable(t, [FAILED, FAILED]);
  assert.equal((await objectedWith(r, 1, 2)).second.outcome, 'unaccepted');
  finalAs(await r.judge(), 'no-second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'escalated'], [highOf(2), 'escalated']]);
});

test('an answer that names a finding of another call is malformed for its own call alone', async t => {
  const r = await contestable(t, [continued(THREAD, ['withdrawn']), continued(OTHER, ['withdrawn'], { also: highOf(1) })]);
  await objectedWith(r, 1, 2);
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'withdrawn'], [highOf(2), 'escalated']]);
  assert.match(r.reasonOf(2), /^invalid: /);
});

test('a HIGH finding first raised in one continuation is accepted with --accept', async t => {
  const fresh = `C-T-02-${FRESH}`, r = await contestable(t, [continued(THREAD, ['withdrawn']), continued(OTHER, ['withdrawn'], { fresh: true })]);
  await objectedWith(r, 1, 2);
  assert.match(refusal(await r.judge([highOf(1)])).reason, /nor a HIGH finding first raised/);
  finalAs(await r.judge([fresh]), 'second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'withdrawn'], [highOf(2), 'withdrawn'], [fresh, 'accepted-by-author']]);
});

test('an objection message that may not leave keeps its own call from being continued, and the other is sent', async t => {
  const KEY = 'src/server.key', r = await contestable(t, [continued(OTHER, ['withdrawn'])], { batch: f => {
    mkdirSync(join(f.product, 'src'), { recursive: true }); writeFileSync(join(f.product, KEY), 'a placeholder, not a key\n');
    git(f.product, 'add', KEY); git(f.product, 'commit', '-qm', 'a file the snapshot leaves out');
    return sized([30000, 30000])(f);
  } });
  const [one, two] = objectionTo(1, 2).contested, objected = await r.object({ contested: [{ ...one, evidence: [{ path: KEY, lines: [1, 1] }] }, two] });
  assert.equal(objected.second.outcome, 'partly-answered', JSON.stringify(objected));
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'escalated'], [highOf(2), 'withdrawn']]);
  assert.match(r.reasonOf(1), /^not obtained: .*outside the snapshot/);
  assert.deepEqual(r.s.callsOf().slice(2).map(call => call.argv.at(-2)), [OTHER]);
});

// Two writes of the external state for each continuation: its launch, then its result.
for (const [when, nth, launched, why] of [['between two continuations', 2, 3, /^not obtained: .*no continuation/], ['during the second continuation', 3, 3, /^not obtained: .*stopped/]]) test(`a kill ${when}: nothing is resumed, the answer obtained stands, and the settlement counts each continuation once`, async t => {
  const r = await contestable(t, [continued(THREAD, ['withdrawn']), continued(OTHER, ['withdrawn'])]);
  await killedAfter(t, r, nth, { call: 'objectExternal', objection: objectionTo(1, 2) });
  assert.match(refusal(await r.object(objectionTo(1, 2))).reason, /already objected/);
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'withdrawn'], [highOf(2), 'escalated']]);
  assert.match(r.reasonOf(2), why);
  assert.equal(r.s.callsOf().length, launched);
  const { external } = committedAndSettled(r);
  assert.equal(external.problem, undefined);
  assert.deepEqual(external.calls.map(({ call, part, outcome }) => [call, part, outcome]), [['first', 1, 'answered'], ['first', 2, 'answered'], ['second', 1, 'answered'], ...(nth === 3 ? [['second', 2, 'stopped']] : [])]);
  assert.equal(external.calls[2].usage.input, USAGE.input_tokens, 'a continuation counts its own usage, not its thread\'s total');
});

const withSecond = (state, part, change) => { const key = `code-1-second-p${part}`, call = state.calls[key]; return { ...state, calls: { ...state.calls, [key]: { ...call, result: { ...call.result, message: change(call.result.message) } } } }; };
const foreignAnswer = message => ({ ...message, answers: message.answers.map(entry => ({ ...entry, id: highOf(1) })) });
test('a saved second answer is validated again before it is judged after a kill', async t => {
  const r = await contestable(t, [continued(THREAD, ['withdrawn']), continued(OTHER, ['withdrawn'])]);
  await killedAfter(t, r, 4, { call: 'objectExternal', objection: objectionTo(1, 2) });
  r.rewrite(state => withSecond(state, 2, foreignAnswer));
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'withdrawn'], [highOf(2), 'escalated']]);
  assert.match(r.reasonOf(2), /^invalid: /); assert.equal(r.s.callsOf().length, 4);
});

const CHANGED_SECOND = {
  'no longer valid for its call': [foreignAnswer, /second answer of code brief attempt 1.*call 2 of 2: invalid/],
  'still valid with another answer': [message => ({ ...message, answers: message.answers.map(entry => ({ ...entry, answer: 'lowered' })) }), /second answer of code brief attempt 1.*call 2 of 2: .*recorded results/],
  'without the finding it first raised': [message => ({ ...message, findings: [] }), /second answer of code brief attempt 1.*call 2 of 2: .*recorded results/, { fresh: true }],
};
for (const [name, [change, said, extra]] of Object.entries(CHANGED_SECOND)) test(`the settlement names a saved second answer changed after it was judged: ${name}`, async t => {
  const r = await contestable(t, [continued(THREAD, ['withdrawn']), continued(OTHER, ['withdrawn'], extra)]);
  await objectedWith(r, 1, 2);
  finalAs(await r.judge(), 'second-answer');
  r.rewrite(state => withSecond(state, 2, change));
  const settled = committedAndSettled(r);
  assert.equal(settled.status, 'review'); assert.match(settled.external.problem ?? '', said);
});

test('a path that changed after the continuations is not judged; restored, the answers are', async t => {
  const r = await contestable(t, [continued(THREAD, ['withdrawn']), continued(OTHER, ['withdrawn'])]);
  await objectedWith(r, 1, 2);
  const file = join(r.f.product, pathOf(2)), kept = readFileSync(file);
  writeFileSync(file, `${kept}// changed\n`);
  assert.match(refusal(await r.judge()).reason, /f2\.js.*changed since the brief/);
  writeFileSync(file, kept);
  finalAs(await r.judge(), 'second-answer');
});

const GONE = { ...LOST, 'the claim superseded after a saved report was damaged': async r => { r.rewrite(state => withReport(state, 2, report => ({ ...report, filesRead: [] }))); await r.route('architect', { tickets: ['T-01'] }); },
  'a saved report damaged': r => r.rewrite(state => withReport(state, 2, report => ({ ...report, filesRead: [] }))) };
for (const [name, lose] of Object.entries(GONE)) test(`an objection to a split review sends nothing when its saved calls no longer stand, and its findings go to the owner: ${name}`, async t => {
  const r = await contestable(t, [continued(THREAD, ['withdrawn'])]);
  await lose(r);
  const objected = await objectedWith(r, 1);
  assert.deepEqual(r.results(), [], 'nothing is final before the PM judges it');
  finalAs(await r.judge(), 'no-second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'escalated'], [highOf(2), 'accepted-by-author']]);
  assert.match(r.reasonOf(1), /^not obtained: /); assert.equal(r.s.callsOf().length, 2);
});
for (const [name, lose] of Object.entries(GONE)) test(`after the continuations, a split review whose saved calls no longer stand is judged as not obtained: ${name}`, async t => {
  const r = await contestable(t, [continued(THREAD, ['withdrawn']), continued(OTHER, ['withdrawn'])]);
  await objectedWith(r, 1, 2);
  await lose(r);
  finalAs(await r.judge(), 'no-second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'escalated'], [highOf(2), 'escalated']]);
  assert.match(r.reasonOf(1), /^not obtained: /); assert.doesNotMatch(r.reasonOf(1), /nothing was sent/);
});

// ADR 0012 decision 18: which reviewer is routed first does not decide whether a lost claim is the batch's timeout.
for (const [name, nth, lose] of [['the claim removed after a kill between two calls', 4, LOST['the claim removed']], ['the state file removed after a kill during the second call', 5, LOST['the whole external state file removed']]])
  test(`a lost claim of code makes Architect internal when it is routed first: ${name}`, async t => {
    const r = await routed(t, { calls: [...both(), answered()] });
    await killedAfter(t, r, nth);
    lose(r);
    const launched = r.s.callsOf().length;
    assert.match((await r.route('architect', { tickets: ['T-01'] })).fallback, /\(batch-failure\).*code's brief 1 failed as timeout/);
    assert.match((await r.route()).fallback, /no claim accounts for/);
    assert.equal(r.s.callsOf().length, launched);
  });

test('a call holds the diff of a file its ticket shares with a ticket of another call', async t => {
  const r = await routed(t), { made } = reviewBrief({ ...r.f.common, reviewer: 'code', pathDiffs: true });
  const snapshot = makeSnapshot({ productRoot: r.f.product, teamRoot: r.f.root, dir: join(r.base, 'snapshot') });
  const input = payloadInput(made, { instance: r.f.root, snapshot, setting: r.setting });
  assert.deepEqual(input.tickets.map(entry => entry.sharedPaths), [[], []]);
  const owner = { ...input.tickets[0], changedPaths: [], flaggedFiles: [], sharedPaths: [pathOf(1)] };
  const { parts } = splitPayloads({ ...input, maxPromptBytes: 80000, tickets: [owner, input.tickets[1]] });
  assert.deepEqual(parts.map(part => part.ids), [['T-01'], ['T-02']]);
  assert.deepEqual(parts.map(part => part.payload.buffer.toString('utf8').includes(`diff --git a/${pathOf(1)} `)), [true, false]);
});

test('merged reports keep every row and finding, and a file one call read counts as read', () => {
  const report = (n, read, residualRisk) => ({ schemaVersion: 2, reviewer: 'code', briefDigest: 'sha256:brief', filesRead: [{ path: 'shared.js', read }, { path: `f${n}.js`, read: true }],
    rules: [{ rule: 'r', ticket: `T-0${n}` }], items: [{ ticket: `T-0${n}` }], findings: [{ id: `C-T-0${n}-1` }], residualRisk, readBeyondPrompt: ['seen.js', `s${n}.js`] });
  assert.deepEqual(mergeReports([report(1, false, 'one'), report(2, true, ' ')]), { schemaVersion: 2, reviewer: 'code', briefDigest: 'sha256:brief',
    filesRead: [{ path: 'shared.js', read: true }, { path: 'f1.js', read: true }, { path: 'f2.js', read: true }], rules: [{ rule: 'r', ticket: 'T-01' }, { rule: 'r', ticket: 'T-02' }],
    items: [{ ticket: 'T-01' }, { ticket: 'T-02' }], findings: [{ id: 'C-T-01-1' }, { id: 'C-T-02-1' }], residualRisk: 'one', readBeyondPrompt: ['seen.js', 's1.js', 's2.js'] });
});

// The reviewed batch committed and settled; `rows` are the meter's rows of its internal reviewer calls.
function committedAndSettled(r, rows = []) {
  for (const entry of [r.f.resolve(), r.f.commit(undefined, { testOnlyBase: r.base })]) assert.equal(entry.errors, undefined, JSON.stringify(entry.errors));
  const metered = meterOf({ ...r.f, open: r.open, guardianBrief: r.guardianBrief }, [12000, 6000, 12000, 6000, 5000]), meter = withRow(metered, ...rows);
  const settled = settleBatch({ ...r.f.common, meter, rules: loadRetryRules({ teamRoot: r.f.kit, instanceRoot: r.f.root }), runId: r.open.runId });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  return settled;
}

// The open batch resealed with `setting` frozen, as a released kit freezes it, and the record of after naming it.
function frozenOn(f, setting) {
  const reseal = (file, change) => { const { digest: _old, ...body } = change(JSON.parse(f.read(file))); writeFileSync(join(f.root, file), JSON.stringify({ ...body, digest: digest(body) }, null, 2) + '\n'); };
  reseal(BATCH_FILE, batch => ({ ...batch, externalReviewer: { setting, digest: digest(setting) } }));
  const batchDigest = JSON.parse(f.read(BATCH_FILE)).digest;
  reseal(AFTER_FILE, after => ({ ...after, batchDigest }));
}

test('once a split review is final and archived, its schemas are removed and its streams and their index are kept', async t => {
  const r = await routed(t);
  frozenOn(r.f, r.setting);
  accepted(await r.route());
  for (const entry of [r.f.resolve(), r.f.commit()]) assert.equal(entry.errors, undefined, JSON.stringify(entry.errors));
  disposeRun(r.f.root, r.open.runId, r.base);
  rmSync(join(r.f.product, pathOf(1)));
  assert.equal(externalOf(join(r.f.root, 'batches', r.open.runId, 'external.json'), r.open.runId, true, JSON.parse(r.f.read(`batches/${r.open.runId}/reviews.json`)).entries).external.problem, undefined, 'the archive alone shows both calls answered, whatever the product holds later');
  assert.deepEqual(readdirSync(join(r.f.root, 'reviews/external', r.open.runId, 'code-1')).sort(),
    ['first-p1-last.json', 'first-p1.jsonl', 'first-p1.stderr', 'first-p2-last.json', 'first-p2.jsonl', 'first-p2.stderr', 'first-parts.json']);
});

test('the schema and a left payload of a retried call are removed with the others, and the streams of both calls are kept', async t => {
  const r = await routed(t, { calls: [answered(), { session: true, events: turn(OTHER), last: 'not JSON' }, answered(OTHER)] });
  frozenOn(r.f, r.setting);
  accepted(await r.route());
  writeFileSync(reviewPaths({ instance: r.f.root, ...r.ids, part: 2, base: r.base }).retry.payload, 'left by a kill');
  for (const entry of [r.f.resolve(), r.f.commit()]) assert.equal(entry.errors, undefined, JSON.stringify(entry.errors));
  disposeRun(r.f.root, r.open.runId, r.base);
  assert.deepEqual(readdirSync(join(r.f.root, 'reviews/external', r.open.runId, 'code-1')).sort(),
    ['first-p1-last.json', 'first-p1.jsonl', 'first-p1.stderr', 'first-p2-last.json', 'first-p2.jsonl', 'first-p2.stderr', 'first-parts.json', 'retry-p2-last.json', 'retry-p2.jsonl', 'retry-p2.stderr']);
});

test('in a split review the PM accepts a kept finding of one call and an unanswered one of another, and the saved answers still give that verdict', async t => {
  const r = await contestable(t, [continued(THREAD, ['kept']), FAILED]), objected = await objectedWith(r, 1, 2);
  assert.match(objected.second.answers[0], new RegExp(`^${highOf(1)} kept: `)); assert.match(objected.second.answers[1], new RegExp(`^${highOf(2)} unanswered: not obtained: `));
  assert.ok(objected.next.includes(`--accept ${highOf(1)} --accept ${highOf(2)}`), objected.next);
  const final = await r.judge([highOf(1), highOf(2)]);
  finalAs(final, 'second-answer');
  assert.deepEqual(r.results(), [[highOf(1), 'accepted-by-author'], [highOf(2), 'accepted-by-author']]);
  assert.deepEqual(r.f.lines('reviews/findings.jsonl').map(line => line.contested), ['kept', 'unanswered']);
  const archived = join(r.f.root, ARCHIVE, r.open.runId);
  mkdirSync(archived, { recursive: true }); writeFileSync(join(archived, 'reviews.json'), r.f.read(VERDICTS_FILE));
  const [kept, unanswered] = earlierFindings(r.f.root, 'code', [1, 2].map(n => ({ runId: r.open.runId, ticket: idOf(n) })));
  assert.deepEqual([kept.lastWord, 'noAnswer' in kept], ['the reviewer kept it', false]);
  assert.match(unanswered.noAnswer, /^not obtained: /); assert.equal('lastWord' in unanswered, false);
  const { external } = externalOf(join(r.f.root, EXTERNAL_FILE), r.open.runId, true, verdictsOf(r.f.root, r.open.runId), JSON.parse(r.f.read(VERDICTS_FILE)).reviews);
  assert.equal(external.problem, undefined);
});

test('a partly answered split review whose findings go to the owner: the kept one carries the last word, the unanswered one says why none came', async t => {
  const r = await contestable(t, [continued(THREAD, ['kept']), FAILED]);
  await objectedWith(r, 1, 2);
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(r.f.lines('reviews/findings.jsonl').map(line => [line.result, line.contested]), [['escalated', undefined], ['escalated', undefined]]);
  const archived = join(r.f.root, ARCHIVE, r.open.runId);
  mkdirSync(archived, { recursive: true }); writeFileSync(join(archived, 'reviews.json'), r.f.read(VERDICTS_FILE)); writeFileSync(join(archived, 'external.json'), r.f.read(EXTERNAL_FILE));
  const [kept, unanswered] = earlierFindings(r.f.root, 'code', [1, 2].map(n => ({ runId: r.open.runId, ticket: idOf(n) })));
  assert.deepEqual([kept.lastWord, 'noAnswer' in kept], ['the reviewer kept it', false]);
  assert.match(unanswered.noAnswer ?? '', /^not obtained: /); assert.equal('lastWord' in unanswered, false);
});
