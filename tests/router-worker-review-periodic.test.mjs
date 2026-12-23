// ADR 0011, decision 7: a periodic review every HARDENING_INTERVAL committed tickets, Security once and Architect once,
// over what no triggered review of that reviewer passed. "before" waits for it; it holds no commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, realpathSync, appendFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { abortBatch } from '../src/router-worker/batch.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { periodicBrief, judgePeriodic, recordPeriodicNoAnswer, hardeningInterval, periodicDue, periodicDueReason } from '../src/router-worker/review-periodic.mjs';
import { proposeRearm, rearmBoundary } from '../src/router-worker/rearm.mjs';
import { readBoundary, decideCall } from '../src/router-worker/write-boundary.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, edits, transcriptOf, reportOf, failing, changed, briefReads, flaggedReads, codePassed, codeReviewed } from './fixtures/router-worker/review.mjs';

// A live team whose charter sets the interval to `interval` committed tickets.
function team(t, interval = 2) {
  const f = live(t);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, `At counter = \`${interval}\``));
  return { ...f,
    periodicBrief: reviewer => periodicBrief({ ...f.common, reviewer }),
    periodic: (reviewer, transcript, extra = {}) => judgePeriodic({ ...f.common, reviewer, transcript, projectsRoot: f.projectsRoot, ...extra }),
    silent: (reviewer, reason) => recordPeriodicNoAnswer({ ...f.common, reviewer, reason, projectsRoot: f.projectsRoot }),
    periodicLines: () => f.lines('reviews/periodic.jsonl') };
}
const settled = (f, runId) => assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId }).errors, undefined);
// A batch run, reviewed and passed by each reviewer it is flagged for, committed and marked as not metered.
async function committed(f, tickets) {
  const { open, after } = await runBatch(f, tickets, edits(tickets.flatMap(entry => entry.paths)));
  const flagged = ['security', 'architect'].filter(reviewer => after.reviews?.[reviewer]);
  for (const reviewer of flagged) assert.equal(f.judge(reviewer, transcriptOf(f, f.brief(reviewer))).outcome, 'accepted');
  codePassed(f); assert.equal(f.resolve().errors, undefined);
  const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  settled(f, open.runId);
  return done;
}
const next = f => f.before(batchOf(ticket('US-99', ['src/next.js'])));
// Two committed tickets: US-01 flagged for Security by the kit's sensitive-word trigger and passed, US-02 flagged for the code reviewer only.
async function due(t) {
  const f = team(t);
  const done = await committed(f, [ticket('US-01', ['src/authz.js']), ticket('US-02', ['src/list/view.js'])]);
  return { f, shas: Object.fromEntries(done.commits.map(commit => [commit.ticket, commit.sha])) };
}

test('the interval comes from the instance charter, the template default when unset', t => {
  const f = team(t, 3);
  assert.deepEqual([hardeningInterval(f.root, f.kit).value, hardeningInterval(f.root, f.kit).source], [3, 'charter']);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace('At counter = `3`', 'At counter = `{{HARDENING_INTERVAL | default:25}}`'));
  assert.deepEqual([hardeningInterval(f.root, f.kit).value, hardeningInterval(f.root, f.kit).source], [25, 'default']);
});

test('a charter interval is trusted up to 100; zero, negative or not a number falls back to the default, and each is reported', t => {
  const f = team(t, 3);
  const set = value => writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, `At counter = \`${value}\``));
  for (const [value, expected] of [['0', [25, 'default']], ['-3', [25, 'default']], ['twelve', [25, 'default']], ['100', [100, 'charter']], ['101', [100, 'clamped']], ['1000000000000000000000', [100, 'clamped']]]) {
    set(value); const found = hardeningInterval(f.root, f.kit);
    assert.deepEqual([found.value, found.source], expected, value);
    if (expected[1] !== 'charter') assert.ok(found.note.includes(value), `the note names ${value}: ${found.note}`);
  }
  set('1000');
  const reason = periodicDueReason({ ...periodicDue({ instance: f.root, reviewers: ['security'], kit: f.kit }), due: [{ reviewer: 'security', pending: 100 }] });
  assert.match(reason, /every 100 committed tickets \(charter\.md gives 1000; the kit trusts at most 100;/);
});

test('the refusal and each periodic line name the interval used and its source', async t => {
  const f = team(t);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, 'At counter = `{{HARDENING_INTERVAL | default:1}}`'));
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  assert.match(refusal(await next(f)).reason, /every 1 committed tickets \(the placeholder's default in charter\.md;/);
  assert.equal(f.periodic('security', transcriptOf(f, f.periodicBrief('security'))).outcome, 'accepted');
  assert.deepEqual(f.periodicLines().map(line => [line.interval, line.intervalSource]), [[1, 'default']]);
});

test('tickets the kit committed before a failed commit and abort are counted, once', async t => {
  const f = team(t, 1);
  writeFileSync(join(f.product, '.git/hooks/pre-commit'), `#!/bin/sh\ngit diff --cached --name-only | grep -q two.js && exit 1\nexit 0\n`); chmodSync(join(f.product, '.git/hooks/pre-commit'), 0o755);
  const { open } = await runBatch(f, [ticket('US-01', ['src/one.js']), ticket('US-02', ['src/two.js'])], edits(['src/one.js', 'src/two.js']));
  codeReviewed(f); assert.ok(f.commit().errors, 'the hook stops the second commit');
  const left = abortBatch(f.common); assert.equal(left.commitsMade.length, 1, JSON.stringify(left));
  settled(f, open.runId);
  const sha = git(f.product, 'rev-parse', 'HEAD').trim();
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security', 'architect'], kit: f.kit }).due, [{ reviewer: 'security', pending: 1 }, { reviewer: 'architect', pending: 1 }]);
  assert.deepEqual(f.periodicBrief('security').record.counted, [sha]);
});

test('a boundary file lost during a periodic review is rebuilt closed, and the next brief puts the reviewers under the boundary again', async t => {
  const { f } = await due(t), common = { teamRoot: f.kit, instanceRoot: f.root };
  const made = f.periodicBrief('security'), file = join(f.root, '.claude/rw-write-boundary.json');
  assert.match(refusal(proposeRearm(common)).reason, /a review is in progress under it/);
  rmSync(file);
  assert.match(refusal(f.periodicBrief('security')).reason, /write boundary is missing/);
  assert.equal(rearmBoundary({ ...common, atTerminal: true, confirm: proposeRearm(common).digest }).stage, 'boundary-rebuilt');
  assert.equal(f.state(), 'closed');
  const again = f.periodicBrief('security'), boundary = readBoundary(f.root);
  assert.equal(again.errors, undefined); assert.notEqual(again.record.id, made.record.id); assert.equal(f.state(), 'review');
  const reviewer = Object.entries(boundary.wrappers).find(([, entry]) => entry.duty === 'security')?.[0] ?? Object.keys(boundary.wrappers).find(name => /security/.test(name));
  assert.equal(decideCall({ input: { tool_name: 'Write', agent_type: reviewer, cwd: f.product, tool_input: { file_path: join(f.product, 'src/x.js') } }, boundary, projectDir: f.root }).decision, 'deny');
});

test('abort during a periodic review keeps the attempt count of the same pending tickets: the second failure is not obtained', async t => {
  const { f } = await due(t);
  const made = f.periodicBrief('security');
  assert.equal(f.periodic('security', transcriptOf(f, made, { reads: [] })).outcome, 'refused');
  assert.equal(abortBatch(f.common).errors, undefined); assert.equal(f.state(), 'closed');
  const again = f.periodicBrief('security');
  assert.notEqual(again.record.id, made.record.id); assert.match(again.brief, /This attempt is the last one/);
  const second = f.silent('security', 'the reviewer stopped at its turn limit');
  assert.deepEqual([second.outcome, second.attempt], ['not-obtained', 2]);
});

test('a half-written last line of periodic.jsonl refuses before and names the recovery', async t => {
  const { f } = await due(t);
  assert.equal(f.periodic('security', transcriptOf(f, f.periodicBrief('security'))).outcome, 'accepted');
  appendFileSync(join(f.root, 'reviews/periodic.jsonl'), '{"schemaVersion":1,"stage":"periodic-rev');
  assert.equal(abortBatch(f.common).errors, undefined);
  const reason = refusal(await next(f)).reason;
  assert.match(reason, /last line of reviews\/periodic\.jsonl is incomplete.*remove that line.*due again/);
});

test('the committed ticket that reaches the interval makes before refuse, naming the periodic commands; no brief while a batch is open', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const second = await runBatch(f, [ticket('US-02', ['src/two.js'])], edits(['src/two.js']));
  codeReviewed(f);
  assert.match(refusal(f.periodicBrief('security')).reason, /batch is open/);
  assert.equal(f.commit().errors, undefined); settled(f, second.open.runId);
  const refused = refusal(await next(f));
  assert.equal(refused.code, 'PERIODIC_REVIEW_DUE');
  assert.match(refused.reason, /security \(2 committed tickets since its last\), architect \(2/);
  assert.match(refused.reason, /rw-batch\.mjs periodic-brief --reviewer <reviewer> --instance <instance-root>/);
  assert.match(refused.reason, /periodic --no-answer/);
});

test('a ticket a reviewer passed in a triggered review is outside that reviewer\'s periodic scope, and only that reviewer\'s', async t => {
  const { f, shas } = await due(t);
  const security = f.periodicBrief('security'), architect = f.periodicBrief('architect');
  assert.equal(security.errors, undefined, JSON.stringify(security.errors));
  assert.deepEqual(security.record.tickets.map(item => [item.id, item.shas]), [['US-02', [shas['US-02']]]]);
  assert.deepEqual(security.record.counted, [shas['US-01'], shas['US-02']], 'both are counted');
  assert.deepEqual(architect.record.tickets.map(item => item.id), ['US-01', 'US-02']);
  assert.deepEqual(security.record.tickets[0].flaggedFiles, ['src/list/view.js']);
  assert.ok(security.brief.includes(join(f.product, 'src/list/view.js')) && !security.brief.includes(join(f.product, 'src/authz.js')), 'the brief names only the files in scope');
  assert.ok(security.brief.includes(shas['US-02']), 'the brief names the commit');
  assert.equal(f.state(), 'review', 'the periodic review runs under the review state');
});

test('a recorded periodic review of each reviewer unblocks before; the meter row gives its tokens', async t => {
  const { f } = await due(t);
  const made = f.periodicBrief('security'), transcript = transcriptOf(f, made);
  const meter = { subagents: [{ agentId: 'a-review', workflowRunId: null, agentType: made.record.wrapper, file: transcript, harnessEq: 120000, finished: true }] };
  const judged = f.periodic('security', transcript, { meter });
  assert.equal(judged.errors, undefined, JSON.stringify(judged.errors));
  assert.deepEqual([judged.outcome, judged.tokens, judged.authorizedTokens, judged.overrun, judged.transcript.file], ['accepted', 120000, 300000, false, realpathSync(transcript)]);
  assert.equal(refusal(await next(f)).code, 'BATCH_REFUSED', 'architect is still due: the review state stays');
  assert.equal(f.state(), 'review');
  const architect = f.periodicBrief('architect'), judgedArchitect = f.periodic('architect', transcriptOf(f, architect));
  assert.deepEqual([judgedArchitect.outcome, judgedArchitect.tokens, judgedArchitect.overrun], ['accepted', null, null], 'no meter, no tokens');
  assert.equal(f.state(), 'closed', 'both reviewers have an outcome: the review state closes');
  assert.match(f.ledger(), /PERIODIC REVIEW periodic-\S+ security ACCEPTED \(attempt 1\): 1 committed ticket\(s\) reviewed, no finding/);
  const opened = await next(f);
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
});

test('a periodic report handed back through SubagentHandback, as Claude Code 2.1.333 returns it, is accepted', async t => {
  const { f } = await due(t);
  const made = f.periodicBrief('security'), handback = `Done.\n\n\`\`\`json\n${JSON.stringify(reportOf(made))}\n\`\`\`\n`;
  const judged = f.periodic('security', transcriptOf(f, made, { handback }));
  assert.equal(judged.errors, undefined, JSON.stringify(judged.errors));
  assert.equal(judged.outcome, 'accepted', JSON.stringify(judged.refusals));
});

test('a periodic review not obtained twice is recorded, reported to the human and does not stall before', async t => {
  const { f } = await due(t);
  const made = f.periodicBrief('security'), bad = transcriptOf(f, made, { reads: [] });
  const first = f.periodic('security', bad);
  assert.equal(first.outcome, 'refused'); assert.match(first.next, /periodic-brief --reviewer security.*as a new agent, never by resuming or messaging the earlier one/);
  assert.match(refusal(f.periodic('security', transcriptOf(f, made))).reason, /already judged; brief again/);
  assert.equal(f.periodicBrief('security').record.attempt, 2);
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'periodic', '--no-answer', 'the dispatch left no transcript', '--reviewer', 'security', '--instance', f.root], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: f.base } });
  assert.equal(cli.status, 2, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).outcome, 'not-obtained');
  assert.match(f.ledger(), /PERIODIC REVIEW periodic-\S+ security NOT OBTAINED \(attempt 2\).*reported to the owner; the next batch is not stopped/);
  assert.equal(f.periodic('architect', transcriptOf(f, f.periodicBrief('architect'))).outcome, 'accepted');
  assert.deepEqual(f.periodicLines().map(line => [line.reviewer, line.outcome]), [['security', 'refused'], ['security', 'not-obtained'], ['architect', 'accepted']]);
  const opened = await next(f);
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
});

test('a periodic reviewer that stopped without a report is judged, not recorded as no answer; a new brief waits for that judgment; the healthy second dispatch is accepted', async t => {
  const { f } = await due(t);
  const made = f.periodicBrief('security');
  assert.match(made.brief, /Your Reads of a file must together cover every line of it/, 'the periodic brief states the rule it is judged by');
  assert.match(refusal(f.periodicBrief('security')).reason, /security's periodic brief 1 has no judged transcript and no recorded no-answer/);
  const stopped = transcriptOf(f, made, { report: null });
  const silenced = refusal(f.silent('security', 'the reviewer stopped without a report'));
  assert.equal(silenced?.code, 'REVIEW_REFUSED'); assert.ok(silenced.reason.includes(realpathSync(stopped)) && /periodic --reviewer security --transcript/.test(silenced.reason), silenced.reason);
  const other = refusal(f.periodic('security', transcriptOf(f, made, { prompt: 'Review something else.', session: 'session-2' })));
  assert.ok(other?.reason.includes(realpathSync(stopped)) && /the transcript given does not carry/.test(other.reason), other?.reason);
  assert.deepEqual(f.periodicLines(), [], 'nothing is recorded');
  const judged = f.periodic('security', stopped);
  assert.deepEqual([judged.outcome, judged.attempt, judged.refusals.map(item => item.code)], ['refused', 1, ['REVIEW_NO_REPORT']]);
  // The healthy dispatch names the brief file and Reads it, in ranges.
  const second = f.periodicBrief('security');
  assert.ok(second.file.endsWith('/security-2.md') && second.prompt.includes(second.file) && !second.prompt.includes('## Protocol'), second.prompt);
  const healthy = f.periodic('security', transcriptOf(f, second, { prompt: second.prompt, reads: [...briefReads(second, 10), ...flaggedReads(f, second)] }));
  assert.deepEqual([healthy.outcome, healthy.attempt], ['accepted', 2], JSON.stringify(healthy));
});

test('a file changed after the periodic brief: the judgment says to brief again, and that brief is made and judged', async t => {
  const { f } = await due(t);
  const dispatched = transcriptOf(f, f.periodicBrief('security'));
  writeFileSync(join(f.product, 'src/list/view.js'), '// changed by hand after the brief\n');
  assert.match(refusal(f.periodic('security', dispatched))?.reason ?? '', /src\/list\/view\.js changed since the brief; brief again with: rw-batch\.mjs periodic-brief --reviewer security/);
  assert.deepEqual(f.periodicLines(), [], 'nothing is recorded');
  const again = f.periodicBrief('security');
  assert.equal(again.errors, undefined, JSON.stringify(again.errors)); assert.equal(again.record.attempt, 2);
  const judged = f.periodic('security', transcriptOf(f, again));
  assert.deepEqual([judged.outcome, judged.attempt], ['accepted', 1], JSON.stringify(judged));
});

test('a failed rule in a periodic review is a finding with its control; no commit is touched', async t => {
  const { f, shas } = await due(t);
  const head = git(f.product, 'rev-parse', 'HEAD').trim(), made = f.periodicBrief('security');
  const report = failing(reportOf(made), 'US-02', made.record.ruleIds[0]);
  const judged = f.periodic('security', transcriptOf(f, made, { report }));
  assert.equal(judged.outcome, 'accepted');
  assert.deepEqual(judged.findings.map(item => [item.ticket, item.verdict, item.fails, item.shas]), [['US-02', 'RED', [made.record.ruleIds[0]], [shas['US-02']]]]);
  assert.equal(judged.findings[0].control.toolCanDetect, true);
  assert.equal(git(f.product, 'rev-parse', 'HEAD').trim(), head); assert.deepEqual(changed(f), []);
  assert.match(f.ledger(), /security ACCEPTED \(attempt 1\): 1 committed ticket\(s\) reviewed, 1 finding\(s\) for the PM to file as tickets: US-02 RED/);
});

// A smoke batch as rw-smoke.mjs plans it: one SMOKE-<n> ticket writing one note under docs/kit-smoke/. An earlier kit wrote it one
// folder deeper.
const smoke = n => ticket(`SMOKE-${n}`, [`docs/kit-smoke/note-20261202t10000${n}.md`]), earlierSmoke = n => ticket(`SMOKE-${n}`, [`docs/kit-smoke/migrations/session-note-20261202t10000${n}.md`]);

test('a smoke batch\'s commit is not counted toward the periodic review and does not enter its brief', async t => {
  const f = team(t);
  const business = await committed(f, [ticket('US-01', ['src/one.js'])]), smoked = await committed(f, [earlierSmoke(1)]), later = await committed(f, [smoke(2)]);
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security', 'architect'], kit: f.kit }).due, []);
  const second = await committed(f, [ticket('US-02', ['src/two.js'])]), made = f.periodicBrief('security');
  assert.deepEqual(made.record.counted, [business.commits[0].sha, second.commits[0].sha]);
  assert.ok(!made.record.counted.includes(smoked.commits[0].sha) && !made.record.counted.includes(later.commits[0].sha));
});

test('a commit whose delivery was recorded abandoned is not counted toward the periodic review and does not enter its brief', async t => {
  const f = team(t);
  const kept = await committed(f, [ticket('US-01', ['src/one.js'])]), dropped = await committed(f, [ticket('US-02', ['src/two.js'])]);
  assert.equal(recordDelivery({ ...f.common, runId: dropped.runId, state: 'abandoned', note: 'scratch branch deleted' }).errors, undefined);
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security', 'architect'], kit: f.kit }).due, []);
  const third = await committed(f, [ticket('US-03', ['src/three.js'])]);
  assert.deepEqual(f.periodicBrief('security').record.counted, [kept.commits[0].sha, third.commits[0].sha]);
});

test('a smoke batch opens with the business count at the interval; a business batch is still refused', async t => {
  const { f } = await due(t);
  assert.equal(refusal(await next(f)).code, 'PERIODIC_REVIEW_DUE');
  const opened = await f.before(batchOf(smoke(1)));
  assert.notEqual(refusal(opened)?.code, 'PERIODIC_REVIEW_DUE', JSON.stringify(opened.errors));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
});

test('a smoke batch is refused while a periodic review is open, and the refusal names the two ways out; a business batch\'s does not', async t => {
  const { f } = await due(t);
  assert.equal(f.periodicBrief('security').errors, undefined);
  const smoked = refusal(await f.before(batchOf(smoke(1)))).reason, business = refusal(await next(f)).reason;
  assert.match(smoked, /is not over/);
  assert.match(smoked, /A smoke batch waits for it too.*finish it, or record it as not obtained with: rw-batch\.mjs periodic --no-answer "<reason>" --reviewer <reviewer> --instance <instance-root>/);
  assert.match(business, /is not over/); assert.doesNotMatch(business, /smoke/);
});

test('a SMOKE- ticket that writes outside docs/kit-smoke/ is a business batch: counted and gated', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]); await committed(f, [ticket('SMOKE-1', ['src/two.js'])]);
  assert.equal(periodicDue({ instance: f.root, reviewers: ['security'], kit: f.kit }).due.length, 1);
  assert.equal(refusal(await f.before(batchOf(ticket('SMOKE-2', ['src/three.js'])))).code, 'PERIODIC_REVIEW_DUE');
});

for (const path of ['docs/kit-smoke/user-guide.js', 'docs/kit-smoke/note-guide.md', 'docs/kit-smoke/migrations/001.sql']) test(`a SMOKE- ticket that writes ${path}, which is no smoke note, is a business batch: counted and gated`, async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]); await committed(f, [ticket('SMOKE-1', [path])]);
  assert.equal(periodicDue({ instance: f.root, reviewers: ['security'], kit: f.kit }).due.length, 1);
  assert.equal(refusal(await f.before(batchOf(ticket('SMOKE-2', [path])))).code, 'PERIODIC_REVIEW_DUE');
});
