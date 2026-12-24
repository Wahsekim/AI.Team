// The summary of `rw-batch.mjs close` stays small whatever the batch holds, and always says where to look and how to go on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { changeLimits, proposeLimits } from '../src/router-worker/switch.mjs';
import { live, ticket, edits, engineRun, checker } from './fixtures/router-worker/review.mjs';
import { STRAY, close, returned, pastIn } from './fixtures/router-worker/chain.mjs';

const TWENTY = Array.from({ length: 20 }, (_, i) => ({ ...ticket(`TICKET-WITH-A-LONG-NAME-${i + 1}`, [`src/part-${i + 1}/file.js`]), ...(i % 10 ? {} : { riskFlags: ['payments'] }) })), FILES = edits(TWENTY.map(item => item.paths[0]));
// The prompts are outside the bound; what goes to standard error is in it.
const summaryOf = run => run.stdout.replace(/^--- prompt for [\s\S]*?^--- end of the prompt\n/gm, '') + run.stderr;
const bounded = run => { const text = summaryOf(run); assert.ok(text.length <= 6000 && text.split('\n').length - 1 <= 40, `${text.length} characters, ${text.split('\n').length - 1} lines\n${text}`); return text; };

test('with 20 tickets each summary stays in 40 lines and 6,000 characters, and names the step, its command, its log and how to go on', async t => {
  const strays = edits(Array.from({ length: 60 }, (_, i) => `src/a-folder-no-ticket-names/stray-file-${i}.js`));
  for (const [name, files, agents] of [['clean', FILES, {}], ['findings', { ...FILES, ...strays }, checker(...Array.from({ length: 40 }, (_, i) => 15 + i))]]) {
    // Twenty tickets in one code review pass the default authorization per reviewer call.
    const f = live(t), wider = { ...f.common, limits: { authorizationPerReviewerCall: 5000000 } };
    assert.equal(changeLimits({ ...wider, confirm: proposeLimits(wider).digest, atTerminal: true }).errors, undefined);
    const { open, result } = await engineRun(f, TWENTY, files, {}, agents), file = join(f.base, 'RESULT.json'); writeFileSync(file, JSON.stringify(result));
    const close = (...more) => spawnSync(process.execPath, ['kit/scripts/rw-batch.mjs', 'close', file, '--instance', '.', '--observer', 'Fixture PM', '--coverage', 'partial', '--notes', 'No owner channel existed. '.repeat(12), ...more], { cwd: f.root, encoding: 'utf8' });
    const run = close(), text = bounded(run);
    if (name === 'clean') { assert.equal(run.status, 0, text); for (const reviewer of ['security', 'code']) assert.match(text, new RegExp(`${reviewer} attempt 1`)); continue; }
    assert.equal(run.status, 2);
    for (const part of [/STOPPED at after \(finding\)/, /command: node kit\/scripts\/rw-batch\.mjs after /, new RegExp(`\\.rw-chain/${open.runId}/1/01-after\\.out`), /WRITE_OUTSIDE_PATHS/]) assert.match(text, part);
    const [, past] = /(--past after:[0-9a-f]{8})/.exec(text);
    writeFileSync(join(f.product, 'src/part-1/file.js'), '// changed since\n');
    const refused = close(...past.split(' ')), said = bounded(refused);
    assert.equal(refused.status, 2);
    for (const part of [/FAILED at brief-security \(exit 2\)/, /command: node kit\/scripts\/rw-batch\.mjs review-brief /, /04-brief-security\.err/, /changed since after/, new RegExp(`continue[\\s\\S]*${past}`)]) assert.match(said, part);
  }
});

test('words with line breaks take no more lines than others, in a stop and in a refusal', async t => {
  const { f } = await returned(t, { files: STRAY }), notes = Array.from({ length: 60 }, (_, i) => `l${i}`).join('\n');
  const stop = close(f, '--notes', notes), text = bounded(stop);
  assert.equal(stop.status, 2); assert.match(text, /the same close command, with --past after:/);
  const refused = close(f, '--notes', notes, '--past', pastIn(stop)), said = bounded(refused);
  assert.equal(refused.status, 2); assert.match(said, /FAILED at attest/); assert.match(said, /notes must be a string/); assert.match(said, /command: node .* attest .*l0\\nl1/);
  const script = join(f.kit, 'scripts/reconcile-run.mjs'); writeFileSync(script, "console.error(Array.from({ length: 200 }, (_, i) => 'reason ' + i).join('\\n')); process.exit(1);");
  const long = close(f, '--past', pastIn(stop)); assert.equal(long.status, 1); assert.match(bounded(long), /reason 0\n[\s\S]*more line\(s\)/);
});
