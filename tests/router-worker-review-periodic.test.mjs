// ADR 0011, decision 7: a periodic review every HARDENING_INTERVAL committed tickets, Security once and Architect once,
// over what no triggered review of that reviewer passed. "before" waits for it; it holds no commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, realpathSync, appendFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { markNotMetered, settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { periodicBrief, judgePeriodic, recordPeriodicNoAnswer, hardeningInterval, periodicDue, periodicDueReason } from '../src/router-worker/review-periodic.mjs';
import { proposeRearm, rearmBoundary } from '../src/router-worker/rearm.mjs';
import { readBoundary, decideCall, openBoundary, reviewBoundary, closeBoundary, reviewersOf } from '../src/router-worker/write-boundary.mjs';
import { git, afterBatch } from './fixtures/router-worker/standing-team.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { DRAFT_CHECKS } from '../src/router-worker/batch-draft.mjs';
import { refusal, ticket, batchOf, live, runBatch, engineRun, edits, transcriptOf, reportOf, failing, changed, briefReads, flaggedReads, readLater, withRow, codePassed, codeReviewed } from './fixtures/router-worker/review.mjs';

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

test('the ledger line of a reviewer call says how its tokens came about; a meter row from before those figures prints as it did', async t => {
  const { f } = await due(t);
  const judge = (reviewer, figures) => {
    const made = f.periodicBrief(reviewer), file = transcriptOf(f, made);
    return f.periodic(reviewer, file, { meter: { subagents: [{ agentId: `a-${reviewer}`, workflowRunId: null, agentType: made.record.wrapper, file, harnessEq: 420000, finished: true, ...figures }] } });
  };
  const shown = judge('security', { uniqueMessages: 12, cacheRebuilds: 3, lastContext: 90000 }), before = judge('architect', { uniqueMessages: 12 });
  assert.deepEqual([shown.tokens, shown.authorizedTokens, shown.overrun], [420000, 300000, true], 'the comparison stays on the tokens written');
  assert.match(f.ledger(), / security ACCEPTED .*; 420000 token\(s\) of 300000 authorized, over \(written in 12 turn\(s\), 3 cache rebuild\(s\), last context 90000\); nothing is held\./);
  assert.match(f.ledger(), / architect ACCEPTED .*; 420000 token\(s\) of 300000 authorized, over; nothing is held\./);
  assert.equal(before.overrun, true);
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

test('a periodic reviewer that stopped without a report can be judged from its transcript; a new brief waits for that judgment; the healthy second dispatch is accepted', async t => {
  const { f } = await due(t);
  const made = f.periodicBrief('security');
  assert.match(made.brief, /Your Reads of a file must together cover every line of it/, 'the periodic brief states the rule it is judged by');
  assert.match(refusal(f.periodicBrief('security')).reason, /security's periodic brief 1 has no judged transcript and no recorded no-answer/);
  const stopped = transcriptOf(f, made, { report: null });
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

test('periodic --no-answer is accepted when the transcript that carries the brief ends without a report, and the line names that transcript', async t => {
  const { f } = await due(t);
  const made = f.periodicBrief('security'), stopped = transcriptOf(f, made, { report: null });
  const silenced = f.silent('security', 'the reviewer was stopped');
  assert.equal(silenced.errors, undefined, JSON.stringify(silenced.errors));
  assert.deepEqual([silenced.outcome, silenced.attempt, silenced.refusals], ['refused', 1, [{ code: 'REVIEW_NO_ANSWER', detail: 'the reviewer was stopped' }]]);
  assert.deepEqual(silenced.transcript, { file: realpathSync(stopped), digest: bytesDigest(readFileSync(stopped)), agentType: made.record.wrapper });
  assert.equal(f.periodicBrief('security').record.attempt, 2);
});

test('periodic --no-answer is refused while a transcript that carries the brief ends with a report, whichever way it returns it', async t => {
  for (const shape of [made => ({ report: failing(reportOf(made), 'US-02', made.record.ruleIds[0]) }), made => ({ handback: `Done.\n\n\`\`\`json\n${JSON.stringify(reportOf(made))}\n\`\`\`\n` })]) {
    const { f } = await due(t);
    const made = f.periodicBrief('security');
    transcriptOf(f, made, { report: null });
    const reported = transcriptOf(f, made, shape(made)), refused = refusal(f.silent('security', 'the reviewer stopped without a report'));
    assert.equal(refused?.code, 'REVIEW_REFUSED');
    assert.ok(refused.reason.includes(realpathSync(reported)) && /periodic --reviewer security --transcript/.test(refused.reason), refused.reason);
    assert.deepEqual(f.periodicLines(), [], 'nothing is recorded');
  }
});

// A message to the reviewer after its report, and its answer, which holds no report.
const thanked = file => { appendFileSync(file, [{ type: 'user', message: { role: 'user', content: 'thanks' } }, { type: 'assistant', message: { id: 'msg_later', role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }].map(row => `${JSON.stringify(row)}\n`).join('')); return file; };

test('a report followed by a later message still refuses periodic --no-answer, and is the report --transcript judges', async t => {
  const { f } = await due(t), made = f.periodicBrief('security'), rule = made.record.ruleIds[0];
  const file = thanked(transcriptOf(f, made, { report: failing(reportOf(made), 'US-02', rule) })), refused = refusal(f.silent('security', 'the reviewer stopped without a report'));
  assert.equal(refused?.code, 'REVIEW_REFUSED'); assert.ok(refused.reason.includes(realpathSync(file)), refused.reason);
  assert.deepEqual(f.periodicLines(), [], 'nothing is recorded');
  const judged = f.periodic('security', file);
  assert.deepEqual([judged.outcome, judged.findings?.map(item => [item.ticket, item.verdict, item.fails])], ['accepted', [['US-02', 'RED', [rule]]]], JSON.stringify(judged));
});

test('a report that is not valid, followed by a later message, still refuses periodic --no-answer', async t => {
  const { f } = await due(t), made = f.periodicBrief('security'), file = thanked(transcriptOf(f, made, { report: { reviewer: 'security' } }));
  assert.ok(refusal(f.silent('security', 'the reviewer stopped without a report'))?.reason.includes(realpathSync(file)));
  const judged = f.periodic('security', file);
  assert.deepEqual([judged.outcome, judged.refusals.map(item => item.code)], ['refused', ['REVIEW_REPORT_SHAPE']]);
});

for (const [what, block] of [['malformed JSON', '{"schemaVersion": 1, "reviewer": "security",'], ['a JSON array', '[{"reviewer":"security"}]']]) test(`a fenced block that holds ${what} refuses periodic --no-answer, and the judge takes that transcript`, async t => {
  const { f } = await due(t), made = f.periodicBrief('security'), file = thanked(transcriptOf(f, made, { handback: `Done.\n\n\`\`\`json\n${block}\n\`\`\`\n` }));
  const refused = refusal(f.silent('security', 'the reviewer stopped without a report'));
  assert.equal(refused?.code, 'REVIEW_REFUSED'); assert.ok(refused.reason.includes(realpathSync(file)), refused.reason);
  assert.deepEqual(f.periodicLines(), [], 'nothing is recorded');
  const judged = f.periodic('security', file);
  assert.deepEqual([judged.outcome, judged.refusals.map(item => item.code)], ['refused', ['REVIEW_NO_REPORT']]);
});

test('a flagged file or the brief Read only after the report does not validate that report; a new report after the Reads is judged with them', async t => {
  const { f } = await due(t), made = f.periodicBrief('security'), flagged = flaggedReads(f, made), named = { prompt: made.prompt, reads: flagged };
  for (const [file, code] of [[readLater(transcriptOf(f, made, { reads: [] }), flagged), 'REVIEW_TRANSCRIPT_NO_OPEN'], [readLater(transcriptOf(f, made, { reads: [] }), flagged, { id: 'msg_report' }), 'REVIEW_TRANSCRIPT_NO_OPEN'],
    [readLater(transcriptOf(f, made, named), briefReads(made)), 'REVIEW_BRIEF_NOT_FOUND']]) {
    const judged = f.periodic('security', file);
    assert.deepEqual([judged.outcome, judged.refusals?.map(item => item.code)], ['refused', [code]], JSON.stringify(judged));
    if (code === 'REVIEW_TRANSCRIPT_NO_OPEN') assert.match(judged.refusals[0].detail, /^The Reads in the transcript before the report's message, the only ones that count, do not cover /);
    rmSync(file); rmSync(join(f.root, 'reviews/periodic.jsonl'));
  }
  assert.equal(f.periodic('security', readLater(transcriptOf(f, made, { reads: [] }), flagged, { report: reportOf(made) })).outcome, 'accepted');
});

test('with the first dispatch stopped and the second reported, the refused periodic --no-answer names the transcript the judge accepts', async t => {
  const { f } = await due(t), made = f.periodicBrief('security');
  const stopped = realpathSync(transcriptOf(f, made, { report: null })), reported = realpathSync(transcriptOf(f, made, { session: 'session-2' }));
  const reason = refusal(f.silent('security', 'the reviewer stopped without a report'))?.reason ?? '';
  assert.ok(reason.includes(reported) && reason.includes(`Judge ${stopped}, dispatched before it, with: rw-batch.mjs periodic --reviewer security --transcript`), reason);
  assert.equal(refusal(f.periodic('security', reported))?.code, 'REVIEW_REFUSED');
  assert.equal(f.periodic('security', stopped).errors, undefined);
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
  assert.deepEqual(made.record.tickets.map(item => [item.id, item.shas]), [['US-01', [business.commits[0].sha]], ['US-02', [second.commits[0].sha]]]);
  assert.ok(!made.brief.includes('SMOKE-') && !made.brief.includes(smoked.commits[0].sha) && !made.brief.includes(later.commits[0].sha), 'the brief names no smoke');
});

test('a commit whose delivery was recorded abandoned is not counted toward the periodic review and does not enter its brief', async t => {
  const f = team(t);
  const kept = await committed(f, [ticket('US-01', ['src/one.js'])]), dropped = await committed(f, [ticket('US-02', ['src/two.js'])]);
  assert.equal(recordDelivery({ ...f.common, runId: dropped.runId, state: 'abandoned', note: 'scratch branch deleted' }).errors, undefined);
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security', 'architect'], kit: f.kit }).due, []);
  const third = await committed(f, [ticket('US-03', ['src/three.js'])]);
  const made = f.periodicBrief('security');
  assert.deepEqual(made.record.counted, [kept.commits[0].sha, third.commits[0].sha]);
  assert.deepEqual(made.record.tickets.map(item => [item.id, item.shas]), [['US-01', [kept.commits[0].sha]], ['US-03', [third.commits[0].sha]]]);
  assert.ok(!made.brief.includes('US-02') && !made.brief.includes(dropped.commits[0].sha), 'the brief names no abandoned ticket');
});

test('a smoke batch opens with the business count at the interval; a business batch is still refused', async t => {
  const { f } = await due(t);
  const held = refusal(await next(f));
  assert.equal(held.code, 'PERIODIC_REVIEW_DUE');
  assert.match(held.reason, /No batch but a smoke opens until each is recorded/);
  const opened = await f.before(batchOf(smoke(1)));
  assert.notEqual(refusal(opened)?.code, 'PERIODIC_REVIEW_DUE', JSON.stringify(opened.errors));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
});

const BOUNDARY = '.claude/rw-write-boundary.json', NOTE = 'docs/kit-smoke/note-20261202t100001.md';
// The smoke's reviews as rw-smoke.mjs orders them: Security and Architect by --ticket, the code review as every batch's.
const smokeReviewed = (f, id) => [...['security', 'architect'].map(reviewer => { const made = f.brief(reviewer, [id]), file = transcriptOf(f, made); assert.equal(f.judge(reviewer, file).outcome, 'accepted');
  return { agentId: `a-${reviewer}-review`, workflowRunId: null, agentType: made.record.wrapper, file, harnessEq: 40000, finished: true }; }), codePassed(f)];
const DENIED = Array(3).fill(['deny', 'deny']);
const reviewersHeld = f => { const boundary = readBoundary(f.root), names = Object.entries(boundary.wrappers).filter(([, entry]) => entry.duty === 'review').map(([name]) => name);
  const asked = (name, tool, input) => decideCall({ input: { tool_name: tool, agent_type: name, cwd: f.product, tool_input: input }, boundary, projectDir: f.root }).decision;
  return names.map(name => [asked(name, 'Write', { file_path: join(f.product, 'src/x.js') }), asked(name, 'Bash', { command: 'pwd' })]); };

test('a smoke batch opens, runs and settles while a periodic review is open, and leaves that review as it was', async t => {
  const { f, shas } = await due(t);
  const made = f.periodicBrief('security'), dispatched = transcriptOf(f, made), before = f.read(BOUNDARY);
  assert.equal(refusal(await next(f))?.code, 'BATCH_REFUSED', 'a business batch waits');
  const { open, after, guardianBrief } = await runBatch(f, [smoke(1)], edits([NOTE]));
  assert.deepEqual(Object.keys(after.reviews), ['code'], 'the smoke has its own review');
  const rows = smokeReviewed(f, 'SMOKE-1');
  for (const refused of [f.periodic('security', dispatched), f.periodicBrief('architect')])
    assert.equal(refusal(refused).reason, `A batch is open, the smoke ${open.runId}; the periodic review goes on once the smoke is over. Finish its steps up to commit, or end it with: rw-batch.mjs abort --instance <instance-root>`);
  const kept = f.read('rw-batch.json'), { runId, ...rest } = JSON.parse(kept); writeFileSync(join(f.root, 'rw-batch.json'), JSON.stringify(rest));
  assert.match(refusal(f.periodicBrief('architect')).reason, /^A batch is open; the periodic review runs between batches/, 'a changed record names no smoke');
  writeFileSync(join(f.root, 'rw-batch.json'), kept);
  assert.deepEqual([f.state(), readBoundary(f.root).runId, reviewersHeld(f)], ['review', open.runId, DENIED], 'the smoke is in review');
  assert.equal(f.resolve().errors, undefined);
  assert.equal(f.read(BOUNDARY), before, 'the end of the smoke\'s reviews gives the boundary back');
  assert.match(refusal(settleBatch({ ...f.common, meter: {}, rules: {}, runId: open.runId })).reason, /It is not committed: the next step is rw-batch\.mjs commit/, 'the open periodic review is not the smoke\'s');
  const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  const usage = settleBatch({ ...f.common, meter: withRow(meterOf({ ...f, open, guardianBrief }, [12000, 6000, 5000]), ...rows), rules: loadRetryRules(f.common), runId: open.runId });
  assert.deepEqual([usage.errors, usage.stage, usage.runId, usage.reviews?.map(row => [row.reviewer, row.spentTokens])], [undefined, 'batch-settled', open.runId, [['security', 40000], ['architect', 40000], ['code', 40000]]], JSON.stringify(usage));
  assert.equal(f.read(BOUNDARY), before, 'the write boundary is the open review\'s again, unchanged');
  assert.deepEqual(f.periodicLines(), []);
  const waiting = refusal(await next(f)).reason, still = made.record.id;
  assert.ok(waiting.startsWith(`A periodic review (${still}) is not over`), 'a business batch still waits');
  assert.ok(waiting.endsWith('. Still due: security (briefed, not judged): rw-batch.mjs periodic --reviewer security --transcript <agent-*.jsonl> --instance <instance-root>; architect (no brief waiting): rw-batch.mjs periodic-brief --reviewer architect --instance <instance-root>. A reviewer with no brief waiting is briefed first; a brief command that finds nothing to review records that as the outcome'), waiting);
  assert.equal(f.periodic('security', dispatched).outcome, 'accepted', 'the reviewer dispatched before the smoke is judged');
  const architect = f.periodicBrief('architect');
  assert.equal(architect.record.id, made.record.id);
  assert.deepEqual(architect.record.counted, [shas['US-01'], shas['US-02']]);
  assert.deepEqual(architect.record.tickets.map(item => item.id), ['US-01', 'US-02'], 'the smoke is not in the scope');
  assert.equal(f.periodic('architect', transcriptOf(f, architect)).outcome, 'accepted');
  assert.equal(f.state(), 'closed');
  const opened = await next(f); assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
});

test('the reviewers of an open periodic review write nothing in the product and run no shell command while a smoke batch runs', async t => {
  const { f } = await due(t);
  assert.equal(f.periodicBrief('security').errors, undefined);
  const { result } = await engineRun(f, [smoke(1)], edits([NOTE]));
  assert.equal(f.state(), 'batch');
  assert.deepEqual(reviewersHeld(f), DENIED);
  assert.equal(afterBatch({ ...f.common, result }).errors, undefined);
  assert.deepEqual(reviewersHeld(f), DENIED);
});

test('abort of a smoke batch leaves the periodic review it ran beside open; a second abort ends that review', async t => {
  const { f } = await due(t);
  const made = f.periodicBrief('security'), before = f.read(BOUNDARY);
  assert.equal((await f.before(batchOf(smoke(1)))).errors, undefined);
  const cleared = abortBatch(f.common);
  assert.deepEqual([cleared.stage, cleared.boundary, f.read(BOUNDARY)], ['batch-aborted', 'periodic-review-open', before]);
  assert.match(cleared.next, new RegExp(`${made.record.id} is still open`));
  await runBatch(f, [smoke(2)], edits(['docs/kit-smoke/note-20261202t100002.md']));
  const archived = abortBatch(f.common);
  assert.deepEqual([archived.stage, archived.boundary, f.read(BOUNDARY)], ['batch-archived-without-commit', 'periodic-review-open', before]);
  assert.equal(abortBatch(f.common).boundary, 'closed'); assert.equal(f.state(), 'closed');
});

test('a resolve taken up again after it closed the smoke\'s review finishes, and leaves the periodic review open', async t => {
  const { f } = await due(t);
  assert.equal(f.periodicBrief('security').errors, undefined);
  const before = f.read(BOUNDARY);
  await runBatch(f, [smoke(1)], edits([NOTE]));
  smokeReviewed(f, 'SMOKE-1');
  const { runId, batchDigest, afterDigest, reviewsDigest, errors } = f.resolve(); assert.equal(errors, undefined);
  writeFileSync(join(f.root, 'rw-batch-resolution.json'), JSON.stringify({ schemaVersion: 1, stage: 'batch-resolving', runId, batchDigest, afterDigest, reviewsDigest, pid: 1, removed: [], verification: null }));
  const again = f.resolve(); assert.equal(again.errors, undefined, JSON.stringify(again.errors));
  assert.equal(again.stage, 'batch-resolved'); assert.equal(f.read(BOUNDARY), before);
});

test('an after taken up again once it had moved the boundary finishes, and leaves the periodic review open', async t => {
  const { f } = await due(t), made = f.periodicBrief('security'), before = f.read(BOUNDARY);
  const { result, open } = await engineRun(f, [smoke(1)], edits([NOTE]));
  assert.equal(afterBatch({ ...f.common, result }).errors, undefined); assert.equal(f.state(), 'review');
  writeFileSync(join(f.root, 'rw-batch-after.json'), JSON.stringify({ stage: 'batch-closing', runId: open.runId, claimedAt: new Date(0).toISOString(), pid: 999999 }));
  const again = afterBatch({ ...f.common, result });
  assert.deepEqual([again.errors, again.status, Object.keys(again.reviews ?? {})], [undefined, 'review', ['code']]);
  assert.deepEqual([readBoundary(f.root).runId, readBoundary(f.root).suspended.runId, reviewersHeld(f)], [open.runId, made.record.id, DENIED]);
  codePassed(f); assert.equal(f.resolve().errors, undefined);
  assert.equal(f.read(BOUNDARY), before);
});

test('abort after a smoke\'s before that died between the boundary and its record leaves the periodic review open', async t => {
  const { f } = await due(t);
  assert.equal(f.periodicBrief('security').errors, undefined);
  const before = f.read(BOUNDARY);
  assert.equal((await f.before(batchOf(smoke(1)))).errors, undefined);
  rmSync(join(f.root, 'rw-batch.json'));
  assert.equal(f.state(), 'batch');
  const cleared = abortBatch(f.common);
  assert.deepEqual([cleared.errors, cleared.boundary, cleared.lockReleased, f.read(BOUNDARY)], [undefined, 'periodic-review-open', true, before]);
});

test('the boundary opens beside the approved review only: another review open in its place refuses, and stays as it was', async t => {
  const { f } = await due(t), id = f.periodicBrief('security').record.id, over = { teamRoot: f.root, productRoot: f.product, writePaths: [NOTE], besideReview: id };
  assert.equal(abortBatch(f.common).boundary, 'closed');
  reviewBoundary({ teamRoot: f.root, runId: 'outside-1', reviewers: { security: 'a-reviewer' }, periodic: true });
  const other = f.read(BOUNDARY);
  for (const besideReview of [id, true]) assert.throws(() => openBoundary({ ...over, besideReview }), { code: 'BOUNDARY_REFUSED' });
  assert.equal(f.read(BOUNDARY), other);
  openBoundary({ ...over, besideReview: 'outside-1' });
  assert.equal(readBoundary(f.root).suspended.runId, 'outside-1');
});

// The roster and the wrapper file of a reviewer under another name; the way back.
function renamed(f, reviewer) {
  const [old] = Object.entries(readBoundary(f.root).wrappers).find(([, entry]) => entry.reviewer === reviewer), name = `renamed-${reviewer}`, file = wrapper => join(f.root, `.claude/agents/${wrapper}.md`);
  const move = (from, to) => { writeFileSync(file(to), readFileSync(file(from), 'utf8').replaceAll(from, to)); rmSync(file(from));
    writeFileSync(join(f.root, 'agents/roster.md'), f.read('agents/roster.md').replaceAll(`.claude/agents/${from}.md`, `.claude/agents/${to}.md`)); };
  move(old, name);
  return { old, name, restore: () => move(name, old) };
}
const heldIn = (f, name) => [['Write', { file_path: join(f.product, 'src/x.js') }], ['Bash', { command: 'pwd' }]].map(([tool, input]) => decideCall({ input: { tool_name: tool, agent_type: name, cwd: f.product, tool_input: input }, boundary: readBoundary(f.root), projectDir: f.root }).decision);

for (const [what, first, reviewer] of [['after its dispatch', 'security', 'security'], ['before its first brief', 'security', 'architect']]) test(`a reviewer whose wrapper was renamed ${what} gets no periodic brief under the new name, beside a smoke or after it, and every briefed name stays denied`, async t => {
  const { f } = await due(t), made = f.periodicBrief(first), before = f.read(BOUNDARY);
  if (reviewer === first) assert.equal(f.periodic(first, transcriptOf(f, made, { reads: [] })).outcome, 'refused');
  const { old, name, restore } = renamed(f, reviewer), kept = () => ['security', 'architect'].map(who => { try { return f.read(`rw-periodic-review-${who}.json`); } catch { return null; } }), briefs = kept();
  const noBrief = pattern => { const reason = refusal(f.periodicBrief(reviewer))?.reason ?? ''; assert.match(reason, pattern); assert.deepEqual(kept(), briefs); return reason; };
  const fix = noBrief(new RegExp(`${name}.*${old}.*Restore`));
  assert.match(fix, /rw-batch\.mjs abort --instance/);
  assert.equal(f.read(BOUNDARY), before);
  const { result } = await engineRun(f, [smoke(1)], edits([NOTE]));
  noBrief(/A batch is open/); assert.deepEqual([f.state(), heldIn(f, old)], ['batch', ['deny', 'deny']]);
  assert.equal(afterBatch({ ...f.common, result }).errors, undefined);
  noBrief(/A batch is open/); assert.deepEqual([f.state(), heldIn(f, old), heldIn(f, name)], ['review', ['deny', 'deny'], ['deny', 'deny']], 'the smoke is reviewed under the new name');
  smokeReviewed(f, 'SMOKE-1'); assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
  assert.equal(f.read(BOUNDARY), before, 'the boundary is given back');
  noBrief(/Restore/); assert.deepEqual(heldIn(f, old), ['deny', 'deny']);
  restore();
  assert.deepEqual([f.periodicBrief(reviewer).record?.wrapper, f.read(BOUNDARY)], [old, before]);
});

test('after abort ends the review, a renamed reviewer is briefed in a new one whose boundary holds the new name', async t => {
  const { f } = await due(t), made = f.periodicBrief('security');
  assert.equal(f.periodic('security', transcriptOf(f, made, { reads: [] })).outcome, 'refused');
  const { name } = renamed(f, 'security');
  assert.equal(abortBatch(f.common).boundary, 'closed');
  assert.equal(f.periodicBrief('security').record?.wrapper, name); assert.deepEqual(heldIn(f, name), ['deny', 'deny']);
});

test('the dispatch made before its reviewer was renamed is still judged', async t => {
  const { f } = await due(t), dispatched = transcriptOf(f, f.periodicBrief('security'));
  renamed(f, 'security');
  assert.match(refusal(f.periodicBrief('security')).reason, /has no judged transcript/);
  assert.equal(f.periodic('security', dispatched).outcome, 'accepted');
});

test('a smoke given the id of the open periodic review as its run id, in any case, is refused, and the reviewer\'s brief stays as it was', async t => {
  const { f } = await due(t), made = f.periodicBrief('security'), brief = readFileSync(made.file), before = f.read(BOUNDARY);
  for (const runId of [made.record.id, made.record.id.toUpperCase()]) {
    const refused = refusal(await f.before({ ...batchOf(smoke(1)), runId }));
    assert.match(refused?.reason ?? 'opened', /is the id of the open periodic review.*give another "runId"/);
    assert.deepEqual([f.read(BOUNDARY), readFileSync(made.file)], [before, brief]);
  }
  assert.equal((await f.before(batchOf(smoke(1)))).errors, undefined);
});

test('a smoke batch refused after the lock is taken leaves the open periodic review as it was', async t => {
  const { f } = await due(t);
  assert.equal(f.periodicBrief('security').errors, undefined);
  const before = f.read(BOUNDARY), refused = await f.before(batchOf(smoke(1)), { runner: () => [{ command: 'pwd', exit: 1, timedOut: false, tail: '' }] });
  assert.ok(refused.errors, 'the base tree fails its commands');
  assert.equal(f.read(BOUNDARY), before);
  mkdirSync(join(f.root, 'rw-batch-launch.js'));
  assert.match(refusal(await f.before(batchOf(smoke(1)))).reason, /could not be prepared: EISDIR/, 'refused after the write boundary was opened for the smoke');
  assert.equal(f.read(BOUNDARY), before);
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

for (const path of ['src/three.js', 'docs/kit-smoke/note-guide.md', 'docs/kit-smoke/migrations/001.sql']) test(`a SMOKE- ticket that writes ${path}, which is no smoke note, does not open over an open periodic review`, async t => {
  const { f } = await due(t), made = f.periodicBrief('security'), before = f.read(BOUNDARY);
  const refused = refusal(await f.before(batchOf(ticket('SMOKE-1', [path]))));
  assert.equal(refused?.code, 'BATCH_REFUSED'); assert.match(refused.reason, new RegExp(`${made.record.id}\\) is not over: no batch but a smoke opens`));
  assert.equal(f.read(BOUNDARY), before);
});

test('a smoke note under the name an earlier kit gave it opens over an open periodic review', async t => {
  const { f } = await due(t);
  assert.equal(f.periodicBrief('security').errors, undefined);
  assert.equal((await f.before(batchOf(earlierSmoke(1)))).errors, undefined);
});

test('a reviewer with its verdict in the open periodic review, due again meanwhile, is not listed: the review ends with the others, and the new commits wait for the next one', async t => {
  const f = team(t, 1);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  assert.equal(f.periodic('security', transcriptOf(f, f.periodicBrief('security'))).outcome, 'accepted');
  mkdirSync(join(f.product, 'docs'), { recursive: true }); writeFileSync(join(f.product, 'docs/hand.md'), 'by hand\n');
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'by hand');
  const hand = git(f.product, 'rev-parse', 'HEAD').trim(), waiting = refusal(await next(f)).reason;
  assert.match(waiting, /Still due: architect \(no brief waiting\)/); assert.doesNotMatch(waiting, /--reviewer security/, 'its brief would be refused');
  const last = f.periodic('architect', transcriptOf(f, f.periodicBrief('architect')));
  assert.equal(last.outcome, 'accepted'); assert.equal(f.state(), 'closed');
  assert.match(last.next, /The periodic review is over; due again, in a new one: security; brief with: rw-batch\.mjs periodic-brief/);
  const refused = refusal(await next(f));
  assert.equal(refused.code, 'PERIODIC_REVIEW_DUE'); assert.match(refused.reason, /: security \(1 committed tickets since its last\)\. No batch/);
  assert.deepEqual(f.periodicBrief('security').record.counted, [hand]);
});

test('a periodic review left open after every reviewer has its outcome is refused by before with the command that ends it', async t => {
  const f = team(t, 1);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const id = f.periodicBrief('security').record.id, reviewers = reviewersOf(readBoundary(f.root));
  for (const reviewer of ['security', 'architect']) { const made = reviewer === 'security' ? null : f.periodicBrief(reviewer); assert.equal(f.silent(reviewer, 'none').outcome, 'refused', made?.errors?.[0].reason); f.periodicBrief(reviewer); assert.equal(f.silent(reviewer, 'none').outcome, 'not-obtained'); }
  reviewBoundary({ teamRoot: f.root, runId: id, reviewers, periodic: true });
  assert.match(refusal(await next(f)).reason, /It waits for no reviewer and was left open: end it with: rw-batch\.mjs abort/);
  assert.equal(abortBatch(f.common).errors, undefined); assert.equal((await next(f)).errors, undefined);
});

test('before refuses a run id that a finished review has, names the review and leaves its briefs as they are', async t => {
  const f = team(t, 1);
  await committed(f, [ticket('T-01', ['src/one.js'])]);
  for (const reviewer of ['security', 'architect']) assert.equal(f.periodic(reviewer, transcriptOf(f, f.periodicBrief(reviewer))).outcome, 'accepted');
  const { id } = f.periodicLines()[0], brief = `reviews/briefs/${id}/security-1.md`, kept = f.read(brief);
  const take = runId => f.before({ ...batchOf(ticket('T-02', ['src/two.js'])), runId });
  const refused = refusal(await take(id));
  assert.ok(refused?.reason.includes(`The run id ${id} is the id of a review recorded in reviews/periodic.jsonl`), JSON.stringify(refused));
  assert.match(refused.reason, /give another "runId"/);
  assert.match(refusal(await take(id.toLowerCase()))?.reason ?? '', /is the id of a review/, 'a file system may ignore case');
  mkdirSync(join(f.root, 'reviews/briefs/run-with-briefs'), { recursive: true });
  assert.match(refusal(await take('run-with-briefs'))?.reason ?? '', /whose briefs are in reviews\/briefs\/run-with-briefs/);
  assert.equal(f.read(brief), kept);
  assert.equal((await take('run-of-its-own')).errors, undefined);
});

test('a review ledger that cannot be parsed still refuses the ids it names, and no other', t => {
  const f = team(t), check = runId => DRAFT_CHECKS.runId({ instance: f.root, runId }); mkdirSync(join(f.root, 'reviews'), { recursive: true });
  for (const text of ['{"id":"scan-1","reviewer":"arch\n', '{"id":"scan-1"}\n{"n":1e999}\n']) {
    writeFileSync(join(f.root, 'reviews/scan.jsonl'), text);
    for (const same of ['scan-1', 'SCAN-1']) assert.throws(() => check(same), /is the id of a review recorded in reviews\/scan\.jsonl/);
    assert.doesNotThrow(() => check('run-own'));
  }
});
