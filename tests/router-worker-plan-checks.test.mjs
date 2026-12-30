// The plan checks of a batch draft (docs/design/router-worker/batch-reference.md, "Plan checks"): suite-order and
// unnamed-reference, run by before and by rw-batch.mjs plan-check. Synthetic teams only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, rmSync, mkdtempSync, mkdirSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest } from '../src/loop/contracts.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { measuresOf } from '../src/router-worker/measures.mjs';
import { loadPlanChecks, runPlanChecks, hintLines, refusedLines } from '../src/router-worker/plan-checks.mjs';
import { live, ticket, batchOf, refusal } from './fixtures/router-worker/review.mjs';
import { archived, instanceWith } from './fixtures/router-worker/archive.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { stayAwake, AS_SESSION } from './support/awake.mjs';

stayAwake();
const SUITE = { paths: ['tests/setup.js', 'package.json'], words: ['autoload'] };
const configure = (f, config) => writeFileSync(join(f.root, 'profiles/plan-checks.json'), typeof config === 'string' ? config : JSON.stringify({ schemaVersion: 1, ...config }));
const sealed = f => JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8'));
const opened = async (f, batch) => { const record = await f.before(batch); assert.equal(record.errors, undefined, JSON.stringify(record.errors)); return record; };
// US-02 changes what the whole suite loads and comes before US-03, which does not depend on it; US-04 does.
const misordered = () => batchOf(ticket('US-01', ['src/a.js']), ticket('US-02', ['tests/setup.js']), ticket('US-03', ['src/b.js']), ticket('US-04', ['src/c.js'], { dependsOn: ['US-02'] }));
const ORDER_FINDING = { ticket: 'US-02', text: 'changes what the whole test suite loads; place it after US-03' };
const quiet = { mode: 'hint', applied: true, findings: [] }, unread = { mode: 'hint', applied: false, findings: [] };

test('suite-order in refuse mode refuses a suite-wide ticket placed before a ticket that does not depend on it, and names only that one', async t => {
  const f = live(t);
  configure(f, { suiteWide: SUITE, rules: { 'suite-order': 'refuse' } });
  const refused = refusal(await f.before(misordered()));
  assert.equal(refused.code, 'PLAN_CHECK_REFUSED');
  assert.match(refused.reason, /suite-order US-02: changes what the whole test suite loads; place it after US-03(?!,)/);
  assert.doesNotMatch(refused.reason, /US-04/, 'a ticket that depends on it may come after it');
  const fixed = batchOf(ticket('US-01', ['src/a.js']), ticket('US-03', ['src/b.js']), ticket('US-02', ['tests/setup.js']), ticket('US-04', ['src/c.js'], { dependsOn: ['us-02'] }));
  await opened(f, fixed);
  assert.deepEqual(sealed(f).planChecks['suite-order'], { mode: 'refuse', applied: true, findings: [] });
});

test('suite-order in hint mode opens the batch and seals the finding apart from the arguments and every brief', async t => {
  const f = live(t);
  configure(f, { suiteWide: SUITE, rules: { 'suite-order': 'hint' } });
  const record = await opened(f, misordered());
  assert.deepEqual(sealed(f).planChecks, { 'suite-order': { mode: 'hint', applied: true, findings: [ORDER_FINDING] }, 'unnamed-reference': quiet });
  assert.deepEqual(record.planChecks, sealed(f).planChecks);
  const args = JSON.stringify(record.args);
  for (const word of ['planChecks', 'suite-order', 'unnamed-reference', 'read-first-missing', 'place it after']) assert.ok(!args.includes(word), `${word} is not in the engine's arguments or a brief`);
});

test('a configured word in the goal or the acceptance makes a ticket suite-wide; with the default mode it is a hint', async t => {
  const f = live(t);
  configure(f, { suiteWide: { words: ['autoload'] } });
  await opened(f, batchOf(ticket('US-01', ['src/loader.js'], { acceptance: ['The Autoload map lists src/loader.js'] }), ticket('US-02', ['src/b.js'])));
  assert.deepEqual(sealed(f).planChecks['suite-order'], { mode: 'hint', applied: true, findings: [{ ticket: 'US-01', text: 'changes what the whole test suite loads; place it after US-02' }] });
});

test('suite-order off, or a batch with no suite-wide ticket, does not apply', async t => {
  const f = live(t);
  configure(f, { suiteWide: SUITE, rules: { 'suite-order': 'off' } });
  await opened(f, misordered());
  assert.deepEqual(sealed(f).planChecks['suite-order'], { mode: 'off', applied: false, findings: [] });
  const g = live(t);
  configure(g, { suiteWide: SUITE, rules: { 'suite-order': 'refuse' } });
  await opened(g, batchOf(ticket('US-01', ['src/a.js'])));
  assert.deepEqual(sealed(g).planChecks['suite-order'], { mode: 'refuse', applied: false, findings: [] });
});

test('with no configuration suite-order does not apply and unnamed-reference hints', async t => {
  const f = live(t);
  await opened(f, misordered());
  assert.deepEqual(sealed(f).planChecks, { 'suite-order': { mode: 'off', applied: false, findings: [] }, 'unnamed-reference': quiet });
});

test('suite-order lets a chain of dependents follow the suite-wide ticket, and a word counts only as a whole word', async t => {
  const f = live(t);
  configure(f, { suiteWide: { ...SUITE, words: ['load'] }, rules: { 'suite-order': 'refuse' } });
  const chain = batchOf(ticket('US-01', ['tests/setup.js']), ticket('US-02', ['src/a.js'], { dependsOn: ['US-01'] }), ticket('US-03', ['src/b.js'], { dependsOn: ['US-02'] }));
  await opened(f, chain);
  assert.deepEqual(sealed(f).planChecks['suite-order'], { mode: 'refuse', applied: true, findings: [] });
  const tickets = [{ id: 'US-01', goal: 'Download the invoices.', acceptance: ['The page reloads.'], paths: ['src/a.js'] }, { id: 'US-02', goal: 'Sort the list.', acceptance: ['Sorted.'], paths: ['src/b.js'] }];
  const config = { schemaVersion: 1, suiteWide: { words: ['load'] }, rules: { 'suite-order': 'refuse' } };
  assert.equal(runPlanChecks(tickets, config)['suite-order'].applied, false, 'Download and reloads do not hold the word load');
  assert.equal(runPlanChecks([{ ...tickets[0], goal: 'Change what tests load (setup).' }, tickets[1]], config)['suite-order'].findings.length, 1);
  assert.equal(runPlanChecks([{ ...tickets[0], goal: 'Vider la d\u00e9charge.' }, tickets[1]], { ...config, suiteWide: { words: ['charge'] } })['suite-order'].applied, false, 'a letter with an accent is a letter');
  const dense = [{ ...tickets[0], paths: ['tests/setup.js'] }, ...Array.from({ length: 40 }, (_, n) => ({ id: `US-${n + 10}`, goal: 'Tidy.', acceptance: ['Tidy.'], paths: [`src/${n}.js`], dependsOn: Array.from({ length: n }, (_, m) => `US-${m + 10}`) }))];
  const started = Date.now();
  assert.deepEqual(runPlanChecks(dense, { ...config, suiteWide: SUITE })['suite-order'].findings.map(found => found.ticket), ['US-01']);
  assert.ok(Date.now() - started < 2000, `40 tickets that each depend on all before them took ${Date.now() - started} ms`);
  const looped = [{ ...tickets[0], paths: ['tests/setup.js'] }, { ...tickets[1], dependsOn: ['US-02', 'US-03'] }, { id: 'US-03', goal: 'Tidy.', acceptance: ['Tidy.'], paths: ['src/c.js'], dependsOn: ['US-02'] }];
  assert.deepEqual(runPlanChecks(looped, { ...config, suiteWide: SUITE })['suite-order'].findings.map(found => found.text), ['changes what the whole test suite loads; place it after US-02, US-03'], 'a draft whose dependsOn loops is still judged');
});

test('a ticket whose text is not text is left to the check that names the field, and long text costs no more than its length', async t => {
  const f = live(t), wrong = batchOf(ticket('US-01', ['src/a.js']));
  wrong.tickets[0].goal = 42;
  const refused = refusal(await f.before(wrong));
  assert.match(refused?.reason ?? '', /goal/, JSON.stringify(refused));
  assert.doesNotMatch(refused.reason, /is not a function|split/);
  const started = Date.now(), long = [{ id: 'US-01', goal: `here ${'a'.repeat(200000)}`, acceptance: ['Done.'], paths: ['src/a.js'] }];
  assert.equal(runPlanChecks(long, { schemaVersion: 1 })['unnamed-reference'].findings.length, 1);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test('a malformed configuration refuses the batch with a message that names the file and the fix', async t => {
  const f = live(t);
  const cases = [
    ['{ not json', /profiles\/plan-checks\.json is not valid JSON/],
    [{ rules: { 'unnamed-reference': 'refuse' } }, /unnamed-reference.*off or hint/],
    [{ rules: { 'suite-order': 'refuse' } }, /suite-order.*needs suiteWide/],
    [{ suiteWide: { paths: [] } }, /suiteWide/],
    [{ suiteWide: { paths: ['/etc/passwd'] } }, /suiteWide/],
    [{ rules: { 'other-rule': 'hint' } }, /other-rule/],
    [{ rules: { constructor: 'hint' } }, /constructor is not a plan check/],
    [{ rules: { 'read-first-missing': 'refuse' } }, /read-first-missing.*off or hint/],
    [{ suiteWide: SUITE, extra: true }, /schemaVersion 1/],
  ];
  for (const [config, message] of cases) {
    configure(f, config);
    const refused = refusal(await f.before(batchOf(ticket('US-01', ['src/a.js']))));
    assert.equal(refused?.code, 'BATCH_REFUSED', JSON.stringify(config));
    assert.match(refused.reason, message);
    assert.match(refused.reason, /profiles\/plan-checks\.json/);
  }
});

test('unnamed-reference hints at a sentence that points without a path or a ticket id, and at quoted text to write that points', async t => {
  const f = live(t);
  const batch = batchOf(
    ticket('US-01', ['src/tags.js'], { goal: 'Add the tag list. The import is left to a later ticket.' }),
    ticket('US-02', ['docs/tags.md'], { acceptance: ["docs/tags.md opens with 'The tags are listed in this file.'"] }),
    ticket('US-03', ['src/list.js'], { goal: 'Sort the list. The import is left to US-09, a later ticket.', acceptance: ['Put the helper here: src/list/sort.js.', 'A follow-up of TRK#12 renames it.'] }));
  await opened(f, batch);
  assert.deepEqual(sealed(f).planChecks['unnamed-reference'], { mode: 'hint', applied: true, findings: [
    { ticket: 'US-01', text: 'points without a name: The import is left to a later ticket.' },
    { ticket: 'US-02', text: "text to write points without a name: 'The tags are listed in this file.'" }] });
});

test('unnamed-reference set to off seals no finding', async t => {
  const f = live(t);
  configure(f, { rules: { 'unnamed-reference': 'off' } });
  await opened(f, batchOf(ticket('US-01', ['src/tags.js'], { goal: 'Add the tag list here.' })));
  assert.deepEqual(sealed(f).planChecks['unnamed-reference'], { mode: 'off', applied: false, findings: [] });
});

test('CLI: before --receipt prints the hints', async t => {
  const f = live(t), file = join(f.base, 'batch.json');
  configure(f, { suiteWide: SUITE });
  writeFileSync(file, JSON.stringify(misordered()));
  const done = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'before', file, '--instance', f.root, '--receipt'], { ...AS_SESSION, encoding: 'utf8' });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.deepEqual(JSON.parse(done.stdout).planHints, ['suite-order US-02: changes what the whole test suite loads; place it after US-03']);
});

test('CLI: plan-check exits 0 with no finding or hints only, 1 when a refuse rule finds something, 2 on wrong arguments or an unreadable draft', t => {
  const f = live(t), draft = join(f.base, 'draft.json');
  const run = (...argv) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', ...argv], { encoding: 'utf8' });
  const check = batch => { writeFileSync(draft, JSON.stringify(batch)); return run(draft, '--instance', f.root); };
  const clean = check(batchOf(ticket('US-01', ['src/a.js'])));
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(JSON.parse(clean.stdout).planChecks['unnamed-reference'], quiet);
  configure(f, { suiteWide: SUITE });
  const hinted = check(misordered());
  assert.equal(hinted.status, 0, hinted.stderr);
  assert.deepEqual(JSON.parse(hinted.stdout).planChecks['suite-order'].findings, [ORDER_FINDING]);
  configure(f, { suiteWide: SUITE, rules: { 'suite-order': 'refuse' } });
  const refused = check(misordered());
  assert.equal(refused.status, 1, refused.stderr);
  assert.deepEqual(JSON.parse(refused.stdout).planChecks['suite-order'].findings, [ORDER_FINDING]);
  assert.match(refused.stderr, /^PLAN_CHECK_REFUSED suite-order /m, 'a refusal names its rule, which no hint and no clean run prints');
  assert.doesNotMatch(hinted.stderr + hinted.stdout + clean.stderr + clean.stdout, /PLAN_CHECK_REFUSED/);
  assert.equal(run('--instance', f.root, draft).status, 1, 'the draft may follow the flag: a caller that appends the sample last');
  const left = spawnSync('bash', ['-c', '"$0" "$@" 2>/dev/null | true; exit "${PIPESTATUS[0]}"', process.execPath, join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', draft, '--instance', f.root]);
  assert.equal(left.status, 1, 'a refusal keeps its exit code when the reader of its output has left');
  assert.equal(check(batchOf(ticket('US-03', ['src/b.js']), ticket('US-02', ['tests/setup.js']))).status, 0);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false, 'the command opens no batch');
  assert.equal(run().status, 2);
  assert.equal(run(draft).status, 2);
  assert.equal(run(draft, '--instance', f.root, '--bogus').status, 2);
  assert.equal(run(draft, '--instance', '--instance').status, 2, 'the flag is not its own value');
  assert.equal(run(draft, '--instance', f.root, '--instance', f.root).status, 2, 'the flag is given once');
  assert.equal(run(join(f.base, 'absent.json'), '--instance', f.root).status, 2);
  writeFileSync(draft, '{ not json'); assert.equal(run(draft, '--instance', f.root).status, 2);
  writeFileSync(draft, JSON.stringify({ tickets: [{ id: 'US-01' }] })); assert.equal(run(draft, '--instance', f.root).status, 2);
  configure(f, '{ not json'); assert.equal(check(misordered()).status, 2);
});

const FORM_DEFECTS = {
  'an empty riskFlags': [() => batchOf(ticket('US-01', ['src/a.js'], { riskFlags: [] })), /^BATCH_REFUSED Ticket US-01: riskFlags must list 1 to 10 plain names/m],
  'an estimate without outputTokens': [() => batchOf(ticket('US-01', ['src/a.js'], { estimate: { execTokens: 1, checkTokens: 1, reworkTokens: 1 } })), /^BATCH_REFUSED Ticket US-01: the estimate must carry exactly .*outputTokens$/m],
  'a file two tickets claim': [() => batchOf(ticket('US-01', ['src/a.js']), ticket('US-02', ['src/a.js'])), /^BATCH_REFUSED Tickets US-01 and US-02 claim the same file/m],
  'two tickets with a defect each': [() => batchOf(ticket('US-01', ['src/a.js'], { riskFlags: [] }), ticket('US-02', ['src/b.js'], { title: ' Two' })), /^BATCH_REFUSED Ticket US-02: title must be one line/m],
};
for (const [name, [draftOf, line]] of Object.entries(FORM_DEFECTS)) test(`CLI: plan-check refuses ${name} with the words of before, and exits 1`, async t => {
  const f = live(t), draft = join(f.base, 'draft.json');
  writeFileSync(draft, JSON.stringify(draftOf()));
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', draft, '--instance', f.root], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, line);
  assert.deepEqual(run.stderr.trim().split('\n'), (await f.before(draftOf())).errors.map(error => `${error.code} ${error.reason}`));
});

test('CLI: plan-check names the ticket and the field of a draft its rules cannot read, and exits 2', t => {
  const f = live(t), draft = join(f.base, 'draft.json');
  for (const [extra, line] of [[{ goal: undefined, acceptance: undefined }, /^BATCH_REFUSED Ticket US-01 is incomplete: goal, acceptance missing$/m], [{ dependsOn: 'US-02' }, /^BATCH_REFUSED Ticket US-01: dependsOn must be a list of ticket ids/m], [{ goal: 42 }, /^BATCH_REFUSED Ticket US-01: goal must be text/m]]) {
    writeFileSync(draft, JSON.stringify(batchOf(ticket('US-01', ['src/a.js'], extra))));
    const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', draft, '--instance', f.root], { encoding: 'utf8' });
    assert.match(run.stderr, line);
    assert.equal(run.status, 2, run.stderr);
  }
});

test('CLI: plan-check takes a dependsOn on a ticket of an archived batch, and refuses one on a ticket no batch holds', t => {
  const f = live(t), draft = join(f.base, 'draft.json');
  const run = () => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', draft, '--instance', f.root], { encoding: 'utf8' });
  writeFileSync(draft, JSON.stringify(batchOf(ticket('US-02', ['src/b.js'], { dependsOn: ['us-01'] }))));
  const unknown = run();
  assert.equal(unknown.status, 1, unknown.stderr);
  assert.match(unknown.stderr, /^BATCH_REFUSED Ticket US-02 depends on us-01, which is not a ticket of this batch or of an archived batch$/m);
  mkdirSync(join(f.root, 'batches/run-1'), { recursive: true });
  writeFileSync(join(f.root, 'batches/run-1/batch.json'), JSON.stringify({ runId: 'run-1', tickets: [{ id: 'US-01' }] }));
  const kept = run();
  assert.equal(kept.status, 0, kept.stderr);
});

test('the measure counts, per rule, over the batches whose record holds it, the batches where it applied, those with a finding, and the findings', t => {
  const checks = (order, unnamed) => ({ 'suite-order': order, 'unnamed-reference': unnamed });
  const finding = ticket => ({ ticket, text: 'changes what the whole test suite loads; place it after T-9' });
  const runs = [
    archived({ runId: 'rw-a', planChecks: checks({ mode: 'refuse', applied: true, findings: [] }, { mode: 'hint', applied: true, findings: [finding('T-1'), finding('T-1')] }) }),
    archived({ runId: 'rw-b', planChecks: checks({ mode: 'hint', applied: true, findings: [finding('T-1')] }, { mode: 'hint', applied: true, findings: [] }) }),
    archived({ runId: 'rw-c', planChecks: { ...checks({ mode: 'off', applied: false, findings: [] }, { mode: 'off', applied: false, findings: [] }), 'read-first-missing': { mode: 'hint', applied: true, findings: [finding('T-2')] } } }),
    archived({ runId: 'rw-d' }),
  ];
  assert.deepEqual(measuresOf(runs).planChecks, {
    recorded: { value: 3, unit: 'business batches whose record holds the plan checks', total: 4 },
    rules: {
      'suite-order': { applied: 2, withFindings: 1, findings: 1, unit: 'batches where the rule applied, batches with a finding, findings' },
      'unnamed-reference': { applied: 2, withFindings: 1, findings: 2, unit: 'batches where the rule applied, batches with a finding, findings' },
      'read-first-missing': { applied: 1, withFindings: 1, findings: 1, unit: 'batches where the rule applied, batches with a finding, findings' },
      'read-first-large': { applied: 0, withFindings: 0, findings: 0, unit: 'batches where the rule applied, batches with a finding, findings' },
      'no-other-file': { applied: 0, withFindings: 0, findings: 0, unit: 'batches where the rule applied, batches with a finding, findings' },
      'worker-report': { applied: 0, withFindings: 0, findings: 0, unit: 'batches where the rule applied, batches with a finding, findings' },
      'undeclared-delete': { applied: 0, withFindings: 0, findings: 0, unit: 'batches where the rule applied, batches with a finding, findings' },
      'resumed-red': { applied: 0, withFindings: 0, findings: 0, unit: 'batches where the rule applied, batches with a finding, findings' },
      'resumed-together': { applied: 0, withFindings: 0, findings: 0, unit: 'batches where the rule applied, batches with a finding, findings' },
      'slow-command': { applied: 0, withFindings: 0, findings: 0, unit: 'batches where the rule applied, batches with a finding, findings' },
    },
  });
  const root = instanceWith(runs);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const table = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/kit-measures.mjs', import.meta.url)), '--instance', root], { encoding: 'utf8' });
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /Plan checks recorded: 3 of 4 business batches\n  suite-order: applied in 2, a finding in 1, 1 findings\n  unnamed-reference: applied in 2, a finding in 1, 2 findings\n  read-first-missing: applied in 1, a finding in 1, 1 findings\n  read-first-large: applied in 0, a finding in 0, 0 findings\n  no-other-file: applied in 0, a finding in 0, 0 findings\n  worker-report: applied in 0, a finding in 0, 0 findings\n  undeclared-delete: applied in 0, a finding in 0, 0 findings\n  resumed-red: applied in 0, a finding in 0, 0 findings\n  resumed-together: applied in 0, a finding in 0, 0 findings\n  slow-command: applied in 0, a finding in 0, 0 findings\n$/);
});

// A product work tree with src/old.js, and tickets that read first a file there, one an earlier ticket writes and one neither.
function readingProduct(t) {
  const root = mkdtempSync(join(tmpdir(), 'rw-read-first-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'), { recursive: true }); writeFileSync(join(root, 'src/old.js'), '// old\n'); mkdirSync(join(root, 'src/folder'));
  return root;
}
const reading = () => [
  { id: 'US-01', goal: 'Add the sorter.', acceptance: ['src/new.js sorts.'], paths: ['src/new.js'], readFirst: ['src/own.js'] },
  { id: 'US-02', goal: 'Add the helpers.', acceptance: ['lib/a.js exists.'], paths: ['lib/**'], expectedPaths: ['lib/a.js'] },
  { id: 'US-03', goal: 'Use the sorter.', acceptance: ['src/list.js sorts.'], paths: ['src/list.js'], readFirst: ['src/old.js', 'src/new.js', 'lib/b.js', 'src/gone.js', 'src/folder', 'src/later.js'] },
  { id: 'US-04', goal: 'Add a later file.', acceptance: ['src/later.js exists.'], paths: ['src/later.js'] },
];

test('read-first-missing hints at a readFirst path that is no file of the product and that no earlier ticket writes, and refuses nothing', t => {
  const root = readingProduct(t), config = { schemaVersion: 1 };
  assert.deepEqual(runPlanChecks(reading(), config, root)['read-first-missing'], { mode: 'hint', applied: true, findings: [
    { ticket: 'US-01', text: 'reads first src/own.js, which is not a file of the product, and no earlier ticket of the batch writes it' },
    { ticket: 'US-03', text: 'reads first src/gone.js, which is not a file of the product, and no earlier ticket of the batch writes it' },
    { ticket: 'US-03', text: 'reads first src/folder, which is not a file of the product, and no earlier ticket of the batch writes it' },
    { ticket: 'US-03', text: 'reads first src/later.js, which is not a file of the product, and no earlier ticket of the batch writes it' }] });
  assert.equal(runPlanChecks(reading(), config)['read-first-missing'].applied, false, 'with no product root the rule does not apply');
  const unchecked = [{ id: 'US-09', goal: 'g', acceptance: ['a'], paths: ['src/a.js'], readFirst: ['../outside.js', 'a\0b', 7, 'src/none.js'] }];
  assert.deepEqual(runPlanChecks(unchecked, config, root)['read-first-missing'].findings.map(finding => finding.text), ['reads first src/none.js, which is not a file of the product, and no earlier ticket of the batch writes it'], 'a draft is not validated yet: a path that is no literal path of the product is not looked up');
  assert.equal(Object.hasOwn(runPlanChecks(reading().map(({ readFirst, ...rest }) => rest), config, root), 'read-first-missing'), false, 'a batch without readFirst seals the record it sealed before the rule existed');
  assert.deepEqual(runPlanChecks(reading(), { schemaVersion: 1, rules: { 'read-first-missing': 'off' } }, root)['read-first-missing'], { mode: 'off', applied: false, findings: [] });
});

const LARGE = 'read-first-large';
const sized = (t, sizes) => {
  const root = readingProduct(t);
  for (const [path, bytes] of Object.entries(sizes)) writeFileSync(join(root, path), 'x'.repeat(bytes));
  return root;
};
const readsFirst = (id, readFirst) => ({ id, goal: 'Add the sorter.', acceptance: ['src/new.js sorts.'], paths: ['src/new.js'], readFirst });
const LARGE_TEXT = (total, largest) => `reads first ${total} bytes, more than 150000; the largest: ${largest}. Drop a file the ticket does not need, or say in the goal which part of a large file matters`;

test('read-first-large hints at a readFirst list over 150000 bytes with its three largest files, one line per ticket, and refuses nothing', t => {
  const root = sized(t, { 'src/a.js': 20000, 'src/b.js': 70000, 'src/c.js': 10000, 'src/d.js': 50001, 'src/e.js': 80000 }), config = { schemaVersion: 1 };
  const tickets = [readsFirst('T-01', ['src/e.js', 'src/b.js']), readsFirst('T-02', ['src/a.js', 'src/b.js', 'src/c.js', 'src/d.js']), readsFirst('T-03', ['src/e.js', 'src/b.js', 'src/c.js'])];
  assert.deepEqual(runPlanChecks(tickets, config, root)[LARGE], { mode: 'hint', applied: true, findings: [
    { ticket: 'T-02', text: LARGE_TEXT(150001, 'src/b.js (70000), src/d.js (50001), src/a.js (20000)') },
    { ticket: 'T-03', text: LARGE_TEXT(160000, 'src/e.js (80000), src/b.js (70000), src/c.js (10000)') }] }, 'a list of exactly 150000 bytes gives no hint');
  assert.deepEqual(runPlanChecks(tickets, { schemaVersion: 1, rules: { [LARGE]: 'off' } }, root)[LARGE], { mode: 'off', applied: false, findings: [] });
  assert.deepEqual(runPlanChecks(tickets, config)[LARGE], { mode: 'hint', applied: false, findings: [] }, 'with no product root the rule does not apply');
  assert.equal(Object.hasOwn(runPlanChecks(tickets.map(({ readFirst, ...rest }) => rest), config, root), LARGE), false, 'a batch without readFirst has no record of the rule');
});

test('read-first-large counts a file that is missing, a folder or outside the product as 0 bytes, and never names it', t => {
  const root = sized(t, { 'src/a.js': 150000, 'src/b.js': 1 }), outside = mkdtempSync(join(tmpdir(), 'rw-read-first-out-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'big.js'), 'x'.repeat(200000)); symlinkSync(join(outside, 'big.js'), join(root, 'src/out.js'));
  const none = ['src/gone.js', 'src/folder', 'src/out.js'], found = readFirst => runPlanChecks([readsFirst('T-01', readFirst)], { schemaVersion: 1 }, root)[LARGE].findings;
  assert.deepEqual(found([...none, 'src/a.js']), []);
  assert.deepEqual(found([...none, 'src/a.js', 'src/b.js']), [{ ticket: 'T-01', text: LARGE_TEXT(150001, 'src/a.js (150000), src/b.js (1)') }]);
});

test('an instance may set read-first-large to off or hint, and not to refuse', t => {
  const root = mkdtempSync(join(tmpdir(), 'rw-plan-checks-')), set = mode => writeFileSync(join(root, 'profiles/plan-checks.json'), JSON.stringify({ schemaVersion: 1, rules: { [LARGE]: mode } }));
  t.after(() => rmSync(root, { recursive: true, force: true })); mkdirSync(join(root, 'profiles'));
  set('off'); assert.equal(loadPlanChecks(root).problem, undefined);
  set('refuse'); assert.match(loadPlanChecks(root).problem, /read-first-large takes off or hint/);
});

const NO_FILE = path => `reads first ${path}, which is not a file of the product, and no earlier ticket of the batch writes it`;

test('read-first-missing never throws: a path the kit cannot stat, or one a link takes out of the product, is a hint', t => {
  const root = readingProduct(t), outside = mkdtempSync(join(tmpdir(), 'rw-read-first-out-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  symlinkSync('loop', join(root, 'src/loop')); mkdirSync(join(root, 'closed')); writeFileSync(join(root, 'closed/x.js'), '// x\n'); chmodSync(join(root, 'closed'), 0o000);
  writeFileSync(join(outside, 'secret.js'), '// outside\n'); symlinkSync(join(outside, 'secret.js'), join(root, 'src/out.js')); symlinkSync('old.js', join(root, 'src/alias.js'));
  const reads = [{ id: 'US-01', goal: 'g', acceptance: ['a'], paths: ['src/a.js'], readFirst: ['src/loop', 'src/loop/x', 'closed/x.js', 'src/out.js', 'src/alias.js'] }];
  const found = runPlanChecks(reads, { schemaVersion: 1 }, root)['read-first-missing'].findings.map(finding => finding.text);
  chmodSync(join(root, 'closed'), 0o755);
  assert.deepEqual(found, ['src/loop', 'src/loop/x', 'closed/x.js', 'src/out.js'].map(NO_FILE), 'a link to a file of the product is a file of the product');
  assert.equal(runPlanChecks(reads, { schemaVersion: 1 }, 'relative/root')['read-first-missing'].applied, false, 'a product root that is not absolute is not looked up against the working folder');
});

test('before opens a batch whose readFirst path runs through a link loop, with the hint', async t => {
  const f = live(t);
  symlinkSync('loop', join(f.product, 'loop')); git(f.product, 'add', 'loop'); git(f.product, 'commit', '-qm', 'a link loop');
  await opened(f, batchOf(ticket('US-01', ['src/a.js'], { readFirst: ['loop/x'] })));
  assert.deepEqual(sealed(f).planChecks['read-first-missing'].findings, [{ ticket: 'US-01', text: NO_FILE('loop/x') }]);
});

test('CLI: plan-check exits 0 with the hint when a readFirst path lies under a folder the kit cannot read', t => {
  const f = live(t), draft = join(f.base, 'draft.json'), closed = join(f.product, 'closed');
  mkdirSync(closed); chmodSync(closed, 0o000);
  writeFileSync(draft, JSON.stringify(batchOf(ticket('US-01', ['src/a.js'], { readFirst: ['closed/x.js'] }))));
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', draft, '--instance', f.root], { encoding: 'utf8' });
  chmodSync(closed, 0o755);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).planChecks['read-first-missing'].findings, [{ ticket: 'US-01', text: NO_FILE('closed/x.js') }]);
});

test('before seals the read-first-missing hint and opens the batch', async t => {
  const f = live(t);
  await opened(f, batchOf(ticket('US-01', ['src/a.js'], { readFirst: ['src/none.js'] })));
  assert.deepEqual(sealed(f).planChecks['read-first-missing'], { mode: 'hint', applied: true, findings: [{ ticket: 'US-01', text: 'reads first src/none.js, which is not a file of the product, and no earlier ticket of the batch writes it' }] });
});

test('CLI: plan-check finds the product root in the mode profile; when it cannot be read the rule does not apply and the command still runs', t => {
  const f = live(t), draft = join(f.base, 'draft.json'), profile = join(f.root, 'profiles/team-mode.json'), kept = readFileSync(profile, 'utf8');
  writeFileSync(draft, JSON.stringify(batchOf(ticket('US-01', ['src/a.js'], { readFirst: ['src/none.js'] }))));
  const run = () => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', draft, '--instance', f.root], { encoding: 'utf8' });
  const hinted = run();
  assert.equal(hinted.status, 0, hinted.stderr);
  assert.deepEqual(JSON.parse(hinted.stdout).planChecks['read-first-missing'].findings.map(found => found.ticket), ['US-01']);
  writeFileSync(profile, '{ not json');
  const unknown = run();
  writeFileSync(profile, kept);
  assert.equal(unknown.status, 0, unknown.stderr);
  assert.deepEqual(JSON.parse(unknown.stdout).planChecks['read-first-missing'], unread);
});

const ONLY_NOTHING_ELSE = number => `acceptance item ${number} says only that no other file changes: the kit proves that itself (a write outside the ticket's paths is not committed) and the checker cannot, so the item would hold the ticket as unproven: drop it`;

test('no-other-file hints at an acceptance item that says only that no other file changes, by ticket and item number', () => {
  const tickets = [
    { id: 'US-01', goal: 'g', acceptance: ['src/a.js sorts.', 'No other file is changed.'], paths: ['src/a.js'] },
    { id: 'US-02', goal: 'g', acceptance: ['no other files are modified', 'Nothing else changes', 'No other file is changed and src/b.js exports sort.'], paths: ['src/b.js'] },
    { id: 'US-03', goal: 'g', acceptance: ['src/c.js exists.'], paths: ['src/c.js'] }];
  assert.deepEqual(runPlanChecks(tickets, { schemaVersion: 1 })['no-other-file'], { mode: 'hint', applied: true, findings: [
    { ticket: 'US-01', text: ONLY_NOTHING_ELSE(2) }, { ticket: 'US-02', text: ONLY_NOTHING_ELSE(1) }, { ticket: 'US-02', text: ONLY_NOTHING_ELSE(2) }] });
  assert.equal(Object.hasOwn(runPlanChecks(tickets.slice(2), { schemaVersion: 1 }), 'no-other-file'), false, 'a batch without such an item seals the record it sealed before the rule existed');
  assert.deepEqual(runPlanChecks(tickets, { schemaVersion: 1, rules: { 'no-other-file': 'off' } })['no-other-file'], { mode: 'off', applied: false, findings: [] });
});

const WORKER_SHOWS = (number, item) => `acceptance item ${number} ("${item}") rests on the worker's own runs or report: the checker proves an item by a command it ran or by file and line of the product, and neither it nor a reviewer receives the worker's report, so nothing downstream can show it and the item would hold the ticket as unproven or fail its review: write it as a verification command of the ticket whose exit shows it, or drop it`;
const CONTROL = 'Negative control, run by the worker and undone after it: with the guard removed this test fails. The worker reports the result.';
const REPEATED = 'The test command passes in five consecutive runs of the worker.';
const workerReport = acceptance => runPlanChecks([{ id: 'T-01', goal: 'g', acceptance, paths: ['src/a.js'] }], { schemaVersion: 1 })['worker-report'];

test('worker-report hints at an acceptance item only the worker could show, by ticket and item number', () => {
  const tickets = [
    { id: 'T-01', goal: 'g', acceptance: ['src/a.js sorts.', CONTROL], paths: ['src/a.js'] },
    { id: 'T-02', goal: 'g', acceptance: [REPEATED, 'src/b.js sorts.'], paths: ['src/b.js'] },
    { id: 'T-03', goal: 'src/c.js holds the sorter.', acceptance: ['src/c.js exists.'], paths: ['src/c.js'] }];
  const checks = runPlanChecks(tickets, { schemaVersion: 1 });
  assert.deepEqual(checks['worker-report'], { mode: 'hint', applied: true, findings: [
    { ticket: 'T-01', text: WORKER_SHOWS(2, `${CONTROL.slice(0, 120)}...`), hint: true }, { ticket: 'T-02', text: WORKER_SHOWS(1, REPEATED), hint: true }] });
  assert.deepEqual([refusedLines(checks), hintLines(checks).length], [[], 2]);
  assert.equal(Object.hasOwn(runPlanChecks(tickets.slice(2), { schemaVersion: 1 }), 'worker-report'), false, 'a batch without such an item seals the record it sealed before the rule existed');
  assert.deepEqual(runPlanChecks(tickets, { schemaVersion: 1, rules: { 'worker-report': 'off' } })['worker-report'], { mode: 'off', applied: false, findings: [] });
});

for (const item of [
  'Negative control, run by the worker: the test fails without the guard.',
  'Negative control with the guard removed, run by the worker.',
  'The test suite is run five times by the worker.',
  'The worker reports the result.',
  'The worker must report the exit code of the control.',
  'The worker reports the result to the PM.',
  'The worker reports that the new test fails without the guard.',
  'The test result is reported by the worker.',
  "The worker's report shows the failing run.",
  'The worker\u2019s report names the failing test.',
  'The suite passes in three runs of the worker.',
  "The tests pass in five of the worker's runs.",
  'The worker runs the test five times and each run passes.',
  'The worker runs the verification command twice.',
  'The worker removes the guard in src/a.js and runs the control.',
  'The worker removes the guard, runs the test and puts the guard back.',
  "The worker's report lists every file it changed.",
  "The worker's summary lists the files it changed.",
  "The worker's final summary must name the rule it applied.",
  'The worker\u2019s hand-back names the files left out.',
  "The reason is given in the worker's hand-back.",
  'The report of the worker lists the changed files.',
  'The summary by the worker states why the order changed.',
  'The worker lists the changed files in its report.',
  'The worker explains the choice in its summary.',
  'The worker must name each skipped file in the hand-back.',
  'The hand-back lists the files that were not changed.',
  'The hand-back contains the list of changed files.',
  "The worker's summary includes the reason for each skipped file.",
  "The worker's hand-back must also list the commands it ran.",
  "The worker's notes list the files it skipped.",
  'The worker states the cause in its notes.',
]) test(`worker-report matches: ${item}`, () => assert.deepEqual(workerReport([item])?.findings, [{ ticket: 'T-01', text: WORKER_SHOWS(1, item), hint: true }]));

const NEVER_RECEIVED = (item, name = 'notes') => `acceptance item 1 ("${item}") asks for something in the worker's ${name}: the checker and the reviewers never receive what the worker writes there, so the item ends unproven and the ticket is not committed: ask for it in a file of the ticket's paths, or as a verification command of the ticket, or drop it`;
for (const [item, name] of [
  ["The cause of the failure is recorded in the worker's notes."],
  ['Each skipped file is noted in the worker\u2019s notes, with the reason.'],
  ["The order chosen is briefly explained in the worker's notes and kept short."],
  ["The cause must be recorded in the worker's notes."],
  ["The pass/fail result is recorded in the worker's notes."],
  ["The app lists the orders and the cause is recorded in the worker's notes."],
  ["The list of failures is recorded in the worker's report", 'report'],
  ["The reason is stated in the worker's hand-back.", 'hand-back'],
  ["The skipped files are listed in the worker's final report.", 'final report'],
  ["The choice is explained in the worker's summary", 'summary'],
]) test(`worker-report hints by default, and refuses when the team set it: ${item}`, () => {
  const checksOf = rules => runPlanChecks([{ id: 'T-01', goal: 'g', acceptance: [item], paths: ['src/a.js'] }], { schemaVersion: 1, rules }), hinted = checksOf({}), refused = checksOf({ 'worker-report': 'refuse' });
  assert.deepEqual(hinted['worker-report'], { mode: 'hint', applied: true, findings: [{ ticket: 'T-01', text: NEVER_RECEIVED(item, name) }] });
  assert.deepEqual([hintLines(hinted).length, refusedLines(hinted).length, hintLines(refused).length, refusedLines(refused).length], [1, 0, 0, 1]);
});

test('worker-report judges every mention of the hand-back in a sentence by itself', () => {
  const found = item => runPlanChecks([{ id: 'T-01', goal: 'g', acceptance: [item], paths: ['src/a.js'] }], { schemaVersion: 1 })['worker-report']?.findings;
  for (const [item, name] of [
    ["The value is not listed in the worker's notes, but the cause must be recorded in the worker's notes.", 'notes'],
    ["The app shows the hours recorded in the worker's notes, and the cause is explained in the worker's summary.", 'summary'],
    ["The cause is recorded in the worker's notes, but the value is not listed in the worker's summary.", 'notes'],
  ]) assert.deepEqual(found(item), [{ ticket: 'T-01', text: NEVER_RECEIVED(item, name) }], item);
  assert.equal(found("The value is not listed in the worker's notes, and the cause is not recorded in the worker's summary."), undefined);
});

test('worker-report never refuses the goal, and is silent when the item names a path of the ticket', () => {
  const asked = "The cause is recorded in the worker's notes.";
  assert.deepEqual(goalReport(asked, { rules: { 'worker-report': 'refuse' } }), { mode: 'refuse', applied: true, findings: [{ ticket: 'T-01', text: GOAL_SHOWS(asked), hint: true }] });
  const at = (item, paths) => runPlanChecks([{ id: 'T-01', goal: 'g', acceptance: [item], paths }], { schemaVersion: 1 })['worker-report'];
  assert.equal(at("The cause is recorded in the worker's notes in docs/causes.md.", ['docs/**']), undefined);
  assert.equal(at("The cause is recorded in the worker's notes, CAUSES.md.", ['CAUSES.md']), undefined, 'a file at the root of the product');
  assert.equal(at("The cause is recorded in the worker's summary and in docs/causes.", ['docs/**']), undefined, 'a path under a folder of the ticket');
  assert.equal(at("The cause is recorded in the worker's summary and in the folder notes/.", ['src/a.js']), undefined, 'a folder');
});
const GOAL_SHOWS = sentence => `the goal ("${sentence}") rests on the worker's own runs or report: neither the checker nor a reviewer receives the worker's report, so nothing downstream can show it: write it as a verification command of the ticket whose exit shows it, or drop it`;
const goalReport = (goal, config = {}) => runPlanChecks([{ id: 'T-01', goal, acceptance: ['src/a.js sorts.'], paths: ['src/a.js'] }], { schemaVersion: 1, ...config })['worker-report'];
test('worker-report hints at a sentence of the goal that rests on the runs or the report of the worker, and quotes that sentence', () => {
  for (const sentence of ['The worker runs the test five times and each run passes.', 'The worker reports the result.', "The worker's summary lists the files it read."])
    assert.deepEqual(goalReport(`Sort the list in src/a.js. ${sentence} Keep the order stable.`), { mode: 'hint', applied: true, findings: [{ ticket: 'T-01', text: GOAL_SHOWS(sentence), hint: true }] });
  assert.deepEqual(goalReport('The worker reports the result.', { rules: { 'worker-report': 'off' } }), { mode: 'off', applied: false, findings: [] });
});
for (const goal of [
  'Sort the list in src/a.js so that the tests pass.',
  'The worker reports the result to the queue. The report page lists every open invoice.',
  'Run the import at night and report a failed row to the operator.',
  'Read the settings from config/app.json before the worker starts.',
  'The worker process restarts after a crash. Its test covers the restart.',
  'Is the worker healthy? Run tests against the API.',
]) test(`worker-report leaves the goal alone: ${goal}`, () => assert.equal(goalReport(goal), undefined));

// An archived run of T-09 with the given entry in its after record, and a draft that resumes its patch.
const closed = record => { const body = { schemaVersion: 1, stage: 'batch-closed', runId: 'run-1', ...record }; return { ...body, digest: digest(body) }; };
function resumedAfter(t, entry, findings = [], change = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rw-resumed-red-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'batches/run-1'), { recursive: true });
  writeFileSync(join(root, 'batches/run-1/after.json'), JSON.stringify(closed({ tickets: [{ id: 'T-09', ...entry }], findings, ...change })));
  const item = (id, extra = {}) => ({ id, goal: 'g', acceptance: ['a'], paths: [`src/${id}.js`], ...extra }), red = (extra = {}) => item('T-09', { resume: 'left/run-1/T-09.patch', ...extra });
  return { root, item, red, find: (...tickets) => runPlanChecks(tickets, { schemaVersion: 1 }, undefined, root)['resumed-red'] };
}
const CHECK_FAILED = { status: 'not-passed', workerStatus: 'done', verificationStatus: 'failed' };

test('resumed-red hints when a ticket whose earlier run ended red is placed after tickets it does not depend on', t => {
  const { item, red, find } = resumedAfter(t, CHECK_FAILED);
  assert.deepEqual(find(item('T-01'), item('T-02'), red({ dependsOn: ['t-02'] })), { mode: 'hint', applied: true, findings: [{ ticket: 'T-09',
    text: 'resumes left/run-1/T-09.patch, and its check failed in batch run-1: its patch is in the work tree from the start of the batch, so a test it leaves red can fail the tickets placed before it; place it before T-01' }] });
  assert.deepEqual(find(red(), item('T-01')).findings, [], 'it is first');
  assert.deepEqual(find(item('T-01'), item('T-02', { dependsOn: ['T-01'] }), red({ dependsOn: ['T-02'] })).findings, [], 'it needs both, one through the other');
  assert.equal(find(item('T-01'), item('T-02')), undefined, 'a batch that resumes nothing seals the record it sealed before the rule existed');
});

test('resumed-red reads a failed verification of the batch as red, and no other end of a run', t => {
  const failed = resumedAfter(t, { status: 'passed' }, [{ code: 'VERIFICATION_FAILED' }]);
  assert.match(failed.find(failed.item('T-01'), failed.red()).findings[0].text, /the kit's verification of batch run-1 failed with it.*place it before T-01$/);
  for (const entry of [{ status: 'passed' }, { status: 'not-passed', workerStatus: 'blocked', verificationStatus: 'missing' }, { status: 'not-passed', verificationStatus: 'unproven' }]) {
    const other = resumedAfter(t, entry); assert.deepEqual(other.find(other.item('T-01'), other.red()).findings, [], JSON.stringify(entry));
  }
  const { item, red, find } = resumedAfter(t, CHECK_FAILED);
  for (const resume of ['handoff/T-09.patch', 'left/run-2/T-09.patch', 'left/../T-09.patch', 7]) assert.deepEqual(find(item('T-01'), red({ resume })).findings, [], String(resume));
});

test('resumed-red says nothing on an after record of another run or one that was changed', t => {
  const failed = { verificationStatus: 'failed' };
  const other = resumedAfter(t, failed, [], { runId: 'run-2' }); assert.deepEqual(other.find(other.item('T-01'), other.red()).findings, []);
  const f = resumedAfter(t, failed); assert.equal(f.find(f.item('T-01'), f.red()).findings.length, 1);
  const path = join(f.root, 'batches/run-1/after.json'), record = JSON.parse(readFileSync(path, 'utf8')); writeFileSync(path, JSON.stringify({ ...record, digest: 'sha256:0' }));
  assert.deepEqual(f.find(f.item('T-01'), f.red()).findings, []);
});

test('CLI: plan-check prints the resumed-red hint', t => {
  const f = live(t), file = join(f.base, 'batch.json');
  mkdirSync(join(f.root, 'batches/run-1'), { recursive: true });
  writeFileSync(join(f.root, 'batches/run-1/after.json'), JSON.stringify(closed({ tickets: [{ id: 'T-09', ...CHECK_FAILED }], findings: [] })));
  writeFileSync(file, JSON.stringify(batchOf(ticket('T-01', ['src/a.js']), ticket('T-09', ['src/b.js'], { resume: 'left/run-1/T-09.patch' }))));
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', file, '--instance', f.root], { encoding: 'utf8' });
  assert.match(JSON.parse(run.stdout).planChecks['resumed-red'].findings[0].text, /place it before T-01$/);
});

test('worker-report quotes a clause without the characters a terminal or a reader could be misled by', () => {
  assert.deepEqual(workerReport(["The worker's report lists \u202e the files\u009b."]).findings, [{ ticket: 'T-01', text: WORKER_SHOWS(1, "The worker's report lists ? the files?."), hint: true }]);
});

for (const item of [
  'The worker process restarts after a crash.',
  'The worker reports its progress to the queue.',
  'The worker reports the result to the queue.',
  'The worker reports the result back to the queue.',
  'The result is reported by the worker to the queue.',
  'The nightly job is run by the worker.',
  'The status reported by the worker is stored.',
  'The worker runs every minute and deletes expired rows.',
  'The worker runs the control loop every second.',
  'The worker runs verification of each uploaded file.',
  'Two runs of the worker never take the same job.',
  'A test shows that two runs of the worker do not overlap.',
  "The worker's reporting interval is 30 seconds.",
  'The test passes when the guard is present and fails without it.',
  'The weekly report lists every open invoice.',
  'The summary page shows the total of each month.',
  "The worker's summary table is sorted by date.",
  'The report of the worker is stored in the queue.',
  'The worker writes the totals in the monthly report.',
  'The hand-back of a rented tool sets its state to free.',
  "The app shows the worker's notes.",
  "The page shows the hours recorded in the worker's notes.",
  "The app lists the orders recorded in the worker's notes.",
  "The total is recorded in the worker's notes column.",
  "The cause is not recorded in the worker's notes.",
  "The cause is not recorded in the worker's summary.",
  "No passwords may be recorded in the worker's notes",
  "Passwords aren't recorded in the worker's notes",
  "Passwords must never be listed in the worker's report.",
  "The import runs without a password being recorded in the worker's report.",
  "The app filters shifts by hours recorded in the worker's notes",
  "The app filters shifts by hours that are recorded in the worker's notes.",
  "The page shows the hours recorded in the worker's report.",
]) test(`worker-report leaves alone: ${item}`, () => assert.equal(workerReport([item]), undefined));

test('worker-report still hints at another sentence of an item whose first sentence it leaves alone', () => {
  const item = "The cause is not recorded in the worker's summary. The worker reports the result.";
  assert.deepEqual(workerReport([item]).findings, [{ ticket: 'T-01', text: WORKER_SHOWS(1, item), hint: true }]);
});

test('worker-report costs no more than the length of a long item', () => {
  const started = Date.now();
  assert.equal(workerReport(['the worker negative control pass '.repeat(6000)]), undefined);
  assert.equal(workerReport([`${'the page shows that are clearly '.repeat(6000)}recorded in the worker's notes`]), undefined);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test('CLI: before --receipt and plan-check print the worker-report hint', async t => {
  const f = live(t), file = join(f.base, 'batch.json'), line = `worker-report T-01: ${WORKER_SHOWS(1, REPEATED)}`;
  const batch = () => batchOf(ticket('T-01', ['src/a.js'], { acceptance: [REPEATED] }));
  writeFileSync(file, JSON.stringify(batch()));
  const run = (...argv) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), ...argv, '--instance', f.root], { ...AS_SESSION, encoding: 'utf8' });
  const hinted = run('plan-check', file);
  assert.equal(hinted.status, 0, hinted.stderr);
  assert.deepEqual(JSON.parse(hinted.stdout).planChecks['worker-report'], { mode: 'hint', applied: true, findings: [{ ticket: 'T-01', text: WORKER_SHOWS(1, REPEATED), hint: true }] });
  const opening = run('before', file, '--receipt');
  assert.equal(opening.status, 0, opening.stdout + opening.stderr);
  assert.deepEqual(JSON.parse(opening.stdout).planHints, [line]);
});

test('CLI: before hints at an acceptance item kept in the notes of the worker, and refuses it with exit 2 when the team set refuse', async t => {
  const f = live(t), item = "The cause is recorded in the worker's notes.", batch = batchOf(ticket('T-01', ['src/a.js'], { acceptance: [item] })), file = join(f.base, 'batch.json');
  writeFileSync(file, JSON.stringify(batch)); configure(f, { rules: { 'worker-report': 'refuse' } });
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'before', file, '--instance', f.root], { ...AS_SESSION, encoding: 'utf8' });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  const [refused] = JSON.parse(run.stderr).errors;
  assert.equal(refused.code, 'PLAN_CHECK_REFUSED'); assert.ok(refused.reason.includes(`worker-report T-01: ${NEVER_RECEIVED(item)}`), refused.reason);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
  assert.deepEqual(runPlanChecks(batch.tickets, { schemaVersion: 1, rules: { 'worker-report': 'off' } })['worker-report'], { mode: 'off', applied: false, findings: [] });
  rmSync(join(f.root, 'profiles/plan-checks.json'));
  await opened(f, batch);
  assert.deepEqual(sealed(f).planChecks['worker-report'], { mode: 'hint', applied: true, findings: [{ ticket: 'T-01', text: NEVER_RECEIVED(item) }] });
});

// Tickets of the archived run-1, one per entry, each resumed from its patch; `commands` is what the batch runs by default.
function resumedTogether(t, entries, findings = []) {
  const { root, item } = resumedAfter(t, {}, findings, { tickets: Object.entries(entries).map(([id, entry]) => ({ id, ...entry })) });
  const resumed = (id, extra = {}) => item(id, { resume: `left/run-1/${id}.patch`, ...extra });
  const find = (tickets, rules = {}) => { const checks = runPlanChecks(tickets, { schemaVersion: 1, rules }, undefined, root, ['npm test']); return { rule: checks['resumed-together'], red: checks['resumed-red'], refused: refusedLines(checks), hints: hintLines(checks) }; };
  return { item, resumed, find };
}
const CUT = { status: 'not-passed', workerStatus: 'done', verificationStatus: 'missing' };
const SHARED = "every patch is in the work tree from the start of the batch, so the unfinished work of one can fail the check of the other in any order: put them in separate batches, or give them verification commands that do not load each other's paths";

test('resumed-together refuses two resumed tickets whose checks failed and that run the same command', t => {
  const { resumed, find } = resumedTogether(t, { 'T-08': CHECK_FAILED, 'T-09': CHECK_FAILED });
  const { rule, refused } = find([resumed('T-08'), resumed('T-09', { verificationCommands: ['npm run lint', 'npm test'] })]);
  assert.deepEqual(rule, { mode: 'refuse', applied: true, findings: [{ ticket: 'T-08',
    text: `resumes left/run-1/T-08.patch (its check failed in batch run-1), T-09 resumes left/run-1/T-09.patch (its check failed in batch run-1), and both run npm test: ${SHARED}` }] });
  assert.equal(refused.length, 1);
});

test('resumed-together counts work that was cut, not run or left unproven, or whose batch failed its verification, as unfinished', t => {
  for (const entry of [CUT, { status: 'not-run' }, { status: 'not-passed', verificationStatus: 'unproven' }]) {
    const { resumed, find } = resumedTogether(t, { 'T-08': entry, 'T-09': CHECK_FAILED });
    assert.match(find([resumed('T-08'), resumed('T-09')]).refused[0], /^resumed-together T-08: .*T-08\.patch \(it did not pass in batch run-1\)/, JSON.stringify(entry));
  }
  const { resumed, find } = resumedTogether(t, { 'T-08': { status: 'passed' }, 'T-09': { status: 'passed' } }, [{ code: 'VERIFICATION_FAILED' }]);
  assert.equal(find([resumed('T-08'), resumed('T-09')]).refused.length, 1);
});

test('resumed-together only hints when the two run no command in common', t => {
  const { resumed, find } = resumedTogether(t, { 'T-08': CUT, 'T-09': CHECK_FAILED });
  const { rule, refused, hints } = find([resumed('T-08', { verificationCommands: ['npm run a'] }), resumed('T-09', { verificationCommands: ['npm run b'] })]);
  assert.deepEqual([rule.mode, rule.findings.length, rule.findings[0].hint, refused], ['refuse', 1, true, []]);
  assert.match(hints.find(line => line.startsWith('resumed-together')), /T-08.*T-09.*share no verification command/);
});

test('resumed-together leaves one unfinished resume, resumed work that passed and a patch that names no run alone', t => {
  const { item, resumed, find } = resumedTogether(t, { 'T-07': { status: 'passed' }, 'T-08': CHECK_FAILED, 'T-09': CHECK_FAILED });
  const alone = find([resumed('T-08'), item('T-01')]);
  assert.deepEqual([alone.rule, alone.refused, alone.hints], [undefined, [], []]);
  assert.match(find([item('T-01'), resumed('T-08')]).hints[0], /^resumed-red T-08: .*place it before T-01$/);
  assert.deepEqual(find([resumed('T-08'), resumed('T-07')]).rule.findings, []);
  for (const resume of ['handoff/T-09.patch', 'left/run-2/T-09.patch']) assert.deepEqual(find([resumed('T-08'), resumed('T-09', { resume })]).rule.findings, [], resume);
});

test('resumed-together hints or is silent as the team set it', t => {
  const { resumed, find } = resumedTogether(t, { 'T-08': CHECK_FAILED, 'T-09': CHECK_FAILED }), pair = [resumed('T-08'), resumed('T-09')];
  const hint = find(pair, { 'resumed-together': 'hint' });
  assert.deepEqual([hint.refused, hint.hints.length], [[], 1]);
  assert.deepEqual(find(pair, { 'resumed-together': 'off' }).rule, { mode: 'off', applied: false, findings: [] });
});

test('before refuses two unfinished resumes that share a command, and starts nothing', async t => {
  const f = live(t), entry = id => ({ id, ...CHECK_FAILED });
  mkdirSync(join(f.root, 'batches/run-1'), { recursive: true });
  writeFileSync(join(f.root, 'batches/run-1/after.json'), JSON.stringify(closed({ tickets: [entry('T-08'), entry('T-09')], findings: [] })));
  writeFileSync(join(f.root, 'batches/run-1/settlement.json'), JSON.stringify(closed({ stage: 'batch-not-metered' })));
  const file = join(f.base, 'batch.json');
  writeFileSync(file, JSON.stringify(batchOf(...['T-08', 'T-09'].map((id, i) => ticket(id, [`src/${i}.js`], { resume: `left/run-1/${id}.patch` })))));
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'before', file, '--instance', f.root], { ...AS_SESSION, encoding: 'utf8' });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /PLAN_CHECK_REFUSED.*resumed-together T-08/s);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
});
