// agents/pm.md steps 14 and 15 in a standing Router/Worker team: what settle prints for the Coach and the Auditor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { upkeepOf, upkeepWarnings } from '../src/router-worker/upkeep.mjs';

const sealed = body => ({ ...body, digest: digest(body) });
const memory = ({ coaching = 'none', reset = 'none', queue = '0' } = {}) => `# PM Memory\n\n\`\`\`yaml\nfeature_cycles_since_hardening: 0\ncoaching_triggers_queued: ${queue}\nlast_coaching_lifecycle_entry: ${coaching}\nlast_audit_lifecycle_entry: none\nlast_hardening_reset_entry: ${reset}\n\`\`\`\n`;
function team(t, { next = 15, wf18 = 'enabled', interval = 3, ...counters } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rw-upkeep-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  put('charter.md', `## Hardening Wave\n\n- At counter = \`${interval}\`: PM dispatches an Auditor light recon.\n`);
  const log = Array.from({ length: next - 1 }, (_, i) => `## [${String(i + 1).padStart(3, '0')}] Worker (worker) - 2026-11-01T10:00:00Z\n`).join('');
  put('agents/lifecycle.md', `# Lifecycle\n\n${log}\nNext NNN to assign: ${String(next).padStart(3, '0')}\n`);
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

test('coaching is due on the batch\'s own triggers and on triggers no coaching drained, never on a count of lifecycle entries', t => {
  const quiet = team(t, { next: 12, coaching: '[005]' });
  assert.deepEqual(upkeepOf({ instance: quiet.root, runId: 'rw-x', triggers: [] }).coaching, { due: false, lastCoaching: '[005]', triggers: [], queued: [] });
  const own = upkeepOf({ instance: quiet.root, runId: 'rw-x', triggers: [{ code: 'REVIEW_NOT_PASSED', detail: 'US-01 rejected by security' }] });
  assert.equal(own.coaching.due, true); assert.match(own.next[0], /^Dispatch the Coach once with every trigger listed and the output of `bash kit\/scripts\/lessons-stats\.sh \.`, of `node kit\/scripts\/kit-signals\.mjs --instance \.` and of `node kit\/scripts\/finding\.mjs list --unadopted --instance \.` in its brief; then set last_coaching_lifecycle_entry/);
  const many = team(t, { next: 90, coaching: '[005]' });
  assert.deepEqual(upkeepOf({ instance: many.root, runId: 'rw-x', triggers: [] }).coaching, { due: false, lastCoaching: '[005]', triggers: [], queued: [] });
  const queued = team(t, { next: 12, coaching: '[005]' });
  queued.batch('rw-a', { first: 1, day: 1, triggers: [{ code: 'LIMIT_REACHED', detail: 'authorizationPerTicket' }] });
  queued.batch('rw-b', { first: 7, day: 2, triggers: [{ code: 'BATCH_FINDINGS', detail: 'WRITE_OUTSIDE_PATHS' }] });
  const { coaching, next } = upkeepOf({ instance: queued.root, runId: 'rw-c', triggers: [] });
  assert.deepEqual(coaching.queued, [{ runId: 'rw-b', triggers: [{ code: 'BATCH_FINDINGS', detail: 'WRITE_OUTSIDE_PATHS' }] }], 'the coaching at [005] drained the batch opened before it');
  assert.equal(coaching.due, true); assert.match(next[0], /^Dispatch the Coach once with every trigger listed, the queued ones included, and the output of `bash kit\/scripts\/lessons-stats\.sh \.`, of `node kit\/scripts\/kit-signals\.mjs --instance \.` and of `node kit\/scripts\/finding\.mjs list --unadopted --instance \.` in its brief;/);
});

test('the count trigger an earlier kit recorded in a settlement calls no Coach; the other triggers beside it still do', t => {
  const count = { code: 'LIFECYCLE_ENTRIES', detail: '12 lifecycle entries since the last coaching (none)' }, f = team(t, { next: 9 });
  f.batch('rw-a', { first: 1, day: 1, triggers: [count] }); f.batch('rw-b', { first: 2, day: 2 }); f.batch('rw-c', { first: 3, day: 3 });
  assert.equal(upkeepOf({ instance: f.root, runId: 'rw-c', triggers: [] }).coaching.due, false);
  assert.deepEqual(upkeepWarnings(f.root), []);
  f.batch('rw-b', { first: 2, day: 2, triggers: [count, { code: 'BATCH_FINDINGS', detail: 'X' }] });
  assert.deepEqual(upkeepOf({ instance: f.root, runId: 'rw-c', triggers: [] }).coaching.queued, [{ runId: 'rw-b', triggers: [{ code: 'BATCH_FINDINGS', detail: 'X' }] }]);
});

test('the validator warns on a coaching trigger left undrained for two batches and on a deferred hardening workflow over committed tickets', t => {
  const f = team(t, { next: 26, wf18: 'deferred: no code yet' });
  f.batch('rw-a', { first: 1, day: 1, tickets: ['US-01'], triggers: [{ code: 'LIMIT_REACHED', detail: 'authorizationPerTicket' }] });
  f.batch('rw-b', { first: 10, day: 2, tickets: ['US-02'] });
  assert.deepEqual(upkeepWarnings(f.root).filter(line => /coaching/.test(line) && !/WF-18/.test(line)), [], 'one batch after the trigger is not yet stale');
  f.batch('rw-c', { first: 20, day: 3 });
  const [coaching, hardening] = upkeepWarnings(f.root);
  assert.match(coaching, /^batch rw-a settled with coaching due \(LIMIT_REACHED\) and 2 batch\(es\) settled after it with no coaching recorded since \(last_coaching_lifecycle_entry: none\): dispatch the Coach once with the triggers the next settle lists and the output of `bash kit\/scripts\/lessons-stats\.sh \.`, of `node kit\/scripts\/kit-signals\.mjs --instance \.` and of `node kit\/scripts\/finding\.mjs list --unadopted --instance \.` in its brief, then set last_coaching_lifecycle_entry/);
  assert.match(hardening, /^WF-18 is "deferred: no code yet" in profiles\/project\.md while batches committed 2 ticket\(s\).*set it to enabled/);
  f.put('memory/pm.md', memory({ coaching: '[025]' }));
  f.put('profiles/project.md', 'workflow_status:\n  WF-18: "enabled"\n');
  assert.deepEqual(upkeepWarnings(f.root), [], 'a coaching recorded after the batches drains them; an enabled workflow runs its counter');
});

test('an unfilled WF-18 placeholder reads as its default, in double or single quotes', t => {
  for (const line of ['"{{WF18_STATUS | default:enabled}}"', "'{{WF18_STATUS | default:enabled}}'", "'enabled'", '{{WF18_STATUS | default:enabled}}  # seed']) {
    const f = team(t, { wf18: 'x' });
    f.put('profiles/project.md', `workflow_status:\n  WF-18: ${line}\n`);
    f.batch('rw-a', { first: 1, day: 1, tickets: ['US-01', 'US-02', 'US-03'] });
    const { hardening } = upkeepOf({ instance: f.root, runId: 'rw-a', triggers: [] });
    assert.equal(hardening.workflow, 'enabled', line); assert.equal(hardening.due, true, line);
  }
});

test('a memory counter at or above the lifecycle counter, or naming no entry, is ignored and named by settle and the validator', t => {
  const ahead = team(t, { next: 15, coaching: '[030]', reset: '[015]' });
  ahead.batch('rw-a', { first: 1, day: 1, tickets: ['US-01'], triggers: [{ code: 'BATCH_FINDINGS', detail: 'X' }] });
  const up = upkeepOf({ instance: ahead.root, runId: 'rw-b', triggers: [] });
  assert.deepEqual(up.ignored, ['last_coaching_lifecycle_entry [030]', 'last_hardening_reset_entry [015]']);
  assert.equal(up.coaching.lastCoaching, 'none'); assert.equal(up.coaching.due, true);
  assert.deepEqual(up.coaching.queued, [{ runId: 'rw-a', triggers: [{ code: 'BATCH_FINDINGS', detail: 'X' }] }], 'the batch is not hidden behind the bad value');
  assert.equal(up.hardening.committedTicketsSinceReset, 1);
  assert.match(up.next[0], /^last_coaching_lifecycle_entry is \[030\] in memory\/pm\.md, at or above the lifecycle counter \(Next NNN to assign: 015\), so the kit ignored it.*set it to the lifecycle entry of the Coach's last dispatch/);
  const warned = upkeepWarnings(ahead.root);
  assert.match(warned[0], /^last_coaching_lifecycle_entry is \[030\]/); assert.match(warned[1], /^last_hardening_reset_entry is \[015\]/);
  const gap = team(t, { next: 15, coaching: '[007]' });
  gap.put('agents/lifecycle.md', '# Lifecycle\n\n## [006] Coach (coach) - x\n## [008] Worker (worker) - x\n\nNext NNN to assign: 015\n');
  assert.match(upkeepWarnings(gap.root)[0], /^last_coaching_lifecycle_entry is \[007\] in memory\/pm\.md, naming no entry in agents\/lifecycle\.md or agents\/archive\/lifecycle-\*\.md/);
  gap.put('agents/archive/lifecycle-001_007.md', '## [007] Coach (coach) - x\n');
  assert.deepEqual(upkeepWarnings(gap.root), [], 'an entry rotated to the archive counts');
  assert.equal(upkeepOf({ instance: gap.root, runId: 'rw-x', triggers: [] }).ignored, undefined);
});

test('a memory counter written in quotes reads as the entry it names, never as none', t => {
  for (const value of ['"[005]"', "'[005]'", '`[005]`', '"[005]"  # the Coach']) {
    const f = team(t, { next: 16, coaching: value });
    const { coaching, ignored } = upkeepOf({ instance: f.root, runId: 'rw-x', triggers: [] });
    assert.equal(coaching.lastCoaching, '[005]', value); assert.equal(ignored, undefined, value);
    assert.deepEqual(upkeepWarnings(f.root), [], value);
  }
  const none = team(t, { next: 3, coaching: '"none"' });
  assert.equal(upkeepOf({ instance: none.root, runId: 'rw-x', triggers: [] }).ignored, undefined);
});

test('a memory counter that names no entry in any form is ignored and named with its file and line', t => {
  for (const value of ['sixty-four', '"[005]', '', "[005]'", '[005oops', '"[005]"junk']) {
    const f = team(t, { next: 16, coaching: value });
    const up = upkeepOf({ instance: f.root, runId: 'rw-x', triggers: [] });
    assert.deepEqual(up.ignored, [`last_coaching_lifecycle_entry ${JSON.stringify(value)}`], value);
    assert.match(up.next[0], /^last_coaching_lifecycle_entry in memory\/pm\.md line 6 reads .*, which names no lifecycle entry, so the kit ignored it and counted from the start of the log: write the entry as \[064\] \(bare or in quotes\), or none$/, value);
    assert.match(upkeepWarnings(f.root)[0], /^last_coaching_lifecycle_entry in memory\/pm\.md line 6 reads /, value);
  }
});

test('coaching_triggers_queued in memory/pm.md is a pending trigger until the Coach runs', t => {
  const f = team(t, { next: 3, queue: '1 # variance on the security role' });
  const { coaching, next } = upkeepOf({ instance: f.root, runId: 'rw-x', triggers: [] });
  assert.deepEqual(coaching.triggers, [{ code: 'PM_QUEUED', detail: 'coaching_triggers_queued in memory/pm.md: 1' }]);
  assert.match(next[0], /Dispatch the Coach once.*last_coaching_lifecycle_entry.*and coaching_triggers_queued to 0/);
  f.put('memory/pm.md', memory({ queue: '\n  - two failures on the worker role' }));
  assert.match(upkeepOf({ instance: f.root, runId: 'rw-x', triggers: [] }).coaching.triggers[0].detail, /- two failures on the worker role/);
  for (const empty of ['0', 'none', '[]']) { f.put('memory/pm.md', memory({ queue: empty })); assert.equal(upkeepOf({ instance: f.root, runId: 'rw-x', triggers: [] }).coaching.due, false, empty); }
  const stale = team(t, { next: 3 });
  stale.batch('rw-a', { first: 1, day: 1, triggers: [{ code: 'PM_QUEUED', detail: 'coaching_triggers_queued in memory/pm.md: 1' }] });
  stale.batch('rw-b', { first: 2, day: 2 }); stale.batch('rw-c', { first: 2, day: 3 });
  assert.match(upkeepWarnings(stale.root)[0], /^batch rw-a settled with coaching due \(PM_QUEUED\) and 2 batch\(es\)/, 'the stale warning counts it');
});

test('a batch marked not metered counts for the stale coaching warning', t => {
  const f = team(t, { next: 3 });
  f.batch('rw-a', { first: 1, day: 1, triggers: [{ code: 'BATCH_FINDINGS', detail: 'X' }] });
  f.batch('rw-b', { first: 2, day: 2 }); f.batch('rw-c', { first: 2, day: 3 });
  f.put('batches/rw-a/settlement.json', JSON.stringify(sealed({ stage: 'batch-not-metered', runId: 'rw-a', upkeep: { coaching: { triggers: [{ code: 'BATCH_FINDINGS', detail: 'X' }] } } })));
  assert.match(upkeepWarnings(f.root)[0], /^batch rw-a settled with coaching due \(BATCH_FINDINGS\)/);
});
