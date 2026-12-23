// after's own check of each passed ticket: the files it planned exist and the relative links of the Markdown it changed resolve
// inside the product. A document ticket otherwise passes on a verification command that never reads it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { commitBatch } from '../src/router-worker/batch-commit.mjs';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { runCommands } from '../src/router-worker/run-commands.mjs';
import { ticketFiles, linksOf, READ_LIMIT } from '../src/router-worker/ticket-files.mjs';
import { runSaid } from '../src/router-worker/escalations.mjs';
import { earlierRuns } from '../src/router-worker/earlier-runs.mjs';
import { leftAt } from '../src/router-worker/batch-left.mjs';
import { AFTER_FILE } from '../src/router-worker/batch-files.mjs';
import { git, passing, beforeBatch } from './fixtures/router-worker/standing-team.mjs';
import { ticket, live, changed, engineRun, batchOf, runBatch, reportOf, failing, transcriptOf, codePassed, codeReviewed } from './fixtures/router-worker/review.mjs';

const GUIDE = [
  '# Guide', '', 'See [setup](setup.md), [the list](/src/list/b.js "title"), ![a chart](./img/chart.png) and [later](setup.md#run).',
  '[web](https://example.com/a.md), [mail](mailto:someone@example.com), [top](#guide), [forge](//example.com/x.md).',
  '[ref]: ./setup.md', '[^1]: A footnote, not a link.', '', '```md', '[an example](not-a-file.md)', '```', '', 'Inline `[code](nope.md)` is not a link.', '',
].join('\n');
const setupOf = links => `# Setup\n\n${links}\n`;

test('linksOf reads inline links, images and reference definitions, and skips footnotes and code', () => {
  assert.deepEqual(linksOf(GUIDE), ['setup.md', '/src/list/b.js', './img/chart.png', 'setup.md#run', 'https://example.com/a.md', 'mailto:someone@example.com', '#guide', '//example.com/x.md', './setup.md']);
});

const none = () => [];
test('ticketFiles: a planned file the batch deleted or moved away is not missing; a link that leaves the product does not resolve', t => {
  const base = mkdtempSync(join(tmpdir(), 'ticket-files-')), product = join(base, 'product');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(product, 'docs'), { recursive: true });
  writeFileSync(join(base, 'outside.md'), 'outside\n');
  writeFileSync(join(product, 'docs/new.md'), '[up](../../outside.md) [here](new.md) [space](my%20file.md) [dir](./) [root](/docs/)\n');
  writeFileSync(join(product, 'docs/my file.md'), 'x\n');
  const moved = { id: 'US-07', paths: ['docs/**'], expectedPaths: ['docs/old.md', 'docs/gone.md', 'docs/new.md'] };
  const check = (changed, extra = {}) => ticketFiles({ productRoot: product, tickets: [moved], passed: ['US-07'], changed, head: ['docs/old.md', 'docs/gone.md'], dependents: none, ...extra });
  assert.deepEqual(check(['docs/old.md', 'docs/gone.md', 'docs/new.md', 'docs/my file.md']), [{ ticket: 'US-07', missing: [], brokenLinks: [{ file: 'docs/new.md', link: '../../outside.md' }] }]);
  assert.deepEqual(check(['docs/my file.md'], { head: [] }), [{ ticket: 'US-07', missing: ['docs/old.md', 'docs/gone.md', 'docs/new.md'], brokenLinks: [] }], 'a file the batch did not write and HEAD does not hold was never written; only changed Markdown is read');
  assert.deepEqual(check(['src/other.js']), [], 'a ticket that changed nothing is not committed, so it is not checked');
});

test('ticketFiles: a link resolves only to a path the commits leave: not to an untracked file the batch does not commit, nor to the files of a ticket that fails', t => {
  const base = mkdtempSync(join(tmpdir(), 'ticket-files-')), product = join(base, 'product');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(product, 'docs'), { recursive: true });
  for (const [path, text] of Object.entries({ 'docs/a.md': '[b](b.md) [missing](nope.md)\n', 'docs/b.md': '[local](../local.md)\n', 'docs/c.md': '[a](a.md) [readme](/README.md) [old](old.md)\n', 'local.md': 'x\n' })) writeFileSync(join(product, path), text);
  const tickets = [{ id: 'US-01', paths: ['docs/a.md'] }, { id: 'US-03', paths: ['docs/b.md'] }, { id: 'US-05', paths: ['docs/c.md'] }, { id: 'US-07', paths: ['docs/d.md'], dependsOn: ['US-01'] }];
  const failed = ticketFiles({ productRoot: product, tickets, passed: ['US-01', 'US-03', 'US-05', 'US-07'], changed: ['docs/a.md', 'docs/b.md', 'docs/c.md', 'docs/d.md', 'docs/old.md'],
    head: ['README.md', 'docs/old.md'], dependents: ids => ids.includes('US-01') ? ['US-07'] : [] });
  assert.deepEqual(failed, [{ ticket: 'US-01', missing: [], brokenLinks: [{ file: 'docs/a.md', link: 'b.md' }, { file: 'docs/a.md', link: 'nope.md' }] }, { ticket: 'US-03', missing: [], brokenLinks: [{ file: 'docs/b.md', link: '../local.md' }] },
    { ticket: 'US-05', missing: [], brokenLinks: [{ file: 'docs/c.md', link: 'a.md' }] }],
  'US-05 links to the file of US-01, which fails, while old.md stays, since no ticket commits its deletion; local.md is not in HEAD and no ticket writes it; each failed ticket is told against what is committed in the end');
});

test('ticketFiles: a link through a symbolic link does not resolve, and a Markdown file over the read limit fails unread', t => {
  const base = mkdtempSync(join(tmpdir(), 'ticket-files-')), product = join(base, 'product');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(product, 'docs'), { recursive: true });
  writeFileSync(join(base, 'outside.md'), 'outside\n'); symlinkSync(base, join(product, 'docs/out'));
  writeFileSync(join(product, 'docs/a.md'), '[through](out/outside.md) [link itself](out)\n'); writeFileSync(join(product, 'docs/big.md'), `[x](nope.md)\n${'a'.repeat(READ_LIMIT)}`);
  assert.deepEqual(ticketFiles({ productRoot: product, tickets: [{ id: 'US-01', paths: ['docs/**'], expectedPaths: ['docs/a.md'] }], passed: ['US-01'], changed: ['docs/a.md', 'docs/big.md', 'docs/out'], head: [], dependents: none }),
    [{ ticket: 'US-01', missing: [], brokenLinks: [{ file: 'docs/a.md', link: 'out/outside.md' }], tooLarge: ['docs/big.md'] }]);
});

test('linksOf takes a destination with balanced parentheses whole', () => {
  assert.deepEqual(linksOf('[x](foo(bar).md) [y](<my file.md>) ([z](z.md))'), ['foo(bar).md', '<my file.md>', 'z.md']);
});

test('linksOf reads a long run of unmatched backticks in linear time', () => {
  const tick = '`', text = `x${tick.repeat(8000)}${'a'.repeat(100000)} [late](late.md) ${tick.repeat(4000)}${`${tick}${tick}x`.repeat(2000)}`;
  const started = performance.now(), links = linksOf(text), took = performance.now() - started;
  assert.deepEqual(links, ['late.md']); assert.ok(took < 1000, `took ${Math.round(took)} ms`);
});

test('runSaid tells a run the file check failed, and one that waits on it, from a run whose check failed', () => {
  assert.equal(runSaid({ runId: 'R1', ticket: 'US-01', status: 'not-passed', ticketFiles: 'failed' }), 'R1 (its check passed; the kit\'s check of its files failed)');
  assert.equal(runSaid({ runId: 'R1', ticket: 'US-05', status: 'not-passed', waitsOn: ['US-01'] }), 'R1 (its check passed; it builds on US-01, which was not delivered)');
  assert.equal(runSaid({ runId: 'R1', ticket: 'US-03', status: 'not-passed' }), 'R1 (did not pass its check)');
});

test('after fails a passed ticket whose planned file is missing or whose Markdown links do not resolve, and the tickets that build on it; the others are committed', async t => {
  const f = live(t);
  const tickets = [ticket('US-01', ['docs/guide.md', 'docs/setup.md']), ticket('US-03', ['src/list/b.js']), ticket('US-05', ['src/list/c.js'], { dependsOn: ['US-01'] })];
  const broken = GUIDE.replace('[later](setup.md#run)', '[later](missing.md#run)');
  const { open, result } = await engineRun(f, tickets, { 'docs/guide.md': broken, 'src/list/b.js': '// b\n', 'src/list/c.js': '// c\n' });
  const closed = afterBatch({ ...f.common, result, run: ({ commands }) => commands.map(command => ({ command, exit: 0, timedOut: false, outputDigest: 'sha256:run', tail: '' })) });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.deepEqual(closed.findings.find(finding => finding.code === 'TICKET_FILES_FAILED'), { code: 'TICKET_FILES_FAILED', tickets: [{ ticket: 'US-01', missing: ['docs/setup.md'],
    brokenLinks: [{ file: 'docs/guide.md', link: 'setup.md' }, { file: 'docs/guide.md', link: './img/chart.png' }, { file: 'docs/guide.md', link: 'missing.md#run' }, { file: 'docs/guide.md', link: './setup.md' }] }] });
  assert.deepEqual(closed.tickets.map(entry => [entry.id, entry.status, entry.ticketFiles ?? null, entry.waitsOn ?? null]), [['US-01', 'not-passed', 'failed', null], ['US-03', 'passed', null, null], ['US-05', 'not-passed', null, ['US-01']]]);
  assert.deepEqual(closed.commits.map(commit => commit.ticket), ['US-03']); assert.equal(closed.holdAll, false); assert.equal(closed.status, 'review');
  assert.deepEqual(closed.setAside.map(entry => [entry.ticket, entry.state]), [['US-01', 'patch'], ['US-05', 'patch']]);
  assert.deepEqual(closed.checkRuns.commands.map(entry => entry.needed), [3, 3], 'the checker still owed a run for every ticket the engine passed');
  assert.match(closed.next.join('\n'), /check of the files of US-01 \(planned file docs\/setup\.md missing, link setup\.md in docs\/guide\.md names no path the commits leave in the product.*\) failed: they, and US-05, which build on them, did not pass and are not committed/);
  assert.match(f.ledger(), /CLOSED \(review\): 1 of 3 ticket\(s\) passed.*findings: TICKET_FILES_FAILED/);
  assert.deepEqual(changed(f), ['src/list/b.js']);
  codeReviewed(f);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors)); assert.deepEqual(done.commits.map(commit => commit.ticket), ['US-03']);
  const runsOf = earlierRuns(f.root, [{ id: open.runId, record: JSON.parse(f.read(`batches/${open.runId}/batch.json`)) }]);
  assert.deepEqual(['US-01', 'US-05'].map(id => runSaid(runsOf({ id }).every[0])), [`${open.runId} (its check passed; the kit's check of its files failed)`, `${open.runId} (its check passed; it builds on US-01, which was not delivered)`]);
});

test('after does not stop on a link that names a path through a file, a NUL byte or a name too long: each does not resolve', async t => {
  const f = live(t);
  const links = ['setup.md/foo', 'setup.md/', 'a%00.md', `${'x'.repeat(300)}.md`];
  const { result } = await engineRun(f, [ticket('US-01', ['docs/guide.md', 'docs/setup.md'])], { 'docs/guide.md': links.map(link => `[x](${link})`).join('\n'), 'docs/setup.md': setupOf('') });
  const closed = afterBatch({ ...f.common, result, run: passing });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.deepEqual(closed.findings.find(finding => finding.code === 'TICKET_FILES_FAILED')?.tickets, [{ ticket: 'US-01', missing: [], brokenLinks: links.map(link => ({ file: 'docs/guide.md', link })) }]);
});

test('after resolves links against the tree it commits: not a failed ticket\'s file, an ignored file or a path outside every ticket', async t => {
  const f = live(t);
  writeFileSync(join(f.product, '.gitignore'), 'notes/\n'); git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'ignore notes');
  mkdirSync(join(f.product, 'notes')); writeFileSync(join(f.product, 'notes/local.md'), 'x\n');
  const index = '[guide](guide.md) [notes](../notes/local.md) [stray](../tmp/stray.md) [app](../src/app.js) [ignore](/.gitignore)\n';
  const { result } = await engineRun(f, [ticket('US-01', ['docs/guide.md', 'docs/setup.md']), ticket('US-03', ['docs/index.md'])], { 'docs/guide.md': '# Guide\n', 'docs/index.md': index, 'tmp/stray.md': 'x\n' });
  const closed = afterBatch({ ...f.common, result, run: passing });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.deepEqual(closed.findings.find(finding => finding.code === 'TICKET_FILES_FAILED')?.tickets, [{ ticket: 'US-01', missing: ['docs/setup.md'], brokenLinks: [] },
    { ticket: 'US-03', missing: [], brokenLinks: ['guide.md', '../notes/local.md', '../tmp/stray.md'].map(link => ({ file: 'docs/index.md', link })) }]);
});

test('a planned file changed before the batch never reaches the file check: before refuses the batch', async t => {
  const f = live(t);
  mkdirSync(join(f.product, 'docs')); writeFileSync(join(f.product, 'docs/old.md'), '# Old\n'); git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'old');
  writeFileSync(join(f.product, 'docs/old.md'), '# Old, edited\n');
  const open = await beforeBatch({ ...f.common, batch: batchOf(ticket('US-01', ['docs/old.md', 'docs/new.md'])), runner: passing, startAsIs: true });
  assert.match(open.errors?.[0]?.reason ?? '', /already changed and lie where a ticket of this batch writes \(docs\/old\.md\)/);
});

// An after that dies after it set aside the failed tickets' work, or between two of them, is taken up again on a tree from
// which that work is gone: the verdict it kept, not the tree, says which tickets passed.
for (const between of [false, true]) test(`a resumed after keeps the file check's verdict when the earlier one died ${between ? 'between two set-asides' : 'after the set-asides'}`, async t => {
  const f = live(t);
  const tickets = [ticket('US-01', ['docs/guide.md', 'docs/setup.md']), ticket('US-03', ['src/list/b.js']), ticket('US-05', ['src/list/c.js'], { dependsOn: ['US-01'] })];
  const { open, result } = await engineRun(f, tickets, { 'docs/guide.md': '# Guide\n', 'src/list/b.js': '// b\n', 'src/list/c.js': '// c\n' });
  const died = afterBatch({ ...f.common, result, run: () => { throw new Error('killed while verifying'); } });
  assert.match(died.errors?.[0]?.reason ?? '', /killed while verifying/);
  assert.deepEqual(changed(f), ['src/list/b.js'], 'the first after set aside US-01 and US-05');
  if (between) { git(f.product, 'apply', join(f.root, leftAt(open.runId, 'US-05'))); rmSync(join(f.root, leftAt(open.runId, 'US-05'))); }
  const { pid, ...claim } = JSON.parse(f.read(AFTER_FILE));
  writeFileSync(join(f.root, AFTER_FILE), JSON.stringify({ ...claim, claimedAt: '2000-01-01T00:00:00.000Z' }));
  const closed = afterBatch({ ...f.common, result, run: passing });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.deepEqual(closed.tickets.map(entry => [entry.id, entry.status, entry.ticketFiles ?? null, entry.waitsOn ?? null]), [['US-01', 'not-passed', 'failed', null], ['US-03', 'passed', null, null], ['US-05', 'not-passed', null, ['US-01']]]);
  assert.deepEqual(closed.findings.find(finding => finding.code === 'TICKET_FILES_FAILED')?.tickets, [{ ticket: 'US-01', missing: ['docs/setup.md'], brokenLinks: [] }]);
  assert.deepEqual(closed.commits.map(commit => commit.ticket), ['US-03']); assert.deepEqual(changed(f), ['src/list/b.js']);
});

// Review R02-02: a verification command that rewrites a file the check passed. The check runs again on what the commands left;
// the commands judged a tree that held the file, so a failure holds every commit.
const RENDER = 'node render.cjs', renderer = to => "const f=require('fs'),p='guide.md';if(f.existsSync(p))f.writeFileSync(p,f.readFileSync(p,'utf8').replace('src/app.js','" + to + "'));";
const seeded = (f, files) => { for (const [path, body] of Object.entries(files)) writeFileSync(join(f.product, path), body); git(f.product, 'add', '.'); git(f.product, 'commit', '-qm', 'seed'); };
const headOf = f => git(f.product, 'rev-parse', 'HEAD').trim();

test('a command that rewrites a valid link to a missing target holds every commit, and HEAD does not move', async t => {
  const f = live(t, { commands: [RENDER] });
  seeded(f, { 'render.cjs': renderer('missing.md') });
  const { result } = await engineRun(f, [ticket('T-2', ['guide.md'])], { 'guide.md': '[API](src/app.js)\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.ok(!closed.findings.some(finding => finding.code === 'TICKET_FILES_FAILED'), 'the files passed before the commands ran');
  assert.deepEqual(closed.findings.find(finding => finding.code === 'TICKET_FILES_CHANGED_BY_COMMANDS'), { code: 'TICKET_FILES_CHANGED_BY_COMMANDS', tickets: [{ ticket: 'T-2', missing: [], brokenLinks: [{ file: 'guide.md', link: 'missing.md' }] }] });
  assert.deepEqual([closed.holdAll, closed.commits], [true, []]);
  assert.ok(closed.next.some(line => /After the verification commands ran, the kit's check of the files of T-2 \(link missing\.md in guide\.md .*\) failed.*Replan these tickets/.test(line)), JSON.stringify(closed.next));
  const start = headOf(f);
  assert.match(commitBatch(f.common).errors?.[0]?.reason ?? '', /Every commit of this batch is held \(.*TICKET_FILES_CHANGED_BY_COMMANDS/);
  assert.equal(headOf(f), start);
});

test('a command that rewrites a valid link to another valid target commits as verified', async t => {
  const f = live(t, { commands: [RENDER] });
  seeded(f, { 'render.cjs': renderer('src/other.js'), 'src/other.js': 'export const y = 2;\n' });
  const { result } = await engineRun(f, [ticket('T-2', ['guide.md'])], { 'guide.md': '[API](src/app.js)\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.ok(!closed.findings.some(finding => ['TICKET_FILES_FAILED', 'TICKET_FILES_CHANGED_BY_COMMANDS'].includes(finding.code)), JSON.stringify(closed.findings));
  codeReviewed(f);
  const done = commitBatch(f.common);
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(done.verification.committedTree, 'verified');
});

test('an after that died once the commands rewrote a link is resumed: its kept verdict passed, the check on the tree the commands leave holds every commit', async t => {
  const f = live(t, { commands: [RENDER] });
  seeded(f, { 'render.cjs': renderer('missing.md') });
  const { result } = await engineRun(f, [ticket('T-2', ['guide.md'])], { 'guide.md': '[API](src/app.js)\n' });
  const died = afterBatch({ ...f.common, result, run: options => { runCommands(options); throw new Error('killed after verifying'); } });
  assert.match(died.errors?.[0]?.reason ?? '', /killed after verifying/);
  const { pid, ...claim } = JSON.parse(f.read(AFTER_FILE));
  assert.deepEqual(claim.ticketFiles, [], 'the kept verdict is the one before the commands');
  writeFileSync(join(f.root, AFTER_FILE), JSON.stringify({ ...claim, claimedAt: '2000-01-01T00:00:00.000Z' }));
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.ok(!closed.findings.some(finding => finding.code === 'TICKET_FILES_FAILED'));
  assert.deepEqual(closed.findings.find(finding => finding.code === 'TICKET_FILES_CHANGED_BY_COMMANDS')?.tickets, [{ ticket: 'T-2', missing: [], brokenLinks: [{ file: 'guide.md', link: 'missing.md' }] }]);
  assert.equal(closed.holdAll, true);
});

test('resolve holds a ticket whose link names a file of a ticket a review held, and commits the rest as verified', async t => {
  const f = live(t, { commands: ['pwd'] });
  const tickets = [ticket('US-01', ['src/authz.js']), ticket('US-03', ['docs/guide.md']), ticket('US-05', ['src/list/c.js'])];
  await runBatch(f, tickets, { 'src/authz.js': '// a\n', 'docs/guide.md': '[authz](../src/authz.js)\n', 'src/list/c.js': '// c\n' });
  const brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief, { report: failing(reportOf(brief), 'US-01', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  codePassed(f);
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.removed.map(({ ticket: id, reason, brokenLinks }) => [id, reason, brokenLinks ?? null]), [['US-01', 'rejected', null], ['US-03', 'ticket-files-failed', [{ file: 'docs/guide.md', link: '../src/authz.js' }]]]);
  const done = commitBatch(f.common);
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual([done.commits.map(commit => commit.ticket), done.verification.committedTree], [['US-05'], 'verified']);
});

test('resolve checks the files again after its commands held more tickets: a link to a ticket they held is held too, even by a plain commit', async t => {
  const f = live(t, { commands: ['node gate.cjs'] });
  seeded(f, { 'gate.cjs': "const f=require('fs');process.exit(f.existsSync('src/list/c.js')&&!f.existsSync('src/authz.js')?1:0);" });
  const tickets = [ticket('US-03', ['docs/guide.md']), ticket('US-01', ['src/authz.js']), ticket('US-05', ['src/list/c.js'])];
  await runBatch(f, tickets, { 'docs/guide.md': '[c](../src/list/c.js)\n', 'src/authz.js': '// a\n', 'src/list/c.js': '// c\n' });
  const brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief, { report: failing(reportOf(brief), 'US-01', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  codePassed(f);
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.removed.map(({ ticket: id, reason }) => [id, reason]), [['US-01', 'rejected'], ['US-05', 'verification-failed-after-removal'], ['US-03', 'ticket-files-failed']]);
  const start = headOf(f), done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual([done.commits, headOf(f)], [[], start]);
});

test('after passes a document ticket whose planned files exist and whose links resolve', async t => {
  const f = live(t);
  const guide = GUIDE.replace('![a chart](./img/chart.png)', 'a chart');
  const { result } = await engineRun(f, [ticket('US-01', ['docs/guide.md', 'docs/setup.md']), ticket('US-03', ['src/list/b.js'])],
    { 'docs/guide.md': guide, 'docs/setup.md': setupOf('Back to [the guide](guide.md).'), 'src/list/b.js': '// b\n' });
  const closed = afterBatch({ ...f.common, result, run: ({ commands }) => commands.map(command => ({ command, exit: 0, timedOut: false, outputDigest: 'sha256:run', tail: '' })) });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.ok(!closed.findings.some(finding => finding.code === 'TICKET_FILES_FAILED'), JSON.stringify(closed.findings));
  assert.deepEqual(closed.commits.map(commit => commit.ticket), ['US-01', 'US-03']);
  codeReviewed(f);
  assert.deepEqual(f.commit().commits.map(commit => commit.ticket), ['US-01', 'US-03']); assert.deepEqual(changed(f), []);
});
