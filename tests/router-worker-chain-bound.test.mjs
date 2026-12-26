// The bound of the summary both chains print, on inputs that pass it: what is cut is in a file, and what to run next is not cut.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ticket, edits, remark } from './fixtures/router-worker/review.mjs';
import { PAYMENTS, STRAY, cli, returned, engineMetered, dropping, answered, sessionOf, pastIn, pastsIn, said, bounded, HIGH } from './fixtures/router-worker/chain.mjs';

// The kit takes a command of 300 characters at most, so this one names no long path.
const BATCH = 'kit/scripts/rw-batch.mjs', GATED = ['test ! -f ../gate-fails'];
// The team is built once per file, so every test here has it at a path of 900 characters.
const top = realpathSync(mkdtempSync(join(tmpdir(), 'bound-'))); let deep = top;
while (deep.length < 840) deep = join(deep, 'x'.repeat(Math.min(200, 860 - deep.length)));
mkdirSync(deep, { recursive: true }); process.env.TMPDIR = deep;
process.on('exit', () => rmSync(top, { recursive: true, force: true }));

const away = (f, ...words) => cli({ root: top }, [join(f.root, BATCH), ...words], { CLAUDE_CONFIG_DIR: f.base });
const closing = (f, ...more) => away(f, 'close', join(f.base, 'RESULT.json'), '--instance', f.root, '--observer', 'Fixture PM', '--coverage', 'attended', ...more);
const finishing = (f, runId, ...more) => away(f, 'finish', '--run', runId, '--instance', f.root, '--session', sessionOf(f), ...more);
// The prompts are outside the bound.
const summaryOf = run => ({ stdout: run.stdout.replace(/^--- prompt for [\s\S]*?^--- end of the prompt\n/gm, ''), stderr: run.stderr });
const within = run => bounded(summaryOf(run));
// The file that holds the whole summary, which the last line of a cut one names.
function wholeOf(f, runId, run) {
  const last = summaryOf(run).stdout.trimEnd().split('\n').at(-1), [, count, file] = /(\d+) more line\(s\).* in (\S+SUMMARY\.txt)$/.exec(last) ?? [];
  assert.ok(file, said(run)); assert.ok(file.includes(`.rw-chain/${runId}/`)); const text = readFileSync(join(f.root, file.slice(file.indexOf('.rw-chain/'))), 'utf8');
  const shown = summaryOf(run).stdout.trimEnd().split('\n').slice(0, -1), lines = text.trimEnd().split('\n');
  for (const line of shown) assert.ok(lines.includes(line), `not in the file: ${line}`);
  assert.equal(lines.length - shown.length, Number(count)); return text;
}
const mixed = (report, made) => {
  const ids = report.items.map(item => item.ticket ?? item.id), high = HIGH(...ids.filter((_, i) => i % 2))(report, made);
  const kept = new Set(), rules = high.rules.map(row => { if (row.result !== 'pass' || !kept.has(row.ticket)) { kept.add(row.ticket); return row; } return { ...row, result: 'not-checked' }; });
  return JSON.parse(JSON.stringify({ ...high, rules, items: high.items.map((item, i) => i % 2 ? item : { ...item, verdict: 'AMBER', finding: 'z'.repeat(250), low: [remark('z'.repeat(250))] }) }).replaceAll('the token leaks with the source', 'y'.repeat(125)));
};

test('20 tickets, three reviewers with HIGH and AMBER, a root of 900 characters: close and finish stay in the bound', async t => {
  const tickets = Array.from({ length: 20 }, (_, i) => ({ ...ticket(`TICKET-WITH-A-LONG-NAME-${i + 1}`, [`src/part-${i + 1}/file.js`]), riskFlags: ['payments'] })), { f, runId, engine } = await returned(t, { tickets, files: edits(tickets.map(item => item.paths[0])), commands: GATED, limits: { authorizationPerReviewerCall: 9000000 }, after: true }); engineMetered(engine, { tickets: 20 }); assert.ok(f.root.length > 850);
  writeFileSync(join(f.base, 'gate-fails'), ''); let closed = closing(f); while (pastIn(closed)) { within(closed); closed = closing(f, ...pastsIn(closed)); } assert.equal(closed.status, 0, said(closed)); within(closed);
  assert.equal(away(f, 'review-brief', '--reviewer', 'architect', '--instance', f.root, ...tickets.flatMap(item => ['--ticket', item.id])).status, 0); for (const reviewer of ['code', 'architect']) dropping(f, reviewer);
  const names = ['security', 'architect', 'code'], run = finishing(f, runId, ...names.flatMap(name => ['--review', `${name}=${answered(f, mixed, { reviewer: name })}`]));
  assert.equal(run.status, 2, said(run)); assert.match(within(run), /STOPPED at review-security \(high-finding\), review-architect \(high-finding\), review-code \(high-finding\)/);
  assert.equal(pastsIn(run).length, 6); assert.equal(run.stdout.match(/ --object OBJECTION\.json /g).length, 3); assert.match(wholeOf(f, runId, run), /review-security done now: verdict accepted/);
  assert.match(within(finishing(f, runId, ...pastsIn(run))), /STOPPED at resolve \(held\)/);
});

test('with a root of 900 characters close stays in the bound at a stop, at a failure, at the prompts and at a fault', async t => {
  const { f, runId } = await returned(t, { files: STRAY, commands: GATED, tickets: PAYMENTS });
  const stop = closing(f); assert.equal(stop.status, 2); assert.match(within(stop), /STOPPED at after \(finding\)/); assert.ok(pastIn(stop), said(stop));
  writeFileSync(join(f.product, 'src/list/a.js'), '// changed since\n');
  const failed = closing(f, '--past', pastIn(stop)); assert.match(within(failed), /FAILED at brief-security/); assert.equal(pastIn(failed), pastIn(stop));
  rmSync(join(f.root, '.rw-chain'), { recursive: true }); writeFileSync(join(f.root, '.rw-chain'), '');
  const fault = closing(f, '--past', pastIn(stop)); assert.equal(fault.status, 1); assert.match(within(fault), /FAILED on a fault/); assert.match(fault.stdout, /the same close command/);
});

test('when the lines to run next are over the bound themselves, they are in the file and the summary says so', async t => {
  const { f, runId } = await returned(t, { tickets: PAYMENTS, commands: GATED, after: true }); writeFileSync(join(f.base, 'gate-fails'), '');
  const stop = closing(f); assert.equal(stop.status, 2); within(stop); const past = pastIn(stop) ?? pastIn({ stdout: wholeOf(f, runId, stop) });
  const second = closing(f, '--past', past); within(second);
  const done = closing(f, '--past', pastIn(second) ?? pastIn({ stdout: wholeOf(f, runId, second) })); assert.equal(done.status, 0, said(done)); within(done); rmSync(join(f.base, 'gate-fails'));
  const names = ['security', 'architect', 'code']; assert.equal(away(f, 'review-brief', '--reviewer', 'architect', '--instance', f.root, '--ticket', 'T-1').status, 0);
  for (const reviewer of names) assert.equal(away(f, 'review', '--reviewer', reviewer, '--instance', f.root, '--agent', answered(f, HIGH('T-1'), { reviewer })).status, 0);
  const both = closing(f); assert.equal(both.status, 2, said(both)); assert.match(within(both), /to run next among them/); assert.doesNotMatch(both.stdout, /--object/); const text = wholeOf(f, runId, both);
  for (const reviewer of names) assert.match(text, new RegExp(`--object OBJECTION\\.json --reviewer ${reviewer}`));
});
