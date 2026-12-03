// agents/pm.md steps 14 and 15 in a standing Router/Worker team: what settle prints for the Coach and the Auditor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { upkeepOf, upkeepWarnings } from '../src/router-worker/upkeep.mjs';

const sealed = body => ({ ...body, digest: digest(body) });
const memory = ({ coaching = 'none', reset = 'none' } = {}) => `# PM Memory\n\n\`\`\`yaml\nfeature_cycles_since_hardening: 0\ncoaching_triggers_queued: 0\nlast_coaching_lifecycle_entry: ${coaching}\nlast_audit_lifecycle_entry: none\nlast_hardening_reset_entry: ${reset}\n\`\`\`\n`;
function team(t, { next = 15, wf18 = 'enabled', interval = 3, ...counters } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rw-upkeep-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  put('charter.md', `## Hardening Wave\n\n- At counter = \`${interval}\`: PM dispatches an Auditor light recon.\n`);
  put('agents/lifecycle.md', `# Lifecycle\n\nNext NNN to assign: ${String(next).padStart(3, '0')}\n`);
  put('memory/pm.md', memory(counters));
  put('profiles/project.md', `## Workflow Status\n\n\`\`\`yaml\nworkflow_status:\n  WF-18: "${wf18}"\n\`\`\`\n`);
  // An archived batch: opened at its first lifecycle number, its commits, and the coaching triggers its settlement recorded.
  const batch = (id, { first, day, tickets = [], triggers = [] }) => {
    const at = `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`;
    put(`batches/${id}/batch.json`, JSON.stringify(sealed({ stage: 'batch-open', runId: id, openedAt: at, args: { nextLifecycleNumber: first } })));
    put(`batches/${id}/commit.json`, JSON.stringify(sealed({ stage: 'batch-committed', runId: id, committedAt: at, commits: tickets.map((ticket, i) => ({ ticket, sha: `${String(day).padStart(2, '0')}${i}`.padEnd(40, 'a') })) })));
    put(`batches/${id}/settlement.json`, JSON.stringify(sealed({ stage: 'batch-settled', runId: id, upkeep: { coaching: { triggers } } })));
  };
  return { root, put, batch };
}

test('settle counts one hardening cycle per committed ticket since the last reset, and says when the Auditor is due', t => {
  const f = team(t, { reset: '[004]' });
  f.batch('rw-a', { first: 1, day: 1, tickets: ['US-01', 'US-02'] });
  f.batch('rw-b', { first: 5, day: 2, tickets: ['US-03', 'US-04'] });
  f.batch('rw-c', { first: 9, day: 3, tickets: ['US-05'] });
  const { hardening, next } = upkeepOf({ instance: f.root, runId: 'rw-c', triggers: [] });
  assert.deepEqual(hardening, { workflow: 'enabled', lastReset: '[004]', committedTicketsSinceReset: 3, interval: 3, due: true }, 'the batch before the reset does not count; verifier calls never do');
  assert.ok(next.includes('Set feature_cycles_since_hardening in memory/pm.md to 3'), next.join('\n'));
  assert.match(next.join('\n'), /Dispatch the Auditor's light recon/);
  const below = team(t);
  below.batch('rw-a', { first: 1, day: 1, tickets: ['US-01'] });
  assert.equal(upkeepOf({ instance: below.root, runId: 'rw-a', triggers: [] }).hardening.due, false);
});

test('a deferred hardening workflow suspends the counter, and settle says so once batches commit tickets', t => {
  const f = team(t, { wf18: 'deferred: no code yet' });
  f.batch('rw-a', { first: 1, day: 1, tickets: ['US-01', 'US-02', 'US-03'] });
  const { hardening, next } = upkeepOf({ instance: f.root, runId: 'rw-a', triggers: [] });
  assert.equal(hardening.due, false); assert.equal(hardening.committedTicketsSinceReset, 3);
  assert.match(next.join('\n'), /WF-18 is "deferred: no code yet" in profiles\/project\.md while batches committed 3 ticket\(s\).*enabled, or to disabled with a reason/);
  assert.doesNotMatch(next.join('\n'), /feature_cycles_since_hardening/);
});

test('coaching is due on the batch\'s own triggers, on ten lifecycle entries since the last coaching, and on triggers no coaching drained', t => {
  const quiet = team(t, { next: 12, coaching: '[005]' });
  assert.deepEqual(upkeepOf({ instance: quiet.root, runId: 'rw-x', triggers: [] }).coaching, { due: false, lastCoaching: '[005]', entriesSince: 6, triggers: [], queued: [] });
  const own = upkeepOf({ instance: quiet.root, runId: 'rw-x', triggers: [{ code: 'REVIEW_NOT_PASSED', detail: 'US-01 rejected by security' }] });
  assert.equal(own.coaching.due, true); assert.match(own.next[0], /Dispatch the Coach once.*last_coaching_lifecycle_entry/);
  const many = team(t, { next: 16, coaching: '[005]' });
  assert.deepEqual(upkeepOf({ instance: many.root, runId: 'rw-x', triggers: [] }).coaching.triggers, [{ code: 'LIFECYCLE_ENTRIES', detail: '10 lifecycle entries since the last coaching ([005])' }]);
  const queued = team(t, { next: 12, coaching: '[005]' });
  queued.batch('rw-a', { first: 1, day: 1, triggers: [{ code: 'LIMIT_REACHED', detail: 'authorizationPerTicket' }] });
  queued.batch('rw-b', { first: 7, day: 2, triggers: [{ code: 'BATCH_FINDINGS', detail: 'WRITE_OUTSIDE_PATHS' }] });
  const { coaching } = upkeepOf({ instance: queued.root, runId: 'rw-c', triggers: [] });
  assert.deepEqual(coaching.queued, [{ runId: 'rw-b', triggers: [{ code: 'BATCH_FINDINGS', detail: 'WRITE_OUTSIDE_PATHS' }] }], 'the coaching at [005] drained the batch opened before it');
  assert.equal(coaching.due, true);
});

test('the validator warns on a coaching trigger left undrained for two batches and on a deferred hardening workflow over committed tickets', t => {
  const f = team(t, { wf18: 'deferred: no code yet' });
  f.batch('rw-a', { first: 1, day: 1, tickets: ['US-01'], triggers: [{ code: 'LIFECYCLE_ENTRIES', detail: '10' }] });
  f.batch('rw-b', { first: 10, day: 2, tickets: ['US-02'] });
  assert.deepEqual(upkeepWarnings(f.root).filter(line => /coaching/.test(line) && !/WF-18/.test(line)), [], 'one batch after the trigger is not yet stale');
  f.batch('rw-c', { first: 20, day: 3 });
  const [coaching, hardening] = upkeepWarnings(f.root);
  assert.match(coaching, /^batch rw-a settled with coaching due \(LIFECYCLE_ENTRIES\) and 2 batch\(es\) settled after it with no coaching recorded since \(last_coaching_lifecycle_entry: none\): dispatch the Coach once/);
  assert.match(hardening, /^WF-18 is "deferred: no code yet" in profiles\/project\.md while batches committed 2 ticket\(s\).*set it to enabled/);
  f.put('memory/pm.md', memory({ coaching: '[025]' }));
  f.put('profiles/project.md', 'workflow_status:\n  WF-18: "enabled"\n');
  assert.deepEqual(upkeepWarnings(f.root), [], 'a coaching recorded after the batches drains them; an enabled workflow runs its counter');
});
