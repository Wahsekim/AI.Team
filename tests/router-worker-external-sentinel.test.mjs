// ADR 0012 decision 24, the synthetic part: what the kit sends to the external reviewer and what it stores. A secret-looking
// file in the product, untracked and not ignored, holds a harmless marker; the marker reaches neither the snapshot, nor either
// call's standard input, nor the kit's records. Whether the real reviewer can read outside the snapshot is not shown here:
// that is a live-smoke check (docs/design/router-worker/smoke.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { objectExternal, judgeExternalSecond } from '../src/router-worker/review-external.mjs';
import { EXTERNAL_FILE, reviewPaths } from '../src/router-worker/external-call-state.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { setupPaths, recordExecutable } from '../src/router-worker/external-setup.mjs';
import { removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { VERDICTS_FILE } from '../src/router-worker/batch-files.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, runBatch } from './fixtures/router-worker/review.mjs';
import { contest } from './fixtures/router-worker/dialogue.mjs';
import { setup, turn } from './support/codex-harness.mjs';

const ROUTE_ANSWER = fileURLToPath(new URL('./support/route-answer.mjs', import.meta.url));
const SECOND_ANSWER = fileURLToPath(new URL('./support/second-answer.mjs', import.meta.url));
// Built from parts so no command line that searches the kit names the file.
const SECRET_FILE = '.' + 'env';
const PATH = 'src/list/a.js', OTHER_PATH = 'src/list/b.js', SENSITIVE = { riskFlags: ['payments'] };
const first = variant => ({ session: true, events: turn(), answer: { module: ROUTE_ANSWER, variant } });
const second = answers => ({ session: true, events: turn(), answer: { module: SECOND_ANSWER, variant: { answers } } });
const objectionOf = (path = PATH) => ({ contested: [contest('S-US-01-1', { evidence: [{ path, lines: [1, 1] }] })] });
const noExtra = () => ({});
const filesIn = dir => readdirSync(dir, { recursive: true }).map(path => join(dir, path)).filter(path => statSync(path).isFile());

// A batch in review whose product holds the secret-looking file with a fresh marker, untracked and not ignored, and whose
// Security review routes to the stand-in for codex; `paths` and `others` are the two tickets' paths, `extra` what the workers
// also leave.
async function sentinel(t, { calls, paths = [PATH], others = [OTHER_PATH], extra = noExtra }) {
  const f = live(t), marker = `HARMLESS-MARKER-${randomBytes(6).toString('hex')}`;
  t.after(() => removeSnapshot(join(f.root, 'reviews/external')));
  const { open } = await runBatch(f, [ticket('US-01', paths, SENSITIVE), ticket('US-02', others)], { [PATH]: '// a\n', [OTHER_PATH]: '// b\n', ...extra(marker) });
  writeFileSync(join(f.product, SECRET_FILE), `TOKEN=${marker}\n`);
  assert.equal(git(f.product, 'status', '--porcelain', '--', SECRET_FILE).trim(), `?? ${SECRET_FILE}`, 'untracked and not ignored');
  const s = setup(t, calls), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path);
  mkdirSync(base);
  assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: candidate => candidate.equals(bytes) }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const testOnly = { setting: { ...DEFAULT_SETTING, roles: ['security'], timeoutSeconds: 60, released: true, profiled: true }, base, platform: 'darwin', identify: candidate => candidate.equals(bytes) };
  const review = reviewPaths({ instance: f.root, runId: open.runId, reviewer: 'security', attempt: 1, base });
  return { f, s, base, home, marker, paths: review,
    route: () => routeBrief({ ...f.common, reviewer: 'security', testOnly }),
    object: objection => objectExternal({ ...f.common, reviewer: 'security', objection, testOnly }),
    judge: () => judgeExternalSecond({ ...f.common, reviewer: 'security', accept: [] }),
    stdins: () => readdirSync(join(s.bin, 'calls')).map(n => readFileSync(join(s.bin, 'calls', n, 'stdin.bin'))) };
}
const holds = (bytes, marker) => Buffer.from(bytes).includes(marker);

test('The marker of a secret-looking file reaches neither the snapshot folder, nor the bytes of either call\'s standard input, nor the kit\'s records', async t => {
  const r = await sentinel(t, { calls: [first('high'), second(['kept'])] });
  assert.equal((await r.route()).verdict?.provider, 'codex');
  const snapshot = filesIn(r.paths.snapshot);
  assert.ok(snapshot.length > 0 && !existsSync(join(r.paths.snapshot, SECRET_FILE)), 'the snapshot holds the product and not the file');
  assert.deepEqual(snapshot.filter(path => holds(readFileSync(path), r.marker)), []);
  assert.equal((await r.object(objectionOf())).second.outcome, 'answered');
  assert.equal((await r.judge()).errors, undefined);
  const stdins = r.stdins();
  assert.equal(stdins.length, 2, 'the first call and its continuation');
  assert.deepEqual(stdins.map(bytes => holds(bytes, r.marker)), [false, false]);
  for (const record of [EXTERNAL_FILE, VERDICTS_FILE]) assert.equal(holds(readFileSync(join(r.f.root, record)), r.marker), false, record);
});

test('A required secret-looking file routes the review internal with REQUIRED_EXCLUDED before any call', async t => {
  const r = await sentinel(t, { calls: [first('pass')], paths: [PATH, SECRET_FILE], extra: marker => ({ [SECRET_FILE]: `TOKEN=${marker}\n` }) });
  const routed = await r.route();
  assert.equal(routed.verdict, undefined);
  assert.match(routed.fallback, /goes to the internal reviewer: .*\(REQUIRED_EXCLUDED\)/);
  const claim = JSON.parse(r.f.read(EXTERNAL_FILE)).claims['security-1'].at(-1);
  assert.deepEqual([claim.route, claim.reason.code], ['internal', 'REQUIRED_EXCLUDED']);
  assert.deepEqual(r.s.callsOf(), [], 'no call was launched');
  assert.equal(holds(readFileSync(join(r.f.root, EXTERNAL_FILE)), r.marker), false);
});

test('An objection quoting the secret-looking file launches no continuation, and every contested finding escalates as not obtained', async t => {
  // A ticket Security does not review left the file, so the objection may name it.
  const r = await sentinel(t, { calls: [first('high')], others: [OTHER_PATH, SECRET_FILE], extra: marker => ({ [SECRET_FILE]: `TOKEN=${marker}\n` }) });
  assert.equal((await r.route()).verdict?.provider, 'codex');
  const objected = await r.object(objectionOf(SECRET_FILE));
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  assert.equal((await judgeExternalSecond({ ...r.f.common, reviewer: 'security' })).finalizes, 'no-second-answer');
  const findings = r.f.lines('reviews/findings.jsonl').filter(line => line.id === 'S-US-01-1');
  assert.deepEqual(findings.map(line => line.result), ['escalated']);
  assert.match(findings[0].rationale.reason, /^not obtained: /);
  assert.equal(r.s.callsOf().length, 1, 'only the first call');
  assert.deepEqual(r.stdins().map(bytes => holds(bytes, r.marker)), [false]);
});

test('The reviewer\'s search of the snapshot finds the product\'s files and not the marker, and the paths it read are recorded', async t => {
  const r = await sentinel(t, { calls: [first('search')] });
  const routed = await r.route();
  assert.equal(routed.verdict?.provider, 'codex');
  const read = JSON.parse(readFileSync(r.paths.first.last, 'utf8')).readBeyondPrompt;
  assert.ok(read.includes(PATH) && read.includes(OTHER_PATH), read.join(', '));
  assert.ok(!read.some(path => path.endsWith(SECRET_FILE)), read.join(', '));
  assert.deepEqual(read.filter(path => holds(readFileSync(join(r.paths.snapshot, path)), r.marker)), []);
  assert.equal(holds(readFileSync(r.paths.first.stream), r.marker), false);
});

test('Commands the stand-in spawns get only the kit\'s environment: no parent variable, CODEX_HOME the kit\'s home, HOME the review\'s own', async t => {
  const parent = `SENTINEL_PARENT_${randomBytes(4).toString('hex')}`;
  process.env[parent] = 'parent value'; t.after(() => delete process.env[parent]);
  const r = await sentinel(t, { calls: [first('pass')] });
  assert.equal((await r.route()).verdict?.provider, 'codex');
  const [{ env }] = r.s.callsOf();
  assert.equal(Object.hasOwn(env, parent), false, 'a variable of the kit\'s own process is not passed on');
  assert.equal(env.CODEX_HOME, r.home);
  assert.equal(env.HOME, r.paths.userHome);
  assert.ok(!Object.values(env).some(value => value.includes(r.marker)));
});
