// The context reading a batch seals when it opens (docs/kit-signals.md, "context-budget"): the serving kit's own
// scripts/measure-context.sh, its sets mapped to typed keys. Synthetic teams only: the names and paths below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contextReading } from '../src/router-worker/context-reading.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { live, ticket, batchOf } from './fixtures/router-worker/review.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const temporary = t => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'context-reading-'))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

// A two-root team bootstrapped from a copy of this kit, with a stand-in roster, role files and one wrapper, as tests/measure-context.test.mjs builds one.
function team(t) {
  const root = temporary(t), kit = join(root, 'kit');
  for (const path of execFileSync('git', ['-C', ROOT, 'ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n')
    .filter(path => path && (path === 'docs/design/router-worker/batch.md' || !/^(tests|docs\/design|\.github)\//.test(path)))) {
    mkdirSync(dirname(join(kit, path)), { recursive: true }); cpSync(join(ROOT, path), join(kit, path));
  }
  const boot = spawnSync('bash', [join(kit, 'scripts/bootstrap-team.sh'), '--mode', 'router-worker', '--project-name', 'Meter Fixture', root], { encoding: 'utf8' });
  assert.equal(boot.status, 0, boot.stdout + boot.stderr);
  mkdirSync(join(root, '.claude/agents'), { recursive: true });
  writeFileSync(join(root, '.claude/agents/meter-fixture-worker-exec.md'), '---\nname: "meter-fixture-worker-exec"\n---\n\nRead agents/worker-exec.md and profiles/stack.md.\n');
  writeFileSync(join(root, 'profiles/team-mode.json'), JSON.stringify({ mode: 'router-worker', status: 'live' }));
  for (const name of ['roster', 'worker-exec', 'worker-check', 'worker-guard', 'router-worker-contract']) writeFileSync(join(root, `agents/${name}.md`), `# ${name}\n`);
  return root;
}
// A stand-in for measure-context.sh that prints `text` and runs `then` after it.
const stub = (t, text, then = '') => { const path = join(temporary(t), 'measure.sh'); writeFileSync(path, `cat <<'EOF'\n${text}\nEOF\n${then}\n`); return path; };
const set = (label, tokens, budget) => `== ${label} ==\n  ${tokens * 4} bytes ~${tokens} tok  some/file.md\n  TOTAL ~${tokens} tokens (budget ${budget})\n  PASS - ${label} within budget\n`;
const keysOf = reading => reading.sets.map(entry => entry.key).sort();

test('the real script on a live team gives one set per key: pm, runbook, each duty and each wrapper, with tokens and budget', t => {
  const root = team(t), reading = contextReading(root);
  assert.equal(reading.problem, undefined, reading.problem);
  assert.deepEqual(keysOf(reading), ['duty:check', 'duty:exec', 'duty:guard', 'pm', 'runbook', 'wrapper:.claude/agents/meter-fixture-worker-exec.md']);
  for (const entry of reading.sets) assert.ok(Number.isSafeInteger(entry.tokens) && entry.tokens > 0 && Number.isSafeInteger(entry.budget), JSON.stringify(entry));
  assert.equal(reading.sets.find(entry => entry.key === 'duty:exec').budget, 5000);

  writeFileSync(join(root, 'profiles/context-budget.json'), JSON.stringify({ pm: 100 }));
  const over = contextReading(root);
  assert.equal(over.problem, undefined, 'a set over its budget is a reading, not a problem');
  const pm = over.sets.find(entry => entry.key === 'pm');
  assert.ok(pm.budget === 100 && pm.tokens > 100, JSON.stringify(pm));

  writeFileSync(join(root, 'profiles/context-budget.json'), '{"pm": 100,');
  assert.deepEqual(Object.keys(contextReading(root)), ['problem']);
  assert.match(contextReading(root).problem, /^FAIL - context-budget: profiles\/context-budget\.json is not valid JSON/);

  rmSync(join(root, 'profiles/context-budget.json')); rmSync(join(root, 'kit/agents/pm.md'));
  assert.match(contextReading(root).problem, /^RESULT: CONTEXT-MEASUREMENT-INCOMPLETE/);
});

test('output the reading cannot trust is one problem line and no sets', t => {
  const ok = 'RESULT: CONTEXT-BUDGETS-OK';
  const cases = [
    [`${set('PM wake set', 10, 20)}${set('Some other set', 10, 20)}${ok}`, /unknown set "Some other set"/],
    [`${set('PM wake set', 10, 20)}${set('PM wake set', 12, 20)}${ok}`, /measured twice: pm/],
    [set('PM wake set', 10, 20), /no RESULT line/],
    [`== PM wake set ==\n${ok}`, /no TOTAL line: pm/],
    [`${set('PM wake set', 10, 20)}RESULT: SOMETHING-ELSE`, /^RESULT: SOMETHING-ELSE$/],
  ];
  for (const [text, problem] of cases) {
    const reading = contextReading(ROOT, { script: stub(t, text) });
    assert.deepEqual(Object.keys(reading), ['problem'], text);
    assert.match(reading.problem, problem, text);
    assert.doesNotMatch(reading.problem, /\n/);
  }
  const good = contextReading(ROOT, { script: stub(t, `${set('PM wake set', 30, 20)}${set('Worker read set (.claude/agents/x.md)', 5, 20)}RESULT: CONTEXT-BUDGET-EXCEEDED (1 set(s))`) });
  assert.deepEqual(good, { sets: [{ key: 'pm', tokens: 30, budget: 20 }, { key: 'wrapper:.claude/agents/x.md', tokens: 5, budget: 20 }] });
});

test('the reading does not depend on what the caller\'s shell would have bash source first', t => {
  const startup = join(temporary(t), 'startup.sh'), before = process.env.BASH_ENV;
  writeFileSync(startup, 'exit 0\n');
  process.env.BASH_ENV = startup;
  t.after(() => { if (before === undefined) delete process.env.BASH_ENV; else process.env.BASH_ENV = before; });
  assert.deepEqual(contextReading('.', { script: stub(t, `${set('PM wake set', 10, 100)}RESULT: CONTEXT-BUDGETS-OK`) }), { sets: [{ key: 'pm', tokens: 10, budget: 100 }] });
});

test('a script that does not finish in time, or prints past the output limit, gives a problem', t => {
  const slow = contextReading(ROOT, { script: stub(t, set('PM wake set', 10, 20), 'exec sleep 5'), timeout: 300 });
  assert.match(slow.problem, /no answer within 300 ms/);
  const loud = contextReading(ROOT, { script: stub(t, '', 'head -c 2000000 /dev/zero | tr "\\0" x') });
  assert.match(loud.problem, /could not be read/);
});

test('a batch that opens seals its context reading in its record', async t => {
  const f = live(t);
  // The fixture's kit copy leaves docs/design out; the runbook is a set the script measures.
  mkdirSync(join(f.kit, 'docs/design/router-worker'), { recursive: true });
  cpSync(join(ROOT, 'docs/design/router-worker/batch.md'), join(f.kit, 'docs/design/router-worker/batch.md'));
  const started = performance.now(), alone = contextReading(f.root);
  t.diagnostic(`one reading of the fixture team took ${Math.round(performance.now() - started)} ms`);
  assert.equal(alone.problem, undefined, alone.problem);
  const open = await f.before(batchOf(ticket('TK-1', ['src/a.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  const sealed = JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8')).readings.context;
  assert.equal(sealed.problem, undefined, sealed.problem);
  assert.ok(sealed.sets.length >= 3);
  for (const { key } of sealed.sets) assert.match(key, /^(pm|runbook|duty:(exec|check|guard)|wrapper:\.claude\/agents\/[^/]+\.md)$/);
  assert.ok(['pm', 'runbook', 'duty:exec'].every(key => sealed.sets.some(entry => entry.key === key)));
  assert.deepEqual(open.readings.context, sealed);
});

test('a batch opens with a problem reading when the script cannot measure the team', async t => {
  const f = live(t);
  writeFileSync(join(f.root, 'profiles/context-budget.json'), '[1]');
  const open = await f.before(batchOf(ticket('TK-1', ['src/a.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  const sealed = JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8')).readings.context;
  assert.deepEqual(Object.keys(sealed), ['problem']);
  assert.match(sealed.problem, /FAIL - context-budget: profiles\/context-budget\.json must be a JSON object/);
});
