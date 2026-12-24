// A batch the real engine ran, and `rw-batch.mjs close` on it as the PM types it, for the tests of the chained commands.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { digest } from '../../../src/loop/contracts.mjs';
import { DEFAULT_SETTING } from '../../../src/router-worker/external-setting.mjs';
import { afterBatch } from './standing-team.mjs';
import { live, ticket, edits, engineRun } from './review.mjs';

export const TWO = [ticket('T-1', ['src/list/a.js']), ticket('T-2', ['src/list/b.js'])], FILES = edits(['src/list/a.js', 'src/list/b.js']);
export const PAYMENTS = [{ ...TWO[0], riskFlags: ['payments'] }, TWO[1]], STRAY = { ...FILES, 'src/other.js': '// stray\n' };
export const GATE = base => [`test ! -f "${base}/gate-fails"`];
export const json = (f, file) => JSON.parse(f.read(file));
export const reseal = (f, file, change) => {
  const { digest: _, ...body } = change(json(f, file)), record = { ...body, digest: digest(body) };
  writeFileSync(join(f.root, file), JSON.stringify(record)); return record;
};
export const cli = (f, args, env = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: f.root, encoding: 'utf8', env: { ...process.env, ...env } });
  return { status, stdout, stderr };
};
export const wordsOf = (f, words, ...more) => ['kit/scripts/rw-batch.mjs', 'close', join(f.base, 'RESULT.json'), '--instance', '.', ...words, ...more];
export const lineOf = (f, ...more) => wordsOf(f, ['--observer', 'Fixture PM', '--coverage', 'attended'], ...more);
export const close = (f, ...more) => cli(f, lineOf(f, ...more));
export const keep = (f, { result }) => writeFileSync(join(f.base, 'RESULT.json'), JSON.stringify(result));
// The log `name` of the latest close that made one.
const logOf = (f, runId, name) => {
  const folder = join(f.root, '.rw-chain', runId), runs = readdirSync(folder).sort((a, b) => b - a).map(run => join(folder, run, name));
  return readFileSync(runs.find(existsSync), 'utf8');
};
// A batch the engine ran, its return in RESULT.json; `after`: closed already, by a command before this one.
export async function returned(t, { tickets = TWO, files = FILES, commands, agents, after = false } = {}) {
  const f = live(t, commands ? { commands } : {}), ran = await engineRun(f, tickets, files, {}, agents), { runId } = ran.open; keep(f, ran);
  if (after) assert.equal(afterBatch({ ...f.common, result: ran.result }).errors, undefined);
  return { f, runId, log: name => logOf(f, runId, name), result: ran.result };
}
// The batch as one opened with the external reviewer on.
export function routed(f, setting = { ...DEFAULT_SETTING, released: true, profiled: true }) {
  const { digest: batchDigest } = reseal(f, 'rw-batch.json', batch => ({ ...batch, externalReviewer: { setting, digest: digest(setting) } }));
  reseal(f, 'rw-batch-after.json', after => ({ ...after, batchDigest }));
}
export const pastIn = run => /--past ([a-z-]+:[0-9a-f]{8})\b/.exec(run.stdout)?.[1];
export const attestationIn = f => f.read('agents/lifecycle.md').split('\n').filter(line => line.startsWith('- Monitoring attestation '));
export const briefsMade = (f, reviewer = 'code') => existsSync(join(f.root, `rw-batch-review-${reviewer}.json`)) ? json(f, `rw-batch-review-${reviewer}.json`).entries.length : 0;
// The latest brief of a reviewer, as `transcriptOf` takes it.
export function briefOf(f, reviewer = 'code') {
  const record = json(f, `rw-batch-review-${reviewer}.json`).entries.at(-1), file = join(f.root, `reviews/briefs/${record.runId}/${reviewer}-${record.attempt}.md`);
  return { record, file, brief: readFileSync(file, 'utf8') };
}
