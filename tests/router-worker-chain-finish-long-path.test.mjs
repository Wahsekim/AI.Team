// The bound of the summary of `rw-batch.mjs finish` when the paths it prints are long. Alone in its file: the fixture builds its team once, in this folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PAYMENTS, cli, answered, sessionOf, pastsIn, said, bounded, ready, linesIn, pasted, HIGH } from './fixtures/router-worker/chain.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs';

test('from another folder, with an instance and a session of 900 characters, a stop stays in its bound and its lines run', async t => {
  const was = process.env.TMPDIR, top = realpathSync(mkdtempSync(join(tmpdir(), 'long-'))); let deep = top;
  while (deep.length < 840) deep = join(deep, 'x'.repeat(Math.min(200, 860 - deep.length)));
  mkdirSync(deep, { recursive: true }); process.env.TMPDIR = deep;
  t.after(() => { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was; rmSync(top, { recursive: true, force: true }); });
  const tickets = PAYMENTS.map(item => ({ ...item, riskFlags: ['payments'] })), { f, runId } = await ready(t, { tickets }); assert.ok(f.root.length > 850);
  const away = (...more) => cli({ root: top }, [join(f.root, BATCH), 'finish', '--run', runId, '--instance', f.root, '--session', sessionOf(f), ...more], { CLAUDE_CONFIG_DIR: f.base });
  const none = away(); assert.match(bounded(none), /no-verdict/);
  const long = (report, made) => JSON.parse(JSON.stringify(HIGH('T-1', 'T-2')(report, made)).replaceAll('the token leaks with the source', 'y'.repeat(250)));
  const high = away('--review', `code=${answered(f, long)}`, '--review', `security=${answered(f, long, { reviewer: 'security' })}`); assert.match(bounded(high), /high-finding/);
  const inside = /^run these lines in the instance: (cd .*)$/m.exec(high.stdout)?.[1]; assert.ok(inside, said(high));
  const contest = pasted({ root: top, base: f.base }, `${inside} && ${linesIn(high, '--object')[0]}`); assert.match(said(contest), /OBJECTION\.json/); assert.doesNotMatch(said(contest), /Cannot find module/);
  const held = away(...pastsIn(high)); assert.match(bounded(held), /none-left/);
  const lost = away('--past', 'resolve:00000000'); bounded(lost);
});
