// `rw-batch.mjs finish --review <reviewer>=<agent id>` closes the lifecycle entry the PM opened for that internal reviewer call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { json, cli, close, briefed, answered, finish, sessionOf, HIGH } from './fixtures/router-worker/chain.mjs';

const ENTRY = 'kit/scripts/lifecycle-entry.mjs', LEDGER = 'agents/lifecycle.md', LEFT = /lifecycle entries of reviewer calls that are not closed/;
const ready = async t => { const batch = await briefed(t); assert.equal(batch.closed.status, 0, batch.closed.stderr + batch.closed.stdout); return batch; };
const opened = (f, runId, attempt = 1) => {
  const run = cli(f, [ENTRY, 'open', '--instance', '.', '--role', 'code-reviewer', '--name', 'Code reviewer', '--brief', 'the batch', '--method', 'none', '--estimate', '2000', '--sub-decisions', '0', '--review', `${runId} code attempt ${attempt}`]);
  assert.equal(run.status, 0, run.stderr); return JSON.parse(run.stdout).entry;
};
// The entry `number` of the ledger, by the name of each field.
const entryIn = (f, number) => { const text = f.read(LEDGER).split(/^(?=## \[)/m).find(part => part.startsWith(`## [${number}] `));
  return Object.fromEntries([...text.matchAll(/^- ([A-Z][^:]*): ?(.*)$/gm)].map(([, name, value]) => [name, value])); };
const verdicts = (f, runId) => json(f, existsSync(join(f.root, 'rw-batch-reviews.json')) ? 'rw-batch-reviews.json' : `batches/${runId}/reviews.json`).entries.filter(entry => !entry.finalizes);
const recordOf = (f, agent) => join(sessionOf(f), 'subagents', `agent-${agent}.jsonl`);
const saysFinished = (f, agent, finished) => { const file = recordOf(f, agent).replace(/\.jsonl$/, '.meta.json'); writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), finished })); };
const handLine = run => /Close it by hand: (node .*)$/m.exec(run.stdout)?.[1];

test('the entry of an accepted call is closed from the record of the agent, once', async t => {
  const { f, runId } = await ready(t), number = opened(f, runId), other = opened(f, 'run-other'), agent = answered(f), run = finish(f, runId, '--review', `code=${agent}`);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const { spentTokens } = json(f, `batches/${runId}/settlement.json`).reviews[0], entry = entryIn(f, number);
  assert.ok(spentTokens > 0);
  assert.deepEqual([entry.Status, entry.Tokens, entry.Variance, entry.Outcome, entry.Progress, entry.Handoffs],
    ['completed', String(spentTokens), `+${Math.round((spentTokens - 2000) / 20)}%`, 'internal report accepted: 2 passed, 0 rejected', 'yes', 'none']);
  assert.match(run.stdout, new RegExp(`review-code .*\\n +lifecycle entry \\[${number}\\] closed: ${spentTokens} tokens`)); assert.doesNotMatch(run.stdout, LEFT);
  assert.equal(entryIn(f, other).Status, 'spawned');
  const tree = f.tree(), again = finish(f, runId, '--review', `code=${agent}`);
  assert.equal(again.status, 0, again.stderr); assert.equal(f.tree(), tree); assert.doesNotMatch(again.stdout, /lifecycle entry/);
});

test('a refused report closes its entry as failed, and the next attempt closes its own', async t => {
  const { f, runId } = await ready(t), first = opened(f, runId), refused = finish(f, runId, '--review', `code=${answered(f, () => null)}`);
  assert.equal(refused.status, 2); assert.match(refused.stdout, /STOPPED at review-code \(refused\)/);
  const failed = entryIn(f, first);
  assert.deepEqual([failed.Status, failed.Progress], ['failed', 'no']); assert.match(failed.Outcome, /^internal report refused \(.*REVIEW_NO_REPORT.*\)$/);
  assert.equal(close(f).status, 0);
  const second = opened(f, runId, 2), run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 0, run.stderr + run.stdout); assert.equal(entryIn(f, second).Status, 'completed'); assert.deepEqual(entryIn(f, first), failed);
});

test('a verdict that stops finish has its entry closed all the same', async t => {
  const { f, runId } = await ready(t), number = opened(f, runId), run = finish(f, runId, '--review', `code=${answered(f, HIGH('T-1'))}`);
  assert.equal(run.status, 2); assert.match(run.stdout, /STOPPED at review-code \(high-finding\)/);
  const entry = entryIn(f, number); assert.deepEqual([entry.Status, entry.Outcome, entry.Progress], ['completed', 'internal report accepted: 1 passed, 1 rejected', 'yes']);
});

test('an agent that has not ended leaves its entry open and its verdict judged, and finish closes the entry once it has', async t => {
  const { f, runId } = await ready(t), number = opened(f, runId), agent = answered(f, report => report, { finished: false }), run = finish(f, runId, '--review', `code=${agent}`);
  assert.match(run.stdout, new RegExp(`lifecycle entry \\[${number}\\] not closed: .*has not finished`)); assert.match(handLine(run), new RegExp(`close --instance \\. --entry ${number} `));
  assert.equal(entryIn(f, number).Status, 'spawned'); assert.equal(verdicts(f, runId)[0].outcome, 'accepted');
  saysFinished(f, agent, undefined);
  const unsaid = finish(f, runId, '--review', `code=${agent}`);
  assert.equal(unsaid.status, 0, unsaid.stderr + unsaid.stdout); assert.match(unsaid.stdout, /not closed: the runtime does not say/); assert.match(unsaid.stdout, new RegExp(`${LEFT.source}.*code attempt 1 \\(open as \\[${number}\\]\\)`));
  saysFinished(f, agent, true);
  const ended = finish(f, runId, '--review', `code=${agent}`);
  assert.equal(ended.status, 0, ended.stderr); assert.equal(entryIn(f, number).Status, 'completed'); assert.doesNotMatch(ended.stdout, LEFT);
});

test('a ledger that cannot be written keeps neither the verdict nor the batch, and the printed command closes the entry', async t => {
  const { f, runId } = await ready(t), number = opened(f, runId), lock = join(f.root, '.reconcile-lock'); mkdirSync(lock);
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 0, run.stderr + run.stdout); assert.equal(entryIn(f, number).Status, 'spawned'); assert.match(run.stdout, new RegExp(`\\[${number}\\] not closed: .*\\.reconcile-lock exists`)); assert.match(run.stdout, LEFT);
  rmdirSync(lock);
  const hand = spawnSync('sh', ['-c', handLine(run)], { cwd: f.root, encoding: 'utf8' }); assert.equal(hand.status, 0, hand.stderr);
  assert.equal(entryIn(f, number).Tokens, String(json(f, `batches/${runId}/settlement.json`).reviews[0].spentTokens));
});

test('an entry closed by hand stays as it is, and a call with no entry gets none', async t => {
  const { f, runId } = await ready(t), agent = answered(f), before = f.read(LEDGER), run = finish(f, runId, '--review', `code=${agent}`);
  assert.equal(run.status, 0, run.stderr + run.stdout); assert.equal(f.read(LEDGER), before); assert.match(run.stdout, /code attempt 1 \(no entry\)/); assert.doesNotMatch(run.stdout, /lifecycle entry \[/);
  const number = opened(f, runId);
  assert.equal(cli(f, [ENTRY, 'close', '--instance', '.', '--entry', number, '--status', 'completed', '--tokens', '1234', '--outcome', 'by hand', '--progress', 'yes']).status, 0);
  const closed = f.read(LEDGER), again = finish(f, runId, '--review', `code=${agent}`);
  assert.equal(again.status, 0, again.stderr); assert.equal(f.read(LEDGER), closed); assert.doesNotMatch(again.stdout, /lifecycle entr/);
});

test('an entry is closed only from the record its verdict was judged from, and only when one open entry names the call', async t => {
  const { f, runId } = await ready(t), number = opened(f, runId), agent = answered(f);
  assert.equal(cli(f, ['kit/scripts/rw-batch.mjs', 'review', '--reviewer', 'code', '--agent', agent, '--instance', '.'], { CLAUDE_CONFIG_DIR: f.base }).status, 0);
  const wrong = finish(f, runId, '--review', 'code=another');
  assert.equal(wrong.status, 0, wrong.stderr + wrong.stdout); assert.match(wrong.stdout, /not closed: .*another/); assert.equal(entryIn(f, number).Status, 'spawned');
  const twin = opened(f, runId), double = finish(f, runId, '--review', `code=${agent}`);
  assert.match(double.stdout, new RegExp(`\\[${number}\\], \\[${twin}\\] not closed: 2 open entries`)); assert.deepEqual([number, twin].map(name => entryIn(f, name).Status), ['spawned', 'spawned']);
  writeFileSync(join(f.root, LEDGER), f.read(LEDGER).replace(new RegExp(`(## \\[${twin}\\] [\\s\\S]*?- Review: )\\S+`), '$1run-other'));
  assert.equal(finish(f, runId, '--review', `code=${agent}`).status, 0); assert.equal(entryIn(f, number).Status, 'completed');
});

test('a record that also holds an earlier attempt closes no entry: its tokens are of both', async t => {
  const { f, runId } = await ready(t), first = opened(f, runId), agent = answered(f, () => null);
  finish(f, runId, '--review', `code=${agent}`); assert.equal(entryIn(f, first).Status, 'failed'); assert.equal(close(f).status, 0);
  const second = opened(f, runId, 2); appendFileSync(recordOf(f, agent), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'again' } })}\n`);
  const run = finish(f, runId, '--review', `code=${agent}`);
  assert.match(run.stdout, new RegExp(`\\[${second}\\] not closed: .*attempt 1`)); assert.equal(entryIn(f, second).Status, 'spawned');
});
