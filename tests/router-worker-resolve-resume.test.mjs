// Review finding R30-02: a resolve that died after it journaled a held patch and before it removed that work finishes
// the removal when run again, so the commands judge the planned tree alone; an edit made since is never discarded.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { commitBatch } from '../src/router-worker/batch-commit.mjs';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { resolveBatch } from '../src/router-worker/review-resolve.mjs';
import { live, ticket, runBatch, engineRun, reportOf, failing, transcriptOf, codePassed } from './fixtures/router-worker/review.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';

const DEP = 'src/list/b.js', RESOLUTION = 'rw-batch-resolution.json', REASON = 'ran the commands on the planned commits: all passed';
const ITEMS = [ticket('US-01', ['src/authz.js']), ticket('US-02', [DEP], { dependsOn: ['US-01'] }), ticket('US-03', ['src/list/c.js'])];
const EDITS = { 'src/authz.js': '// a\n', [DEP]: '// b\n', 'src/list/c.js': '// c\n' };

// Each run of the commands passes and records whether the held work was in the tree when it ran; `write` is done during it.
const recording = (seen, write) => ({ productRoot, commands }) => { seen.push(fs.existsSync(join(productRoot, DEP))); write?.(productRoot); return commands.map(command => ({ command, exit: 0, timedOut: false, outputDigest: 'sha256:run', tail: '' })); };
// Throws once right after the resolution journal is written in a state `when` matches.
function interruptWhen(f, when) {
  const realRename = fs.renameSync;
  fs.renameSync = (src, dst) => { realRename(src, dst); if (dst === join(f.root, RESOLUTION) && when(JSON.parse(fs.readFileSync(dst)))) throw new Error('fixture: interrupt after the journal write'); };
  syncBuiltinESMExports();
  return () => { fs.renameSync = realRename; syncBuiltinESMExports(); };
}

// Security rejects US-01; resolve dies right after the journal names US-02's held patch.
async function interrupted(t) {
  const f = live(t, { commands: ['pwd'] });
  await runBatch(f, ITEMS, EDITS);
  const brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief, { report: failing(reportOf(brief), 'US-01', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  codePassed(f);
  const restore = interruptWhen(f, journal => journal.removed?.some(entry => entry.ticket === 'US-02'));
  try { assert.match(f.resolve().errors[0].reason, /fixture: interrupt/); } finally { restore(); }
  assert.ok(fs.existsSync(join(f.product, DEP)), 'the interruption left the held work in the tree');
  return f;
}

test('resolve run again removes the held work the journal names, and the commands judge the planned tree alone', async t => {
  const f = await interrupted(t), seen = [];
  const resumed = resolveBatch({ ...f.common, run: recording(seen) });
  assert.equal(resumed.errors, undefined, JSON.stringify(resumed));
  assert.deepEqual(seen, [false], 'the commands ran once, on a tree without the held work');
  assert.deepEqual(resumed.removed.map(entry => entry.ticket), ['US-01', 'US-02']);
  assert.deepEqual(resumed.verification.wrote, []);
  assert.ok(!fs.existsSync(join(f.product, DEP)) && !fs.existsSync(join(f.product, 'src/authz.js')));
  for (const entry of resumed.removed) assert.ok(fs.existsSync(join(f.root, entry.patch)), `${entry.patch} is kept`);
  const done = commitBatch(f.common);
  assert.equal(done.errors, undefined, JSON.stringify(done));
  assert.deepEqual([done.commits.map(commit => commit.ticket), done.verification.committedTree, done.left], [['US-03'], 'verified', []]);
});

test('an edit made to the held work after the interruption stops resolve, and stays in the tree', async t => {
  const f = await interrupted(t);
  fs.writeFileSync(join(f.product, DEP), '// b, edited by hand\n');
  const refused = f.resolve();
  assert.match(refused.errors?.[0]?.reason ?? '', /src\/list\/b\.js of held ticket US-02 changed since resolve saved/);
  assert.equal(fs.readFileSync(join(f.product, DEP), 'utf8'), '// b, edited by hand\n');
});

test('a removal done before a resolve died is not judged again: a command that wrote there since is reported, not taken for an edit', async t => {
  const f = live(t, { commands: ['pwd'] });
  await runBatch(f, ITEMS, EDITS);
  const brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief, { report: failing(reportOf(brief), 'US-01', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  codePassed(f);
  // The commands write into a removed ticket's path; resolve dies once their outcome is journaled.
  const restore = interruptWhen(f, journal => journal.verification?.ran === true);
  try { assert.match(resolveBatch({ ...f.common, run: recording([], root => fs.writeFileSync(join(root, 'src/authz.js'), '// written by a command\n')) }).errors[0].reason, /fixture: interrupt/); }
  finally { restore(); }
  const resumed = f.resolve();
  assert.equal(resumed.errors, undefined, JSON.stringify(resumed));
  assert.ok(resumed.verification.wrote.includes('src/authz.js'));
  assert.equal(fs.readFileSync(join(f.product, 'src/authz.js'), 'utf8'), '// written by a command\n');
});

// Review R02-01, through resolve: its run of the commands on what is left is held to the rule after's run is.
test('resolve\'s run of the commands that changes a tracked file outside the commits: commit refuses and names it', async t => {
  const f = live(t, { commands: ['pwd'] });
  fs.writeFileSync(join(f.product, 'schema-version.txt'), '1'); git(f.product, 'add', '.'); git(f.product, 'commit', '-qm', 'schema');
  await runBatch(f, ITEMS, EDITS);
  const brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief, { report: failing(reportOf(brief), 'US-01', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  codePassed(f);
  const resolved = resolveBatch({ ...f.common, run: recording([], root => fs.writeFileSync(join(root, 'schema-version.txt'), '2')) });
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved));
  assert.deepEqual([resolved.verification.ran, resolved.verification.failed, resolved.verification.outside, resolved.verification.outsideTracked], [true, false, ['schema-version.txt'], ['schema-version.txt']]);
  const start = git(f.product, 'rev-parse', 'HEAD'), refused = commitBatch(f.common);
  assert.match(refused.errors?.[0]?.reason ?? '', /changed schema-version\.txt, which no commit carries as they left it/);
  assert.equal(git(f.product, 'rev-parse', 'HEAD'), start);
  const done = commitBatch({ ...f.common, notVerified: REASON });
  assert.deepEqual([done.errors, done.commits.map(commit => commit.ticket), done.verification.committedTree], [undefined, ['US-03'], 'not-verified']);
});

// Security rejects US-01, then compat.txt, tracked and in no ticket, is edited by hand before resolve runs the commands again.
async function editedBeforeResolve(t) {
  const f = live(t, { commands: ['node check.cjs'] });
  fs.writeFileSync(join(f.product, 'compat.txt'), 'off');
  fs.writeFileSync(join(f.product, 'check.cjs'), "const fs = require('fs'), onlyTicketTwo = fs.existsSync('src/item.js') && !fs.existsSync('src/authz.js'), compatOn = fs.readFileSync('compat.txt', 'utf8') === 'on'; process.exit(onlyTicketTwo && !compatOn ? 1 : 0);\n");
  git(f.product, 'add', '.'); git(f.product, 'commit', '-qm', 'seed');
  await runBatch(f, [ticket('US-01', ['src/authz.js']), ticket('US-02', ['src/item.js'])], { 'src/authz.js': '// a\n', 'src/item.js': '// b\n' });
  const brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief, { report: failing(reportOf(brief), 'US-01', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  codePassed(f);
  fs.writeFileSync(join(f.product, 'compat.txt'), 'on');
  const resolved = f.resolve();
  assert.deepEqual([resolved.errors, resolved.commits.map(commit => commit.ticket), resolved.verification.failed], [undefined, ['US-02'], false]);
  return f;
}

test('a hand edit outside the commits that resolve\'s run of the commands started on: commit refuses and names it, and the edit stays', async t => {
  const f = await editedBeforeResolve(t), start = git(f.product, 'rev-parse', 'HEAD');
  assert.match(commitBatch(f.common).errors?.[0]?.reason ?? '', /judged a tree that already held compat\.txt/);
  assert.equal(git(f.product, 'rev-parse', 'HEAD'), start);
  assert.equal(fs.readFileSync(join(f.product, 'compat.txt'), 'utf8'), 'on');
});

test('the same hand edit under --not-verified: the ticket left is committed as not verified, and the edit stays in the tree and in left', async t => {
  const f = await editedBeforeResolve(t), done = commitBatch({ ...f.common, notVerified: REASON });
  assert.deepEqual([done.errors, done.commits.map(commit => commit.ticket), done.verification.committedTree, done.left], [undefined, ['US-02'], 'not-verified', ['compat.txt']]);
  assert.match(done.verification.reason, /judged a tree that already held compat\.txt/);
  assert.equal(fs.readFileSync(join(f.product, 'compat.txt'), 'utf8'), 'on');
});

test('an untracked output that after\'s run of the commands left in the tree counts the same: resolve\'s run started on it, so the commit is not verified', async t => {
  const f = live(t, { commands: ['node report.cjs'] });
  fs.writeFileSync(join(f.product, 'report.cjs'), "require('fs').writeFileSync('report.txt', 'same every run\\n');\n");
  git(f.product, 'add', '.'); git(f.product, 'commit', '-qm', 'seed');
  const { result } = await engineRun(f, [ticket('US-01', ['src/authz.js']), ticket('US-02', ['src/item.js'])], { 'src/authz.js': '// a\n', 'src/item.js': '// b\n' });
  assert.equal(afterBatch({ ...f.common, result }).errors, undefined);
  const brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief, { report: failing(reportOf(brief), 'US-01', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  codePassed(f);
  assert.equal(f.resolve().errors, undefined);
  assert.match(commitBatch(f.common).errors?.[0]?.reason ?? '', /judged a tree that already held report\.txt/);
  const done = commitBatch({ ...f.common, notVerified: REASON });
  assert.deepEqual([done.errors, done.commits.map(commit => commit.ticket), done.verification.committedTree], [undefined, ['US-02'], 'not-verified']);
  assert.match(done.verification.reason, /judged a tree that already held report\.txt/);
});

const REJECTED = 'src/authz.js', GUIDE = 'docs/guide.md', NOTES = 'docs/notes.md';
// Security rejects the ticket of REJECTED; the code reviewer passes every ticket.
async function reviewedWith(t, tickets, edits) {
  const f = live(t, { commands: ['pwd'] });
  await runBatch(f, tickets, edits);
  const brief = f.brief('security'), held = tickets.find(entry => entry.paths.includes(REJECTED)).id;
  assert.equal(f.judge('security', transcriptOf(f, brief, { report: failing(reportOf(brief), held, 'kit.sec.secret-in-code') })).outcome, 'accepted');
  codePassed(f);
  return f;
}
// Each run records which of `files` it judged; `act` is what the commands do then, and gives their exit code.
const judging = (seen, files, act) => ({ productRoot, commands }) => { seen.push(files.filter(file => fs.existsSync(join(productRoot, file)))); const exit = act?.(productRoot, seen.length) ?? 0; return commands.map(command => ({ command, exit, timedOut: false, outputDigest: 'sha256:run', tail: '' })); };
const heldBy = resolved => { assert.equal(resolved.errors, undefined, JSON.stringify(resolved)); return resolved.removed.map(entry => [entry.ticket, entry.reason]); };

// The commands pass and write a page under the folder of US-02 whose link does not resolve: US-02 is held for it after the run, and US-04 waits on US-02.
const PLAN = ['docs/index.md', 'src/list/c.js', 'src/list/d.js'];
const GENERATES = [ticket('US-01', [REJECTED]), ticket('US-02', ['docs/**'], { expectedPaths: [PLAN[0]] }), ticket('US-03', [PLAN[1]]), ticket('US-04', [PLAN[2]], { dependsOn: ['US-02'] })];
const generated = t => reviewedWith(t, GENERATES, { [REJECTED]: '// a\n', [PLAN[0]]: 'index\n', [PLAN[1]]: '// c\n', [PLAN[2]]: '// d\n' });
const writesPage = root => fs.writeFileSync(join(root, 'docs/page.md'), '[gone](missing.md)\n');
const HELD_AFTER_PASS = [['US-01', 'rejected'], ['US-02', 'ticket-files-failed'], ['US-04', 'dependency-held']];

test('a ticket held once the commands had passed, and the one that waits on it: the commands run again on what is left', async t => {
  const f = await generated(t), seen = [], resolved = resolveBatch({ ...f.common, run: judging(seen, PLAN, writesPage) });
  assert.deepEqual(heldBy(resolved), HELD_AFTER_PASS);
  assert.deepEqual(seen, [PLAN, [PLAN[1]]], 'the last run judged the tree that is committed');
  assert.deepEqual([resolved.commits.map(commit => commit.ticket), resolved.verification.outsideAtStart], [['US-03'], ['docs/page.md']]);
  assert.match(commitBatch(f.common).errors?.[0]?.reason ?? '', /judged a tree that already held docs\/page\.md outside the commits/, 'a pass beside the page the first run left is not one of the commits');
});

test('the commands that fail on what is left after such a hold decide, not the pass before it', async t => {
  const f = await generated(t), resolved = resolveBatch({ ...f.common, run: judging([], PLAN, (root, count) => { writesPage(root); return count === 1 ? 0 : 1; }) });
  assert.deepEqual(heldBy(resolved), [...HELD_AFTER_PASS, ['US-03', 'verification-failed-after-removal']]);
  assert.deepEqual([resolved.verification.failed, resolved.commits], [true, []]);
});

test('a resolve that died between such a hold and the second run runs the commands again when resumed', async t => {
  const f = await generated(t), seen = [], restore = interruptWhen(f, journal => journal.removed.some(entry => entry.ticket === 'US-02' && entry.cleared));
  try { assert.match(resolveBatch({ ...f.common, run: judging(seen, PLAN, writesPage) }).errors[0].reason, /fixture: interrupt/); } finally { restore(); }
  assert.deepEqual(seen, [PLAN]);
  assert.deepEqual(heldBy(resolveBatch({ ...f.common, run: judging(seen, PLAN) })), HELD_AFTER_PASS);
  assert.deepEqual(seen, [PLAN, [PLAN[1]]]);
});

test('a resumed resolve holds the tickets an uninterrupted one holds, no other one', async t => {
  const tickets = [ticket('US-01', [GUIDE]), ticket('US-02', ['src/list/b.js']), ticket('US-03', [NOTES]), ticket('US-04', [REJECTED])];
  const prepared = () => reviewedWith(t, tickets, { [GUIDE]: '[notes](notes.md)\n', 'src/list/b.js': '// b\n', [NOTES]: 'notes\n', [REJECTED]: '// a\n' });
  // The commands change the file of US-03, which is held for it; the link of US-01 to that file then breaks.
  const run = judging([], [], root => fs.appendFileSync(join(root, NOTES), 'more\n'));
  const whole = heldBy(resolveBatch({ ...(await prepared()).common, run }));
  assert.deepEqual(whole, [['US-04', 'rejected'], ['US-03', 'verification-failed-after-removal'], ['US-01', 'ticket-files-failed']]);
  const f = await prepared(), restore = interruptWhen(f, journal => journal.removed.some(entry => entry.ticket === 'US-01' && entry.cleared));
  try { assert.match(resolveBatch({ ...f.common, run }).errors[0].reason, /fixture: interrupt/); } finally { restore(); }
  assert.deepEqual(heldBy(f.resolve()), whole);
});
