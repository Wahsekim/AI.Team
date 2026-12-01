// Review finding R30-02: a resolve that died after it journaled a held patch and before it removed that work finishes
// the removal when run again, so the commands judge the planned tree alone; an edit made since is never discarded.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { commitBatch } from '../src/router-worker/batch-close.mjs';
import { live, ticket, runBatch, reportOf, failing, transcriptOf } from './fixtures/router-worker/review.mjs';

const DEP = 'src/list/b.js', RESOLUTION = 'rw-batch-resolution.json';
const ITEMS = [ticket('US-01', ['src/authz.js']), ticket('US-02', [DEP], { dependsOn: ['US-01'] }), ticket('US-03', ['src/list/c.js'])];
const EDITS = { 'src/authz.js': '// a\n', [DEP]: '// b\n', 'src/list/c.js': '// c\n' };

// Security rejects US-01; resolve dies right after the journal names US-02's held patch.
async function interrupted(t) {
  const f = live(t, { commands: ['pwd'] });
  await runBatch(f, ITEMS, EDITS);
  const brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief, { report: failing(reportOf(brief), 'US-01', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  const realRename = fs.renameSync;
  fs.renameSync = (src, dst) => {
    realRename(src, dst);
    if (dst === join(f.root, RESOLUTION) && JSON.parse(fs.readFileSync(dst)).removed?.some(entry => entry.ticket === 'US-02')) throw new Error('fixture: interrupt after the journal write');
  };
  syncBuiltinESMExports();
  try { assert.match(f.resolve().errors[0].reason, /fixture: interrupt/); } finally { fs.renameSync = realRename; syncBuiltinESMExports(); }
  assert.ok(fs.existsSync(join(f.product, DEP)), 'the interruption left the held work in the tree');
  return f;
}

test('resolve run again removes the held work the journal names, and the commands judge the planned tree alone', async t => {
  const f = await interrupted(t);
  const resumed = f.resolve();
  assert.equal(resumed.errors, undefined, JSON.stringify(resumed));
  assert.deepEqual(resumed.removed.map(entry => entry.ticket), ['US-01', 'US-02']);
  assert.deepEqual(resumed.verification.wrote, []);
  assert.ok(!fs.existsSync(join(f.product, DEP)) && !fs.existsSync(join(f.product, 'src/authz.js')));
  for (const entry of resumed.removed) assert.ok(fs.existsSync(join(f.root, entry.patch)), `${entry.patch} is kept`);
  const done = commitBatch({ ...f.common, verifiedOnly: true });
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
