// ADR 0011, amendments of 2026-12-01 and 2026-12-02: commits made on the product outside the kit's batches are briefed, each
// with its diff, for the reviewers their paths trigger, judged like a periodic review, and count toward the periodic interval.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { outsideNow } from '../src/router-worker/outside-commits.mjs';
import { outsideBrief, judgeOutside, recordOutsideNoAnswer, periodicBrief, periodicDue } from '../src/router-worker/review-periodic.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, edits, transcriptOf, reportOf, failing, changed, briefReads, flaggedReads, codeReviewed, setStart } from './fixtures/router-worker/review.mjs';

function team(t, interval = 25) {
  const f = live(t);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, `At counter = \`${interval}\``));
  return { ...f,
    outsideBrief: (reviewer, commits) => outsideBrief({ ...f.common, reviewer, ...(commits ? { commits } : {}) }),
    outside: (reviewer, transcript, extra = {}) => judgeOutside({ ...f.common, reviewer, transcript, projectsRoot: f.projectsRoot, ...extra }),
    silent: (reviewer, reason) => recordOutsideNoAnswer({ ...f.common, reviewer, reason, projectsRoot: f.projectsRoot }),
    outsideLines: () => f.lines('reviews/outside.jsonl') };
}
// A commit made by hand on the product's branch, as the PM makes one outside a batch.
function byHand(f, path, text = `// ${path} by hand\n`) {
  mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), text);
  git(f.product, 'add', '--', path); git(f.product, 'commit', '-q', '-m', `add ${path} by hand`);
  return git(f.product, 'rev-parse', 'HEAD').trim();
}
async function committed(f, tickets, fields) {
  const { open } = await runBatch(f, tickets, edits(tickets.flatMap(entry => entry.paths)), fields);
  codeReviewed(f); const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  return done;
}
const next = f => f.before(batchOf(ticket('US-99', ['src/next.js'])));
// A reviewer dispatched with the short prompt: it Reads the brief from its file, `limit` lines a Read, then each flagged file.
const byFile = (f, made, limit) => transcriptOf(f, made, { prompt: made.prompt, reads: [...briefReads(made, limit), ...flaggedReads(f, made)],
  handback: `Review done.\n\n\`\`\`json\n${JSON.stringify(reportOf(made), null, 2)}\n\`\`\`\n` });
// The code reviewer's turn of an outside review, for a test about the other two: it is briefed and accepts.
const codeOutside = f => assert.equal(f.outside('code', transcriptOf(f, f.outsideBrief('code'))).outcome, 'accepted');
const every = path => ({ reviewer: 'code', trigger: 'kit.every-change', path });
const projectTrigger = (f, id, glob) => writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [{ id, reviewers: ['security'], match: { glob: [glob] } }], rules: [], adrs: [] }));

test('a commit made outside the kit after a batch is briefed with no flag, judged by each reviewer, and the review closes', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const sha = byHand(f, 'migrations/hand.sql');
  const security = f.outsideBrief('security');
  assert.equal(security.errors, undefined, JSON.stringify(security.errors));
  assert.deepEqual(security.record.tickets.map(item => [item.id, item.shas, item.runs, item.flaggedFiles]), [[`commit-${sha.slice(0, 12)}`, [sha], [], ['migrations/hand.sql']]]);
  assert.match(security.brief, /^# Outside review brief: security, review outside-\S+, attempt 1$/m);
  assert.match(security.brief, /## Commits made outside the kit/);
  assert.match(security.brief, /add migrations\/hand\.sql by hand/, 'the commit subject is its title');
  assert.ok(security.brief.includes(join(f.product, 'migrations/hand.sql')) && !security.brief.includes(join(f.product, 'src/one.js')), 'only the outside commit is in scope');
  assert.equal(f.state(), 'review');
  assert.match(refusal(await next(f)).reason, /An outside review \(outside-\S+\) is not over.*rw-batch\.mjs outside-brief/);
  assert.match(refusal(periodicBrief({ ...f.common, reviewer: 'security' })).reason, /An outside review .* is not over/);
  const judged = f.outside('security', transcriptOf(f, security));
  assert.deepEqual([judged.outcome, judged.passed, judged.next], ['accepted', [sha], 'Still to review: architect, code; brief with: rw-batch.mjs outside-brief --reviewer <reviewer> --instance <instance-root>']);
  assert.equal(f.outside('architect', transcriptOf(f, f.outsideBrief('architect'))).outcome, 'accepted');
  codeOutside(f);
  assert.equal(f.state(), 'closed', 'each reviewer has an outcome: the review state closes');
  assert.deepEqual(f.outsideLines().map(line => [line.stage, line.reviewer, line.outcome, line.counted]), [['outside-review', 'security', 'accepted', [sha]], ['outside-review', 'architect', 'accepted', [sha]], ['outside-review', 'code', 'accepted', [sha]]]);
  assert.match(f.ledger(), /OUTSIDE REVIEW outside-\S+ security ACCEPTED \(attempt 1\): 1 commit\(s\) made outside the kit reviewed, no finding; nothing is held/);
  assert.match(refusal(f.outsideBrief('security')).reason, /No commit made outside the kit is left for security to review/, 'a judged commit is not briefed again');
  assert.equal((await next(f)).errors, undefined);
});

test('in a team with no recorded start, a commit made before the first batch is named with --commit; a kit commit, a stranger or a non-id is refused', async t => {
  const f = setStart(team(t), undefined);
  const early = byHand(f, 'migrations/skeleton.sql');
  assert.match(refusal(f.outsideBrief('security')).reason, /No commit made outside the kit is left.*--commit <sha>/, 'no batch record names a commit before the first batch');
  assert.match(refusal(f.outsideBrief('security', ['not-a-sha'])).reason, /not-a-sha is not a commit id/);
  assert.match(refusal(f.outsideBrief('security', ['abcdef1234'])).reason, /abcdef1234 names no commit of the product repository/);
  const security = f.outsideBrief('security', [early.slice(0, 10)]);
  assert.deepEqual(security.record.counted, [early]);
  assert.equal(f.outside('security', transcriptOf(f, security)).outcome, 'accepted');
  // The other reviewer is briefed by the command, and finds the commit an accepted outside review counted without naming it.
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'outside-brief', '--reviewer', 'architect', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /^# Outside review brief: architect, review outside-\S+, attempt 1$/m);
  const record = JSON.parse(f.read('rw-outside-review-architect.json')).entries.at(-1), architect = { record, brief: f.read(`reviews/briefs/${record.id}/architect-1.md`) };
  assert.deepEqual(record.counted, [early]);
  assert.equal(f.outside('architect', transcriptOf(f, architect)).outcome, 'accepted');
  codeOutside(f);
  const kit = (await committed(f, [ticket('US-01', ['src/one.js'])])).commits[0].sha;
  assert.match(refusal(f.outsideBrief('security', [kit])).reason, /was committed by the kit in a batch/);
});

test('an empty commit made outside the kit is counted with nothing to read; a merge is read for what its resolution brought', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const base = git(f.product, 'rev-parse', 'HEAD').trim();
  git(f.product, 'commit', '-q', '--allow-empty', '-m', 'empty by hand');
  const empty = git(f.product, 'rev-parse', 'HEAD').trim(), nothing = f.outsideBrief('security');
  assert.deepEqual([nothing.outcome, nothing.counted], ['nothing-to-review', [empty]], JSON.stringify(nothing.errors));
  assert.match(refusal(f.outsideBrief('security')).reason, /No commit made outside the kit is left for security/);
  git(f.product, 'checkout', '-q', '-b', 'side', base); const side = byHand(f, 'migrations/side.sql');
  // An evil merge: the resolution adds a file neither parent holds.
  git(f.product, 'checkout', '-q', 'work'); git(f.product, 'merge', '-q', '--no-ff', '--no-commit', 'side');
  writeFileSync(join(f.product, 'migrations/evil.sql'), '-- evil\n'); git(f.product, 'add', '--', 'migrations/evil.sql'); git(f.product, 'commit', '-q', '-m', 'merge side');
  const merge = git(f.product, 'rev-parse', 'HEAD').trim(), architect = f.outsideBrief('architect');
  assert.equal(architect.errors, undefined, JSON.stringify(architect.errors));
  assert.deepEqual(architect.record.tickets.map(item => [item.shas, item.flaggedFiles]), [[[side], ['migrations/side.sql']], [[merge], ['migrations/evil.sql']]]);
  assert.ok(architect.brief.includes(join(f.product, 'migrations/evil.sql')), 'the file the merge itself added is in the brief');
  assert.match(architect.brief, new RegExp(`^commit-${merge.slice(0, 12)}, a merge: .*first parent.*\\n\`+diff\\n[^\`]*\\n\\+-- evil\\n`, 'm'), 'and so is its diff, against its first parent');
  const named = f.outsideBrief('security', [merge]);
  assert.equal(named.errors, undefined, JSON.stringify(named.errors));
  assert.deepEqual(named.record.tickets.map(item => [item.shas, item.flaggedFiles]), [[[side], ['migrations/side.sql']], [[merge], ['migrations/evil.sql']]], 'a merge may be named with --commit');
});

test('every commit made outside the kit is counted and briefed, the 101st and later included', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  for (let i = 1; i <= 100; i++) git(f.product, 'commit', '-q', '--allow-empty', '-m', `empty ${i}`);
  const late = byHand(f, 'src/late-secret.js'), security = f.outsideBrief('security');
  assert.equal(security.errors, undefined, JSON.stringify(security.errors));
  assert.equal(security.record.counted.length, 101);
  assert.deepEqual(security.record.tickets.map(item => [item.shas, item.flaggedFiles]), [[[late], ['src/late-secret.js']]]);
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security'], kit: f.kit }).due, [{ reviewer: 'security', pending: 102 }]);
});

test('commits made outside the kit are counted when the end of the newest batch cannot be told, and refused when they cannot be listed', async t => {
  const f = team(t);
  const done = await committed(f, [ticket('US-01', ['src/one.js'])]), start = JSON.parse(f.read(`batches/${done.runId}/batch.json`)).productHead;
  const hand = byHand(f, 'migrations/hand.sql');
  writeFileSync(join(f.root, 'batches', done.runId, 'batch.json'), 'not json');
  const security = f.outsideBrief('security');
  assert.equal(security.errors, undefined, JSON.stringify(security.errors));
  assert.deepEqual(security.record.counted, [hand], 'the newest batch record cannot be read: the commit is counted all the same');
  git(f.product, 'reset', '-q', '--hard', start); const rebuilt = byHand(f, 'src/rebuilt.js');
  assert.deepEqual(outsideNow(f.root, f.product).commits, [rebuilt], 'the branch rebuilt: the commit no archived batch holds is counted');
  git(f.product, 'checkout', '-q', '--detach');
  assert.match(refusal(f.outsideBrief('architect')).reason, /cannot be counted \(The product repository is not on a branch; check out its working branch\), and none may go uncounted/);
  assert.throws(() => periodicDue({ instance: f.root, reviewers: ['security'], kit: f.kit }), /cannot be counted \(The product repository is not on a branch/);
});

test('commits made outside the kit count toward the periodic review; one a reviewer passed is out of its periodic scope', async t => {
  const f = team(t, 2);
  const kit = (await committed(f, [ticket('US-01', ['src/one.js'])])).commits[0].sha;
  const sha = byHand(f, 'migrations/hand.sql');
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security', 'architect'], kit: f.kit }).due, [{ reviewer: 'security', pending: 2 }, { reviewer: 'architect', pending: 2 }]);
  assert.equal(refusal(await next(f)).code, 'PERIODIC_REVIEW_DUE');
  const outside = f.outsideBrief('security');
  assert.equal(f.outside('security', transcriptOf(f, outside)).outcome, 'accepted');
  assert.equal(f.outside('architect', transcriptOf(f, f.outsideBrief('architect'))).outcome, 'accepted');
  codeOutside(f);
  const security = periodicBrief({ ...f.common, reviewer: 'security' });
  assert.equal(security.errors, undefined, JSON.stringify(security.errors));
  assert.deepEqual(security.record.counted, [kit, sha], 'both commits are counted');
  assert.deepEqual(security.record.tickets.map(item => item.id), ['US-01'], 'the commit security passed in its outside review is out of its scope');
});

test('a failed rule in an outside review is a finding for the PM; no commit is touched; not obtained twice is recorded', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const sha = byHand(f, 'migrations/hand.sql'), head = git(f.product, 'rev-parse', 'HEAD').trim(), made = f.outsideBrief('security'), id = `commit-${sha.slice(0, 12)}`;
  const judged = f.outside('security', transcriptOf(f, made, { report: failing(reportOf(made), id, made.record.ruleIds[0]) }));
  assert.equal(judged.outcome, 'accepted');
  assert.deepEqual([judged.findings.map(item => [item.ticket, item.verdict, item.shas]), judged.passed], [[[id, 'RED', [sha]]], []]);
  assert.equal(git(f.product, 'rev-parse', 'HEAD').trim(), head); assert.deepEqual(changed(f), []);
  const architect = f.outsideBrief('architect');
  assert.equal(f.outside('architect', transcriptOf(f, architect, { reads: [] })).outcome, 'refused');
  assert.equal(f.outsideBrief('architect').record.attempt, 2);
  const second = f.silent('architect', 'the dispatch left no transcript');
  assert.deepEqual([second.outcome, second.next], ['not-obtained', 'The outside review by architect was not obtained: report it to the owner. Still to review: code; brief with: rw-batch.mjs outside-brief --reviewer <reviewer> --instance <instance-root>']);
  codeOutside(f);
  assert.equal(f.state(), 'closed');
});

test('one outside brief holds every unjudged commit and each one named, with its changed paths and then its diff; a rename and a binary file are named; one accepted review records each commit', async t => {
  const f = setStart(team(t), undefined);
  projectTrigger(f, 'app-entry', 'src/app.js');
  const root = git(f.product, 'rev-list', '--max-parents=0', 'HEAD').trim();
  const first = byHand(f, 'migrations/first.sql', 'create table first (id int);\n'), second = byHand(f, 'migrations/second.sql', 'create table second (id int);\n');
  byHand(f, 'migrations/kept.sql', 'select 1; -- the whole of a file that is only renamed\n');
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const edit = byHand(f, 'migrations/first.sql', 'create table first (id bigint);\n');
  git(f.product, 'mv', 'migrations/kept.sql', 'migrations/moved.sql'); writeFileSync(join(f.product, 'migrations/seed.bin'), Buffer.from([0, 1, 2, 0, 255]));
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'move and seed');
  const moved = git(f.product, 'rev-parse', 'HEAD').trim(), all = [edit, moved, first, second, root];
  const made = f.outsideBrief('security', [first, second.slice(0, 10), root]);
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  assert.deepEqual([made.record.counted, made.record.tickets.map(item => item.shas)], [all, all.map(sha => [sha])], 'one brief over the commits since the batch and the three named');
  const at = text => { const found = made.brief.indexOf(text); assert.notEqual(found, -1, `the brief holds ${JSON.stringify(text)}`); return found; };
  assert.ok(at('Changed paths of the commit: migrations/first.sql') < at('-create table first (id int);') && at('-create table first (id int);') < at('+create table first (id bigint);'), "a commit's changed paths come before its diff");
  assert.ok(at('+create table second (id int);') && at('+export const x = 1;'), "a named commit's diff, and that of a commit with no parent");
  assert.ok(at('rename from migrations/kept.sql\nrename to migrations/moved.sql') && !made.brief.includes('the whole of a file that is only renamed'), 'a rename is named, and what it moved is not shown');
  assert.ok(at('Binary files /dev/null and b/migrations/seed.bin differ'), 'a binary file is named');
  const judged = f.outside('security', byFile(f, made));
  assert.deepEqual([judged.outcome, judged.refusals, judged.counted, judged.passed, judged.scope?.map(item => item.shas)], ['accepted', [], all, all, all.map(sha => [sha])], JSON.stringify(judged.refusals ?? judged.errors));
});

test('each reviewer is briefed on the commits whose paths trigger it, as a ticket\'s would in a batch; the kit records which commit goes to whom, and what no outside review passed stays in the periodic review', async t => {
  const f = team(t, 4);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const login = byHand(f, 'src/session/login.js'), lint = byHand(f, 'eslint.config.js'), notes = byHand(f, 'docs/notes.md'), id = sha => `commit-${sha.slice(0, 12)}`;
  const security = f.outsideBrief('security');
  assert.equal(security.errors, undefined, JSON.stringify(security.errors));
  assert.deepEqual([security.record.tickets.map(item => item.shas), security.record.counted], [[[login]], [login, lint, notes]], 'security reads the commit that triggers it, and no other');
  assert.deepEqual(security.record.triggers, [{ sha: login, required: ['security', 'code'], because: [{ reviewer: 'security', trigger: 'kit.sensitive-word', path: 'src/session/login.js' }, every('src/session/login.js')] },
    { sha: lint, required: ['architect', 'code'], because: [{ reviewer: 'architect', trigger: 'kit.lint-test-config', path: 'eslint.config.js' }, every('eslint.config.js')] }, { sha: notes, required: ['code'], because: [every('docs/notes.md')] }]);
  assert.match(security.brief, /^Review: required \(kit\.sensitive-word on src\/session\/login\.js\)$/m);
  assert.ok(!security.brief.includes(join(f.product, 'eslint.config.js')) && !security.brief.includes(join(f.product, 'docs/notes.md')), 'the other commits are not in its brief');
  assert.match(security.notice, new RegExp(`Not in this brief: .*${lint.slice(0, 8)} \\(eslint\\.config\\.js\\); ${notes.slice(0, 8)} \\(docs/notes\\.md\\)`));
  const judged = f.outside('security', transcriptOf(f, security));
  assert.deepEqual([judged.outcome, judged.counted, judged.passed, judged.triggers], ['accepted', [login, lint, notes], [login], security.record.triggers], 'the line keeps the decision for each commit it counts');
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'outside-brief', '--reviewer', 'architect', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, new RegExp(`^Not in this brief: 2 commit\\(s\\) .*${login.slice(0, 8)} \\(src/session/login\\.js\\); ${notes.slice(0, 8)} \\(docs/notes\\.md\\)`), 'the command names what it left out of the brief');
  const record = JSON.parse(f.read('rw-outside-review-architect.json')).entries.at(-1), architect = { record, brief: f.read(`reviews/briefs/${record.id}/architect-1.md`) };
  assert.deepEqual(record.tickets.map(item => item.shas), [[lint]]);
  assert.equal(f.outside('architect', transcriptOf(f, architect)).outcome, 'accepted');
  codeOutside(f);
  assert.equal(f.state(), 'closed');
  const periodic = periodicBrief({ ...f.common, reviewer: 'security' });
  assert.equal(periodic.errors, undefined, JSON.stringify(periodic.errors));
  assert.deepEqual(periodic.record.tickets.map(item => item.id), ['US-01', id(lint), id(notes)], 'a commit that did not trigger security was not passed by it: its periodic review reads it');
});

test('a reviewer no commit triggers gets no brief: the kit records the commits as not triggering it and names them; the project\'s triggers and a batch\'s sensitive paths count; no batch waits for it', async t => {
  const f = setStart(team(t), undefined);
  projectTrigger(f, 'scan-config', '.scan.toml');
  const early = byHand(f, 'docs/early.md');
  await committed(f, [ticket('US-01', ['src/one.js'])], { sensitivePaths: ['billing'] });
  const scan = byHand(f, '.scan.toml'), rates = byHand(f, 'billing/rates.js'), notes = byHand(f, 'docs/notes.md');
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'outside-brief', '--reviewer', 'architect', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const said = JSON.parse(cli.stdout);
  assert.deepEqual([said.outcome, said.counted, said.briefDigest, said.passed], ['not-triggered', [scan, rates, notes], null, []]);
  assert.deepEqual(said.triggers.map(entry => [entry.sha, entry.required, entry.because.map(item => item.trigger ?? item.declared)]),
    [[scan, ['security', 'code'], ['kit.every-change', 'scan-config']], [rates, ['security', 'code'], ['kit.every-change', 'sensitivePath:billing']], [notes, ['code'], ['kit.every-change']]], 'the project part of the list and the sensitive paths a batch froze decide as in a batch');
  assert.match(said.next, new RegExp(`^No brief was made for architect.*${scan.slice(0, 8)} \\(\\.scan\\.toml\\); ${rates.slice(0, 8)} \\(billing/rates\\.js\\); ${notes.slice(0, 8)} \\(docs/notes\\.md\\).*periodic review`));
  assert.equal(f.state(), 'closed', 'no review state is entered for a reviewer that is not asked');
  assert.ok(!existsSync(join(f.root, 'rw-outside-review-architect.json')) && !readdirSync(join(f.root, 'reviews/briefs')).some(name => name.startsWith('outside-')), 'no brief is made');
  assert.match(f.ledger(), new RegExp(`OUTSIDE REVIEW outside-\\S+ architect NOT TRIGGERED: .*${scan.slice(0, 8)}, ${rates.slice(0, 8)}, ${notes.slice(0, 8)}`));
  assert.match(refusal(f.outsideBrief('architect')).reason, /No commit made outside the kit is left for architect/, 'the recorded decision is not made again');
  const security = f.outsideBrief('security');
  assert.equal(security.errors, undefined, JSON.stringify(security.errors));
  assert.deepEqual(security.record.tickets.map(item => item.shas), [[scan], [rates]]);
  assert.match(security.brief, /^Review: required \(scan-config on \.scan\.toml\)$/m);
  assert.match(security.brief, /^Review: required \(declared sensitivePath:billing on billing\/rates\.js\)$/m);
  assert.equal(f.outside('security', transcriptOf(f, security)).outcome, 'accepted');
  assert.equal(f.outsideBrief('architect').outcome, 'nothing-to-review', 'the review security opened ends for architect with nothing left to read');
  codeOutside(f);
  assert.equal(f.state(), 'closed');
  const more = byHand(f, 'docs/more.md');
  for (const reviewer of ['security', 'architect']) {
    const none = f.outsideBrief(reviewer);
    assert.deepEqual([none.outcome, none.counted, none.triggers], ['not-triggered', [more], [{ sha: more, required: ['code'], because: [every('docs/more.md')] }]], `a commit that triggers neither reviewer is recorded as such for ${reviewer}`);
  }
  assert.deepEqual(f.outsideLines().map(line => [line.reviewer, line.outcome]), [['architect', 'not-triggered'], ['security', 'accepted'], ['architect', 'nothing-to-review'], ['code', 'accepted'], ['security', 'not-triggered'], ['architect', 'not-triggered']]);
  writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [], rules: [], adrs: [] }));
  byHand(f, '.scan.toml', 'changed\n');
  assert.equal(f.outsideBrief('security').outcome, 'not-triggered');
  assert.match(f.ledger(), /OUTSIDE REVIEW outside-\S+ security REVIEW TRIGGERS REMOVED OR NARROWED since the newest batch \(owner spot review\): trigger scan-config security glob:\.scan\.toml\.\n/, 'a trigger the list lost since the newest batch froze it is named for the owner');
  assert.deepEqual([f.outsideBrief('security', [early]).outcome, periodicDue({ instance: f.root, reviewers: ['security'], kit: f.kit }).due], ['not-triggered', []]);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, 'At counter = `7`'));
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security'], kit: f.kit }).due, [{ reviewer: 'security', pending: 7 }], 'a named commit recorded as not triggering counts toward the periodic review like the six others');
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, 'At counter = `25`'));
  assert.equal((await next(f)).errors, undefined, 'no batch waits for a reviewer that is not asked');
});

test('before the first batch no reviewer is spared a commit: no list was audited and no sensitive path declared, so each reviewer asked reads every commit', async t => {
  const f = team(t);
  const rates = byHand(f, 'billing/rates.js'), notes = byHand(f, 'docs/notes.md');
  for (const reviewer of ['security', 'architect']) {
    const made = f.outsideBrief(reviewer, [rates, notes]);
    assert.equal(made.errors, undefined, JSON.stringify(made.errors));
    assert.deepEqual(made.record.tickets.map(item => item.shas), [[rates], [notes]], `${reviewer} is briefed on every commit`);
    assert.equal(made.record.triggers, undefined, 'no trigger decided which commit goes to whom');
    assert.match(made.notice, /^Every commit is in this brief: no archived batch has frozen the review list/);
    assert.match(made.brief, /^Review: required \(no archived batch has frozen the review list yet, so every commit goes to each reviewer asked\)$/m);
    assert.ok(made.brief.includes('+// billing/rates.js by hand'), 'the diff is still in the brief');
    assert.equal(f.outside(reviewer, transcriptOf(f, made)).outcome, 'accepted');
  }
  assert.ok(!f.outsideLines().some(line => line.outcome === 'not-triggered'));
});

test('the triggers the list lost since the newest batch are written once, by the call that records something', async t => {
  const f = team(t);
  projectTrigger(f, 'scan-config', '.scan.toml');
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [], rules: [], adrs: [] }));
  byHand(f, 'src/session/login.js');
  const lost = () => f.ledger().match(/REVIEW TRIGGERS REMOVED OR NARROWED since the newest batch/g) ?? [];
  assert.equal(f.outsideBrief('security').errors, undefined);
  assert.match(refusal(f.outsideBrief('security')).reason, /has no judged transcript/);
  assert.equal(lost().length, 1, 'a refused call writes no second line');
});

test('a brief whose diff holds lines like a brief\'s markers, lines too long to read, carriage returns and a fence reads back from its file and is accepted; a diff over the cap is shown path by path as in a batch brief', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const context = `-- ${'c'.repeat(3000)}`, long = `select '${'x'.repeat(4500)}';`, zero = `sha256:${'0'.repeat(64)}`;
  const rows = name => Array.from({ length: 330 }, (_, i) => `insert into ${name} values (${i}, '${'v'.repeat(80)}');\n`).join('');
  const created = byHand(f, 'migrations/odd.sql', `${context}\nselect 1;\n`);
  byHand(f, 'migrations/odd.sql', `${context}\nselect 2;\r\nmid\rline\n# Outside review brief: security, review outside-0, attempt 1\nbriefDigest: ${zero}\n\`\`\`\n\`\`\`\`\`diff\n## Report\n${long}\n`);
  const small = f.outsideBrief('security');
  assert.equal(small.errors, undefined, JSON.stringify(small.errors));
  assert.deepEqual(small.brief.split('\n').filter(line => line.length > 1000), [], 'every line of the brief fits a Read');
  assert.ok(!small.brief.includes('\r'), 'no carriage return is left in the brief');
  const unfolded = small.brief.replace(/\n↪ /g, '');
  assert.ok(unfolded.includes(`+${context}\n`) && unfolded.includes(`+${long}\n`), 'an added line is folded, every character kept');
  assert.ok(small.brief.includes(`${` ${context}`.slice(0, 200)} [unchanged line cut: 200 of its ${context.length + 1} characters shown]`), 'an unchanged line is cut and says so');
  for (const shown of ['+select 2;\u240d\n', '+mid\u240dline\n', '+# Outside review brief: security, review outside-0, attempt 1\n', `+briefDigest: ${zero}\n`, '+```\n+`````diff\n+## Report\n'])
    assert.ok(small.brief.includes(shown), JSON.stringify(shown));
  assert.match(small.brief, new RegExp(`^commit-${created.slice(0, 12)}\\n\`{4}diff\\n[^]*\\n\`{6}diff\\n`, 'm'), 'the fence of a diff is longer than any run of backticks in it');
  const judged = f.outside('security', byFile(f, small, 25));
  assert.deepEqual([judged.outcome, judged.refusals], ['accepted', []], JSON.stringify(judged.refusals ?? judged.errors));
  assert.equal(f.outside('architect', transcriptOf(f, f.outsideBrief('architect'))).outcome, 'accepted', 'the same diff carried in the prompt is accepted too');
  codeOutside(f);
  byHand(f, 'migrations/two.sql', 'drop table gone;\n');
  writeFileSync(join(f.product, 'migrations/one.sql'), rows('one')); writeFileSync(join(f.product, 'migrations/two.sql'), rows('two'));
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'two large files');
  const big = git(f.product, 'rev-parse', 'HEAD').trim(), large = f.outsideBrief('security');
  assert.equal(large.errors, undefined, JSON.stringify(large.errors));
  assert.match(large.brief, /The diff is \d+ characters, over the cap of 60000\. Each changed path follows in ticket order/);
  assert.ok(large.brief.includes(`commit-${big.slice(0, 12)} migrations/one.sql: its whole diff\n`) && large.brief.includes("+insert into one values (329, '"), 'the first path is shown whole while the section fits');
  assert.ok(large.brief.includes(`commit-${big.slice(0, 12)} migrations/two.sql: its removed lines only, under their hunk headers; its 330 added lines are not shown: open it with your Read tool for them\n`)
    && large.brief.includes('-drop table gone;') && !large.brief.includes('+insert into two values'), 'the next is shown by its removed lines, and says what is left out');
  const section = large.brief.slice(large.brief.indexOf('## Diff of each commit'), large.brief.indexOf('## Rules to check'));
  assert.ok(section.length > 30000 && section.length <= 60100, `the diff section keeps to the cap (${section.length})`);
  assert.equal(f.outside('security', byFile(f, large, 400)).outcome, 'accepted');
});
