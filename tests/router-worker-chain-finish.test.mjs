// `rw-batch.mjs finish` as the PM runs it, on a batch `close` took to its prompts: from the reviewers' answers to the settlement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { edits, engineRun } from './fixtures/router-worker/review.mjs';
import { TWO, json, cli, close, keep, returned, engineMetered, briefed, answered, finish, finishLine, sessionOf, pastIn, HIGH, LOW } from './fixtures/router-worker/chain.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs';
const commits = f => Number(git(f.product, 'rev-list', '--count', 'HEAD'));
const ledger = (f, word) => f.ledger().split('\n').filter(line => line.includes(` ${word}`)).length;
const kept = (f, runId, name) => json(f, `batches/${runId}/${name}`);
const ready = async (t, options) => { const batch = await briefed(t, options); assert.equal(batch.closed.status, 0, batch.closed.stderr + batch.closed.stdout); return batch; };

// Every file of a team but the kit and the logs of the chain, by its path.
const filesOf = (root, at = '') => readdirSync(join(root, at), { withFileTypes: true }).flatMap(entry => { const path = join(at, entry.name);
  return ['kit', '.rw-chain'].includes(path) ? [] : entry.isDirectory() ? filesOf(root, path) : entry.isFile() ? [[path, readFileSync(join(root, path), 'utf8')]] : []; });

test('a clean batch is judged, committed, measured and settled, and its records are those the single commands write', async t => {
  const { f, runId } = await ready(t), agent = answered(f, LOW), saved = `${f.base}-saved`, before = commits(f);
  t.after(() => rmSync(saved, { recursive: true, force: true })); cpSync(f.base, saved, { recursive: true, verbatimSymlinks: true });
  // One instant for every record and commit of both runs, so that they can be compared byte for byte.
  const now = new Date(Date.now() + 1000).toISOString(), clock = join(saved, 'clock.mjs');
  writeFileSync(clock, `const Real = Date, now = Real.parse(${JSON.stringify(now)});\nglobalThis.Date = class extends Real { constructor(...given) { super(...(given.length ? given : [now])); } static now() { return now; } };\n`);
  const env = { CLAUDE_CONFIG_DIR: f.base, NODE_OPTIONS: `--import=${pathToFileURL(clock)}`, GIT_AUTHOR_DATE: now, GIT_COMMITTER_DATE: now };
  const run = cli(f, finishLine(f, runId, '--review', `code=${agent}`), env);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  for (const line of [/^finish .*: DONE/, /review-code +done now: verdict accepted, attempt 1.*low findings 1/, /resolve +done now: held none; 2 to commit/, /commit +done now: T-1 [0-9a-f]{8}, T-2 [0-9a-f]{8} on /, /settle +done now: status clear; T-1 \d+ of \d+/, /\(lifecycle-entry\.mjs\): code attempt 1 \(no entry\)$/m, /exit 0$/m]) assert.match(run.stdout, line);
  assert.equal(commits(f) - before, 2);
  const chained = filesOf(f.root), head = git(f.product, 'rev-parse', 'HEAD');
  for (const name of readdirSync(f.base)) rmSync(join(f.base, name), { recursive: true, force: true });
  cpSync(saved, f.base, { recursive: true, verbatimSymlinks: true }); assert.equal(commits(f), before);
  const meter = join(f.base, 'METER.json'), hand = (...args) => { const done = cli(f, args, env); assert.equal(done.status, 0, `${args[1]}: ${done.stderr}`); return done; };
  hand(BATCH, 'review', '--reviewer', 'code', '--agent', agent, '--instance', '.'); hand(BATCH, 'resolve', '--instance', '.'); hand(BATCH, 'commit', '--instance', '.');
  writeFileSync(meter, hand('kit/scripts/measure-spawn.mjs', sessionOf(f), '--json').stdout); hand(BATCH, 'settle', meter, '--instance', '.', '--run', runId, '--receipt');
  assert.equal(git(f.product, 'rev-parse', 'HEAD'), head);
  assert.deepEqual(chained.map(([path]) => path), filesOf(f.root).map(([path]) => path));
  for (const [i, [path, text]] of filesOf(f.root).entries()) assert.equal(chained[i][1], text, path);
});

test('finish killed after each step goes on at the next one, and nothing is done twice', async t => {
  const { f, runId } = await ready(t), agent = answered(f), before = commits(f), hook = join(f.base, 'kill.mjs');
  writeFileSync(hook, "const [, script, command] = process.argv;\nif (process.env.KILL_AFTER && [command, script.split('/').at(-1)].includes(process.env.KILL_AFTER)) process.on('exit', () => process.kill(process.ppid, 'SIGKILL'));\n");
  const run = step => cli(f, finishLine(f, runId, '--review', `code=${agent}`), { CLAUDE_CONFIG_DIR: f.base, NODE_OPTIONS: `--import=${pathToFileURL(hook)}`, KILL_AFTER: step });
  const record = name => existsSync(join(f.root, `batches/${runId}/${name}`)) || existsSync(join(f.root, `rw-batch-${name}`));
  const seen = ['review', 'resolve', 'commit', 'measure-spawn.mjs', 'settle'].map(step => { const { status, stdout } = run(step); assert.deepEqual([status, stdout], [null, ''], step); return ['reviews.json', 'resolution.json', 'commit.json', 'settlement.json'].filter(record).length; });
  assert.deepEqual(seen, [1, 2, 3, 3, 4]);
  const tree = f.tree(), last = run('');
  assert.equal(last.status, 0, last.stderr + last.stdout); assert.match(last.stdout, /started no command/); assert.equal(f.tree(), tree);
  assert.equal(commits(f) - before, 2);
  assert.deepEqual(['RESOLVED', 'COMMITTED', 'SETTLED'].map(word => ledger(f, word)), [1, 1, 1]);
  assert.deepEqual(kept(f, runId, 'reviews.json').entries.filter(entry => !entry.finalizes).length, 1);
});

test('finish runs nothing before every step of close is done, and names the one that is not', async t => {
  const { f, runId } = await ready(t), agent = answered(f, () => null), first = finish(f, runId, '--review', `code=${agent}`);
  assert.equal(first.status, 2); assert.match(first.stdout, /STOPPED at review-code \(refused\)[\s\S]*close makes the next brief/); assert.match(first.stdout, /--review 'code=<agent id>'/);
  const tree = f.tree(), again = finish(f, runId, '--review', `code=${agent}`);
  assert.deepEqual([again.status, again.stdout], [2, '']); assert.match(again.stderr, /brief-code is not/); assert.equal(f.tree(), tree);
  assert.equal(close(f).status, 0);
  const entry = n => assert.equal(cli(f, ['kit/scripts/lifecycle-entry.mjs', 'open', '--instance', '.', '--role', 'code', '--name', 'review', '--brief', 'the batch', '--method', 'none', '--estimate', '9000', '--sub-decisions', '1', '--review', `${runId} code attempt ${n}`]).status, 0);
  entry(2); git(f.product, 'remote', 'add', 'origin', join(f.base, 'forge.git'));
  const silent = answered(f, report => report, { finished: null }), second = finish(f, runId, '--review', `code=${silent}`), after = () => finish(f, runId).stdout;
  assert.equal(second.status, 0, second.stderr + second.stdout); assert.match(second.stdout, /DONE, up to your push/); assert.match(second.stdout, new RegExp(`measure +done now.*\\n +measure warned: .*${silent}.*\\n settle`)); assert.match(second.stdout, /attempt 2/); assert.match(second.stdout, /code attempt 1 \(no entry\), code attempt 2 \(open as \[\d+\]\)/);
  assert.match(second.stdout, new RegExp(`push work if the owner approved it[\\s\\S]*finish --run ${runId} [^\\n]*--pushed "<remote>/<branch>"`));
  entry(1); const ledgerFile = join(f.root, 'agents/lifecycle.md'); writeFileSync(ledgerFile, f.read('agents/lifecycle.md').replaceAll('- Status: spawned', '- Status: completed')); assert.doesNotMatch(after(), /lifecycle entries/);
  const parts = f.read('agents/lifecycle.md').split(/^(?=## \[)/m), rotated = part => /^- Review: /m.test(part); mkdirSync(join(f.root, 'agents/archive'), { recursive: true });
  writeFileSync(join(f.root, 'agents/archive/lifecycle-2026-12.md'), parts.filter(rotated).join('')); writeFileSync(ledgerFile, parts.filter(part => !rotated(part)).join('')); assert.doesNotMatch(after(), /lifecycle entries/, 'a rotated entry is still an entry');
  // The archived answer of attempt 1 as one the external reviewer gave, with no entry.
  const reviews = join(f.root, `batches/${runId}/reviews.json`), record = JSON.parse(readFileSync(reviews, 'utf8')), { digest: _was, ...body } = record.entries[0], external = { ...body, provider: 'codex' };
  writeFileSync(reviews, JSON.stringify({ ...record, entries: [{ ...external, digest: digest(external) }, ...record.entries.slice(1)] }));
  rmSync(join(f.root, 'agents/archive/lifecycle-2026-12.md')); writeFileSync(ledgerFile, parts.join('').replaceAll(`- Review: ${runId} `, '- Notes: ')); const lacking = after(), command = /node \S*lifecycle-entry\.mjs external .*$/m.exec(lacking)?.[0];
  assert.match(lacking, /\(lifecycle-entry\.mjs\): code attempt 2 \(no entry\)\n/, 'the internal call alone is the PM\'s'); assert.match(lacking, /code attempt 1 \(no entry\): node /);
  const wrote = spawnSync('sh', ['-c', command], { cwd: f.root, encoding: 'utf8' }); assert.equal(wrote.status, 0, wrote.stderr); assert.doesNotMatch(after(), /code attempt 1/);
  assert.equal(recordDelivery({ ...f.common, runId, state: 'abandoned', note: 'fixture' }).errors, undefined); assert.match(after(), /: DONE\n[\s\S]*abandoned is on record/);
});

test('an archived batch with a damaged record is refused while another is open, which keeps its one objection', async t => {
  const { f, runId: X } = await ready(t, { tickets: [TWO[0]], files: edits(['src/list/a.js']) });
  assert.equal(finish(f, X, '--review', `code=${answered(f)}`).status, 0);
  assert.equal(recordDelivery({ ...f.common, runId: X, state: 'abandoned', note: 'fixture' }).errors, undefined);
  keep(f, await engineRun(f, [TWO[1]], edits(['src/list/b.js']), { runId: 'run-second' })); assert.equal(close(f).status, 0);
  assert.equal(finish(f, 'run-second', '--review', `code=${answered(f, HIGH('T-2'))}`).status, 2);
  for (const name of ['reviews.json', 'resolution.json', 'commit.json']) {
    const file = join(f.root, `batches/${X}/${name}`), whole = readFileSync(file), records = () => filesOf(f.root); writeFileSync(file, '{');
    const before = records(), run = finish(f, X, '--review', 'code=a1');
    assert.equal(run.status, 2, name); assert.match(run.stderr, new RegExp(`run-second.*${X}`), name); assert.deepEqual(records(), before); writeFileSync(file, whole);
  }
  assert.equal(finish(f, X).status, 0); assert.match(finish(f, 'run-second').stdout, /high-finding/);
});

test('a batch held whole is refused until abort archived it, then measured and settled', async t => {
  const { f, runId, engine } = await returned(t); engineMetered(engine); git(f.product, 'commit', '-q', '--allow-empty', '-m', 'someone else'); const before = commits(f);
  assert.equal(close(f, '--past', pastIn(close(f))).status, 0);
  const run = finish(f, runId);
  assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /Run abort, then finish again/); assert.equal(existsSync(join(f.root, 'batches')), false);
  assert.equal(cli(f, [BATCH, 'abort', '--instance', '.']).status, 0);
  const settled = finish(f, runId);
  assert.match(settled.stdout, /settle +done now: status/); assert.equal(kept(f, runId, 'settlement.json').stage, 'batch-settled'); assert.equal(commits(f), before);
});

test('a refusal of each step reaches standard error in its own words, with its exit code, and the same line goes on', async t => {
  const { f, runId } = await ready(t), file = join(f.product, 'src/list/a.js'), text = readFileSync(file), empty = join(f.base, 'empty');
  const failed = (step, exit, words, run) => { assert.equal(run.status, exit, run.stderr + run.stdout); assert.match(run.stderr, words); assert.match(run.stdout, new RegExp(`FAILED at ${step} \\(exit ${exit}\\)[\\s\\S]*command: node [\\s\\S]*-${step}\\.err[\\s\\S]*finish `)); };
  failed('review-code', 2, /no-such-agent/, finish(f, runId, '--review', 'code=no-such-agent'));
  const code = ['--review', `code=${answered(f)}`];
  cli(f, [BATCH, 'review', '--reviewer', 'code', '--agent', code[1].slice(5), '--instance', '.'], { CLAUDE_CONFIG_DIR: f.base }); writeFileSync(file, '// changed since\n');
  failed('resolve', 2, /changed since after/, finish(f, runId, ...code)); writeFileSync(file, text);
  cli(f, [BATCH, 'resolve', '--instance', '.']); git(f.product, 'commit', '-q', '--allow-empty', '-m', 'someone else');
  failed('commit', 2, /someone committed, or moved the branch/, finish(f, runId, ...code)); git(f.product, 'reset', '-q', '--soft', 'HEAD~1'); mkdirSync(empty);
  failed('measure', 1, /has no transcript/, cli(f, [BATCH, 'finish', '--run', runId, '--instance', '.', '--session', empty]));
  const pm = join(f.root, 'charter.md'), charter = readFileSync(pm); rmSync(pm);
  failed('settle', 2, /retry rules/, finish(f, runId, ...code)); writeFileSync(pm, charter);
  assert.equal(finish(f, runId, ...code).status, 0);
});

test('wrong arguments, a delivery argument of a wrong form among them, start nothing', async t => {
  const { f, runId } = await ready(t), tree = f.tree(), line = finishLine(f, runId).slice(2);
  const wrong = [['--pushed', 'work'], ['--pipeline', 'maybe'], ['--merged', ''], ['--note', 'x'], ['RESULT.json'], ['--run', runId], ['--review', 'code'], ['--review', 'code=a', '--review', 'code=b'], ['--past', 'resolve'], ['--not-verified'], ['--past', 'resolve:00000000', '--past', 'resolve:11111111']];
  for (const more of [...wrong.map(words => [...line, ...words]), line.slice(2), line.slice(0, 4)]) { const run = cli(f, [BATCH, 'finish', ...more]); assert.equal(run.status, 1, more.join(' ')); assert.match(run.stderr, /^usage:/); }
  for (const [more, reason] of [[['--review', 'architect=a1'], /architect/], [['--past', 'resolve:00000000'], /resolve:00000000/], [['--past', 'measure:00000000'], /measure:00000000/]]) {
    const run = finish(f, runId, ...more); assert.deepEqual([run.status, run.stdout], [2, ''], more.join(' ')); assert.match(run.stderr, reason); }
  assert.match(cli(f, [BATCH, 'finish', '--run', 'run-unknown', '--instance', '.', '--session', sessionOf(f)]).stderr, /finish: /);
  assert.match(cli(f, [BATCH, 'finish', '--run', runId, '--instance', '.', '--session', 'nowhere']).stderr, /--session nowhere does not exist/);
  assert.equal(f.tree(), tree);
});
