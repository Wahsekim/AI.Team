// Rollout gate G-05: the complete run arguments of the count engine are frozen
// from compiled previews and the roster, and the engine's own stops (Q5 budget
// gate, Guardian, worker stop, idempotent reconciliation) hold for those arguments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { freezeRun, accountRun, guardianHold, runFaultOf, MAX_ARGS_BYTES } from '../src/router-worker/run-args.mjs';
import { compile } from '../src/router-worker/compile.mjs';
import { rulesSection, RULE_FILES, MAX_RULE_BYTES } from '../src/router-worker/worker-rules.mjs';
import { digest, bytesDigest, canonical } from '../src/loop/contracts.mjs';
import { runWorkflow, makeAgentImpl, makeBudget } from '../scripts/lib/workflow-harness.mjs';
import { loadMethods, methodCatalog } from '../src/router-worker/methods.mjs';
import { inputFixture, workerRulesFixture } from './fixtures/router-worker/input.mjs';

const ENGINE = fileURLToPath(new URL('../.claude/workflows/run-n-rounds.js', import.meta.url));
const RECONCILE = fileURLToPath(new URL('../scripts/reconcile-run.mjs', import.meta.url));
const write = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const rosterText = (rows = {}) => ['| Role id | Role file | Wrapper file | Model | Reasoning | Status |', '|---|---|---|---|---|---|',
  '| pm | agents/pm.md | main session | inherits | owner | active |',
  ...['exec', 'check', 'guard'].map(d => rows[d] ?? `| worker-${d} | agents/worker-${d}.md | .claude/agents/sample-worker-${d}.md | m | high | active |`),
  '| auditor | agents/auditor.md | .claude/agents/sample-auditor.md | m | high | active |',
  '| coach | agents/coach.md | — (pending governance staffing) | owner-selected | owner-selected | dormant |'].join('\n') + '\n';

function fixture(t, rows) {
  const team = realpathSync(mkdtempSync(join(tmpdir(), 'rw-run-args-')));
  t.after(() => rmSync(team, { recursive: true, force: true }));
  write(team, 'agents/roster.md', rosterText(rows));
  mkdirSync(join(team, '.claude/workflows'), { recursive: true });
  copyFileSync(ENGINE, join(team, '.claude/workflows/run-n-rounds.js'));
  return team;
}
function second(options) {
  const input = inputFixture(options);
  input.ticket.id = 'US-09'; input.ticket.title = 'Empty tag-list state'; input.mandate.ticketId = 'US-09';
  input.proposal.assignmentId = 'US-09.exec.1'; input.proposal.checkAssignmentId = 'US-09.check.1';
  return input;
}
const RUN = { rounds: 2, date: '2026-11-12', nextLifecycleNumber: 2, runId: 'rw-run-001', budgetCeilingTokens: 46800, estimatedOutputTokens: 36000, guardianEstimateTokens: 20000 };
const freeze = (team, overrides = {}, inputs = [inputFixture(), second()]) => freezeRun({ inputs, run: { ...RUN, ...overrides }, teamRoot: team });
const engine = (team, args, extra = {}) => runWorkflow({ scriptPath: join(team, '.claude/workflows/run-n-rounds.js'), args, agentImpl: makeAgentImpl({}), ...extra });
const types = calls => calls.map(call => call.opts.agentType);

test('freezes the complete engine arguments from previews and the roster; the real engine accepts them', async t => {
  const team = fixture(t), frozen = await freeze(team);
  assert.equal(frozen.errors, undefined, JSON.stringify(frozen.errors));
  const { args, record } = frozen;
  assert.deepEqual(Object.keys(args).sort(), ['allowedAgentTypes', 'budgetCeilingTokens', 'date', 'executionMode', 'failurePolicy',
    'guardianAgentType', 'maxAttemptsPerTicket', 'nextLifecycleNumber', 'plan', 'rounds', 'runId']);
  assert.equal(args.executionMode, 'wrappers'); assert.equal(args.failurePolicy, 'halt-on-failure');
  assert.equal(args.guardianAgentType, 'sample-worker-guard', 'the Guardian comes from the frozen policy, not from the caller');
  assert.deepEqual(args.allowedAgentTypes, ['sample-auditor', 'sample-worker-check', 'sample-worker-exec', 'sample-worker-guard'], 'active roster wrappers only');
  assert.deepEqual(args.plan, [compile(inputFixture()).enginePlanItem, compile(second()).enginePlanItem]);
  assert.equal(record.launchable, false); assert.equal(record.stage, 'run-args-frozen-offline');
  assert.equal(record.argsDigest, digest(args));
  assert.deepEqual(record.items.map(item => item.ticket), ['US-08', 'US-09']);
  assert.deepEqual(record.budget, { unit: 'output', enforced: true, ceiling: 46800, stopLine: 37440, estimatedOutput: 36000 }, 'the engine gate is metered in output tokens');
  assert.deepEqual(record.tickets, { unit: 'input+cache_creation', estimated: 36000, authorized: 48000 }, 'ticket estimates and authorizations stay in the ledger unit and are not compared with the ceiling');
  assert.ok(record.unresolved.includes('in-run-owner-stop-observation'), 'the engine cannot observe an owner stop mid-run');
  const { digest: recorded, ...body } = record;
  assert.equal(recorded, digest(body));
  assert.deepEqual(await freeze(team), frozen, 'deterministic');
  const { result, calls } = await engine(team, args);
  assert.equal(result.allPassed, true);
  assert.deepEqual(types(calls), ['sample-worker-exec', 'sample-worker-check', 'sample-worker-exec', 'sample-worker-check', 'sample-worker-guard']);
  const account = accountRun({ args, record, result });
  assert.equal(account.status, 'accounted', JSON.stringify(account.findings));
  assert.deepEqual(account.calls, { tickets: 2, exec: 2, check: 2, guard: 1 });
  assert.equal(account.nextLifecycleNumberAfter, 5); assert.deepEqual(account.blockers, []);
});

test('an incomplete or inconsistent run is refused before any argument is produced', async t => {
  const team = fixture(t), code = async promise => (await promise).errors?.[0].code;
  assert.equal(await code(freeze(team, { rounds: 3 })), 'COUNT_MISMATCH', 'N must equal the number of frozen tickets');
  assert.equal(await code(freeze(team, {}, [inputFixture(), inputFixture()])), 'DUPLICATE_TICKET');
  const other = second(); other.policy.maxBriefChars = 9000; other.mandate.policyDigest = digest(other.policy);
  assert.equal(await code(freeze(team, {}, [inputFixture(), other])), 'POLICY_MISMATCH', 'one run has one policy and one Guardian');
  assert.equal(await code(freeze(team, { budgetCeilingTokens: 45000 })), 'BUDGET_BELOW_ESTIMATE', 'the engine stops at 80% of the ceiling, so the estimates must stay below that line');
  assert.equal((await freeze(team, { budgetCeilingTokens: 45001 })).errors, undefined);
  assert.equal((await freeze(team, { budgetCeilingTokens: 108000 })).errors, undefined, 'a ceiling above the ticket authorizations is not refused: they are in another unit');
  assert.equal(await code(freeze(team, { budgetCeilingTokens: 108001 })), 'BUDGET_CEILING_TOO_LOOSE', 'a ceiling above three times the output estimate gives no runaway protection');
  assert.equal(await code(freeze(team, { estimatedOutputTokens: 0 })), 'INVALID_RUN');
  { const { estimatedOutputTokens, ...without } = RUN; assert.equal((await freezeRun({ inputs: [inputFixture(), second()], run: without, teamRoot: team })).errors?.[0].code, 'INVALID_RUN', 'the output estimate is required'); }
  assert.equal(await code(freeze(team, { date: '2026-02-30' })), 'ENGINE_REJECTED', 'the real engine validator judges the frozen arguments');
  assert.equal(await code(freeze(team, { failurePolicy: 'continue' })), 'INVALID_RUN', 'only the fields of the owner directive are accepted');
  const broken = inputFixture(); broken.proposal.attempt = 2;
  assert.equal(await code(freeze(team, { rounds: 1, budgetCeilingTokens: 20000 }, [broken])), 'UNSUPPORTED_CAPABILITY', 'a compile error passes through');
  const dormant = fixture(t, { guard: '| worker-guard | agents/worker-guard.md | .claude/agents/sample-worker-guard.md | m | high | dormant |' });
  assert.equal(await code(freeze(dormant)), 'DUTY_NOT_STAFFED', 'a dormant Guardian is a missing Guardian');
  const renamed = fixture(t, { check: '| worker-check | agents/worker-check.md | .claude/agents/other-check.md | m | high | active |' });
  assert.equal(await code(freeze(renamed)), 'DUTY_NOT_STAFFED', 'the policy wrapper must be the one the roster staffs for the duty');
  const noEngine = fixture(t); rmSync(join(noEngine, '.claude/workflows/run-n-rounds.js'));
  assert.equal(await code(freeze(noEngine)), 'INVALID_RUN');
});

test('a run that spends exactly its estimates finishes under the smallest accepted ceiling', async t => {
  const team = fixture(t), { args, record } = await freeze(team, { budgetCeilingTokens: 45001 }), budget = makeBudget({ total: 100_000_000 }), impl = makeAgentImpl({});
  const spend = (p, o, i) => { budget.bump({ 'sample-worker-exec': 12000, 'sample-worker-check': 6000 }[o.agentType] ?? 0); return impl(p, o, i); };
  const { result, calls } = await engine(team, args, { budgetImpl: budget, agentImpl: spend });
  assert.equal(calls.length, 5); assert.equal(result.budgetGateTripped, false); assert.equal(result.safeToContinue, true);
  assert.deepEqual(accountRun({ args, record, result }).blockers, []);
  assert.equal(record.budget.stopLine, 36000, 'the record states the 80% line the engine stops at');
});

test('Q5 budget stop before the verifier: no check call, no later ticket, Guardian still audits, continuation blocked', async t => {
  const team = fixture(t), { args, record } = await freeze(team), budget = makeBudget({ total: 100_000_000 }), impl = makeAgentImpl({});
  const { result, calls } = await engine(team, args, { budgetImpl: budget, agentImpl: (p, o, i) => { budget.bump(40_000); return impl(p, o, i); } });
  assert.deepEqual(types(calls), ['sample-worker-exec', 'sample-worker-guard']);
  assert.match(result.haltReason, /token-burnout/); assert.equal(result.allPassed, false);
  const account = accountRun({ args, record, result });
  assert.equal(account.status, 'accounted', JSON.stringify(account.findings));
  assert.deepEqual(account.calls, { tickets: 1, exec: 1, check: 0, guard: 1 });
  assert.ok(account.blockers.includes('budget-gate') && account.blockers.includes('run-incomplete'), JSON.stringify(account.blockers));
});

test('a standing batch\'s frozen arguments carry each duty\'s rules once, which the engine places in every prompt of that duty; other arguments carry none', async t => {
  const team = fixture(t), standing = await freezeRun({ inputs: [inputFixture({ standing: true }), second({ standing: true })], run: RUN, teamRoot: team, standingBatch: true });
  assert.equal(standing.errors, undefined, JSON.stringify(standing.errors));
  const rules = workerRulesFixture();
  assert.deepEqual([standing.args.workerRules, standing.args.guardRules], [{ exec: rulesSection(rules, 'exec'), check: rulesSection(rules, 'check') }, rulesSection(rules, 'guard')]);
  assert.ok(standing.args.plan.every(item => !item.brief.includes('Rules file') && !item.verifierBrief.includes('Rules file')), 'no ticket\'s brief repeats them');
  const budget = makeBudget({ total: 100_000_000 }), { calls } = await engine(team, standing.args, { budgetImpl: budget });
  const guardian = calls.find(call => call.opts.agentType === 'sample-worker-guard'), worker = calls.find(call => call.opts.agentType === 'sample-worker-exec');
  assert.ok(guardian.prompt.includes(`${standing.args.guardRules}\n\nAudit for:`)); assert.ok(worker.prompt.endsWith(`\n\n${standing.args.workerRules.exec}`));
  const plain = (await freeze(team)).args;
  assert.deepEqual([plain.workerRules, plain.guardRules], [undefined, undefined]);
  assert.equal((await freezeRun({ inputs: [inputFixture(), second()], run: RUN, teamRoot: team, standingBatch: true })).errors?.[0].field, 'policy.workerRules', 'a standing batch without the rules is not frozen');
});

// Once per batch, the rules at their bound (200 KB, the contract and M1-M6 in all three sections) leave room for ninety fixture tickets;
// a board past the bound of the arguments is refused by its size, not as unreadable input.
test('ninety tickets freeze with every rules file at its bound; a board past the bound of the arguments is refused with its sizes', async t => {
  const team = fixture(t), big = 'x'.repeat(MAX_RULE_BYTES);
  const atBound = Object.fromEntries(Object.keys(RULE_FILES).map(name => [name, { path: `kit/${RULE_FILES[name]}`, digest: bytesDigest(big), text: big }]));
  const board = n => Array.from({ length: n }, (_, i) => {
    const input = inputFixture({ standing: true }), id = `US-${100 + i}`;
    input.policy.workerRules = atBound; input.mandate.policyDigest = digest(input.policy);
    input.ticket.id = id; input.mandate.ticketId = id; input.proposal.assignmentId = `${id}.exec.1`; input.proposal.checkAssignmentId = `${id}.check.1`;
    return input;
  });
  const runOf = n => ({ ...RUN, rounds: n, budgetCeilingTokens: n * 15000, estimatedOutputTokens: n * 7500, guardianEstimateTokens: 20000 });
  const ninety = await freezeRun({ inputs: board(90), run: runOf(90), teamRoot: team, standingBatch: true });
  assert.equal(ninety.errors, undefined, JSON.stringify(ninety.errors));
  assert.ok(Buffer.byteLength(canonical(ninety.args)) <= MAX_ARGS_BYTES);
  const over = await freezeRun({ inputs: board(150), run: runOf(150), teamRoot: team, standingBatch: true });
  assert.equal(over.errors?.[0].code, 'ARGS_TOO_LARGE');
  assert.match(over.errors[0].reason, /^The frozen arguments are \d+ bytes, over the 1048576 the engine's arguments may hold: 150 ticket\(s\), whose briefs take \d+ bytes, and the workers' rules \d+ bytes\. Move tickets to a later batch/);
});

test('for arguments frozen with standingBatch, the blockers judge the budget gate from the engine\'s trace of its decisions', async t => {
  const team = fixture(t), standing = await freezeRun({ inputs: [inputFixture({ standing: true }), second({ standing: true })], run: RUN, teamRoot: team, standingBatch: true }), budget = makeBudget({ total: 100_000_000 }), impl = makeAgentImpl({});
  const { result } = await engine(team, standing.args, { budgetImpl: budget, agentImpl: (p, o, i) => { budget.bump(40_000); return impl(p, o, i); } });
  assert.deepEqual(result.budgetStatus.gateTrace.map(entry => [entry.spawn, entry.iter, entry.loopSpent, entry.dispatched]), [['worker', 1, 0, true], ['verifier', 1, 40_000, false], ['worker', 2, 40_000, false]]);
  // One standing return is judged against both argument sets, so it carries the policy each set froze.
  const blockers = (frozen, budgetStatus) => accountRun({ args: frozen.args, record: frozen.record, result: { ...result, failurePolicy: frozen.args.failurePolicy, budgetStatus } }).blockers;
  assert.ok(!blockers(standing, result.budgetStatus).includes('guardian-not-clean'), 'a gate that stopped at the stop line is not a Guardian blocker');
  const { gateTrace, ...untraced } = result.budgetStatus;
  assert.ok(blockers(standing, untraced).includes('guardian-not-clean'), 'a standing return without its trace');
  assert.ok(blockers(standing, { ...result.budgetStatus, gateTrace: gateTrace.map((entry, i) => i === 1 ? { ...entry, dispatched: true } : entry) }).includes('guardian-not-clean'), 'a checker call past the stop line, and one the return does not report');
  // Each rule alone, by the name guardianHold gives it.
  const fault = trace => guardianHold({ ...result, budgetStatus: { ...result.budgetStatus, gateTrace: trace } }, true)?.gateFault;
  assert.equal(fault(gateTrace.map((entry, i) => i === 0 ? { ...entry, loopSpent: result.budgetStatus.ceiling } : entry)), 'dispatched-at-stop-line');
  assert.equal(fault(gateTrace.map((entry, i) => i === 1 ? { ...entry, loopSpent: 0 } : entry)), 'declined-below-stop-line');
  assert.equal(fault(gateTrace.slice(1)), 'calls-not-traced');
  assert.equal(guardianHold({ ...result, budgetStatus: untraced }, true)?.gateFault, 'trace-missing');
  const specialist = await freeze(team);
  assert.ok(!blockers(specialist, untraced).includes('guardian-not-clean'), 'arguments without standingBatch keep the earlier rule');
});

test('for arguments frozen with standingBatch, the code judges from the engine\'s return whether a halt was honoured and no failed check was dropped', async t => {
  const team = fixture(t), inputs = [inputFixture({ standing: true }), second({ standing: true })];
  const frozen = await freezeRun({ inputs, run: { ...RUN, maxAttemptsPerTicket: 2 }, teamRoot: team, standingBatch: true });
  assert.equal(frozen.errors, undefined, JSON.stringify(frozen.errors));
  const run = async (agents, spend = 0) => { const budget = makeBudget({ total: 100_000_000 }), impl = makeAgentImpl(agents);
    return (await engine(team, frozen.args, { budgetImpl: budget, agentImpl: (p, o, i) => { budget.bump(spend); return impl(p, o, i); } })).result; };
  const failing = (command = 'npm test') => ({ pass: false, staticPass: false, e2ePass: true, summary: 'broken', commandsRun: [{ command, exitCode: 1 }], failures: ['x'] });
  const green = { pass: true, staticPass: true, e2ePass: true, summary: 'green', commandsRun: [{ command: 'npm test', exitCode: 0 }], failures: [] };
  const worker = extra => () => ({ outcome: 'done', progress: true, filesTouched: [], decisionsCount: 1, blocked: false, terminalStop: false, notes: '', ...extra });
  let checks = 0;
  const returns = {
    'count-complete': await run({}),
    'one failed check, the other ticket runs': await run({ verifier: () => (++checks <= 2 ? failing() : green) }),
    'a retry that passed': await run({ verifier: (() => { let n = 0; return () => (++n === 1 ? failing() : green); })() }),
    'two failed checks that differ': await run({ verifier: (() => { let n = 0; return () => failing(++n <= 2 ? 'npm test' : 'npm run lint'); })() }),
    'worker error': await run({ worker: () => { throw new Error('turn limit'); } }),
    'terminal stop': await run({ worker: worker({ terminalStop: true }) }),
    'broken checker': await run({ verifier: () => ({ ...green, commandsRun: [] }) }),
    'blocked worker whose check passed': await run({ worker: worker({ blocked: true }) }),
    'repeated failure': await run({ verifier: () => failing() }),
    'budget gate': await run({}, 40_000),
    // The engine cleans the text before it compares two failures: these differ in the return and are one failure to it.
    'repeated failure the engine sees through spacing': await run({ verifier: (() => { let n = 0; return () => failing(++n <= 2 ? 'npm test' : 'npm  test'); })() }),
    'repeated failure by a summary that differs in a line break': await run({ verifier: (() => { let n = 0; return () => ({ ...failing(), commandsRun: [{ command: 'npm test', exitCode: 0 }], summary: ++n <= 2 ? 'tests\nfailed' : 'tests failed' }); })() }),
  };
  assert.deepEqual(Object.values(returns).map(result => result.haltReason.replace(/[ :(].*$/, '')),
    ['count-complete', 'count-complete', 'count-complete', 'count-complete', 'agent', 'terminal-stop', 'broken-checker', 'failure-policy', 'repeated-failure', 'token-burnout', 'repeated-failure', 'repeated-failure']);
  for (const [kind, result] of Object.entries(returns)) {
    assert.equal(runFaultOf(result, true), null, kind);
    assert.equal(runFaultOf(JSON.parse(JSON.stringify(result)), true), null, `${kind}, as saved to a file`);
  }

  // A ticket dispatched after the result at which the engine's rules required the loop to stop.
  const after = (result, i, change = {}) => { const broken = structuredClone(result); broken.results[i] = { ...broken.results[i], ...change };
    if (i === broken.results.length - 1) broken.results.push({ ...structuredClone(broken.results[i]), iter: i + 2, ticket: 'US-10' }); return broken; };
  const clean = returns['count-complete'];
  assert.equal(runFaultOf(after(clean, 0, { workerStatus: 'error', executionStatus: 'error', sideEffects: 'unknown' }), true), 'dispatched-after-worker-error');
  assert.equal(runFaultOf(after(clean, 0, { terminalStopRequested: true }), true), 'dispatched-after-terminal-stop');
  assert.equal(runFaultOf(after(clean, 0, { verifierGroundingFailure: 'pass=true with missing/empty commandsRun' }), true), 'dispatched-after-broken-checker');
  for (const halted of ['worker error', 'terminal stop', 'broken checker', 'blocked worker whose check passed', 'repeated failure']) {
    const extra = after(returns[halted], returns[halted].results.length - 1);
    assert.match(String(runFaultOf(extra, true)), /^dispatched-after-/, halted);
  }
  assert.equal(runFaultOf(after(returns['blocked worker whose check passed'], 0), true), 'dispatched-after-failure-policy-halt');
  assert.equal(runFaultOf(after(returns['repeated failure'], 1), true), 'dispatched-after-repeated-failure');
  // A retry is made only of a clean execution whose check failed.
  const retried = structuredClone(returns['a retry that passed']); retried.results[0].priorAttempts[0].workerStatus = 'blocked';
  assert.equal(runFaultOf(retried, true), 'retry-not-retryable');
  const landed = structuredClone(returns['a retry that passed']); landed.results[0].deliveryRequired = true;
  assert.equal(runFaultOf(landed, true), 'retry-not-retryable', 'a ticket with a landing step is not retried');

  // The halt the return declares is the one its results require.
  const declared = (result, haltReason) => ({ ...structuredClone(result), haltReason });
  assert.equal(runFaultOf(declared(returns['repeated failure'], 'count-complete'), true), 'halt-reason-not-the-halt');
  assert.equal(runFaultOf(declared(returns['worker error'], 'token-burnout Q5: loop-spent 1 >= 80% of 2'), true), 'halt-reason-not-the-halt', 'a worker error comes before the budget');
  assert.equal(runFaultOf(declared(returns['broken checker'], 'token-burnout Q5: loop-spent 1 >= 80% of 2'), true), null, 'the budget comes before the checker; the gate is judged from its trace');
  assert.equal(runFaultOf(declared(clean, 'failure-policy halt at iter 2: x'), true), 'halt-reason-without-cause');
  const short = structuredClone(clean); short.results.pop();
  assert.equal(runFaultOf(short, true), 'count-complete-not-complete');
  assert.equal(runFaultOf({ ...structuredClone(clean), planShortfall: true }, true), 'count-complete-not-complete');
  assert.equal(runFaultOf({ ...structuredClone(short), haltReason: 'board-exhausted: plan had 1 iters < N=2', planShortfall: true, runIncomplete: false }, true), null, 'a plan shorter than the count');
  assert.equal(runFaultOf({ ...structuredClone(short), haltReason: 'board-exhausted: plan had 1 iters < N=2', planShortfall: true, runIncomplete: true }, true), 'halt-reason-without-cause');
  assert.equal(runFaultOf({ ...structuredClone(short), haltReason: 'board-exhausted: plan had 1 iters < N=2', planShortfall: false, runIncomplete: false }, true), 'halt-reason-without-cause');
  assert.equal(runFaultOf({ ...structuredClone(clean), results: null }, true), 'results-unreadable');
  // Two failures the return shows as different stop the loop only when the engine says it read them as one.
  assert.equal(runFaultOf(declared(returns['repeated failure the engine sees through spacing'], 'count-complete'), true), 'halt-not-acknowledged', 'the reason no longer needs acknowledging, the return still says it does');
  assert.equal(runFaultOf({ ...structuredClone(returns['repeated failure']), haltRequiresAcknowledgement: false }, true), 'halt-not-acknowledged');
  assert.equal(runFaultOf({ ...structuredClone(returns['terminal stop']), nextInvocationBlocked: false }, true), 'halt-not-acknowledged');

  // Every result the engine's rules send to fix-retest or recovery is in that queue, the queues hold nothing else, and they block the next run.
  const failedFirst = returns['one failed check, the other ticket runs'];
  assert.deepEqual([failedFirst.fixRetestQueue.length, failedFirst.recoveryQueue.length], [1, 1]);
  const edited = change => { const broken = structuredClone(failedFirst); change(broken); return runFaultOf(broken, true); };
  assert.equal(edited(r => { r.fixRetestQueue = []; }), 'fix-retest-queue-mismatch');
  assert.equal(edited(r => { r.results[0].needsFixRetest = false; r.fixRetestQueue = []; }), 'fix-retest-queue-mismatch');
  assert.equal(edited(r => { r.fixRetestQueue.push(structuredClone(r.results[1])); }), 'fix-retest-queue-mismatch');
  assert.equal(edited(r => { r.recoveryQueue = []; }), 'recovery-queue-mismatch');
  assert.equal(edited(r => { r.results[0].needsRecovery = false; r.recoveryQueue = []; }), 'recovery-queue-mismatch');
  assert.equal(edited(r => { r.nextInvocationBlocked = false; }), 'queue-not-blocking');
  // The mark on the result itself, with its queue entries edited to match it.
  assert.equal(edited(r => { for (const entry of [r.results[0], r.fixRetestQueue[0], r.recoveryQueue[0]]) entry.needsFixRetest = false; }), 'fix-retest-queue-mismatch');
  assert.equal(edited(r => { for (const entry of [r.results[0], r.fixRetestQueue[0], r.recoveryQueue[0]]) entry.needsRecovery = false; }), 'recovery-queue-mismatch');

  // Arguments frozen without standingBatch keep the earlier rule.
  assert.equal(runFaultOf(after(clean, 0, { terminalStopRequested: true }), false), null);
});

test('a standing batch is frozen with skip-dependents and its in-batch dependsOn; the account takes a skipped ticket as no call, and only one that depends on the failed ticket', async t => {
  const team = fixture(t), inputs = [inputFixture({ standing: true }), second({ standing: true })];
  const standing = await freezeRun({ inputs, run: RUN, teamRoot: team, standingBatch: true, dependsOn: [[], ['US-08']] });
  assert.equal(standing.errors, undefined, JSON.stringify(standing.errors));
  assert.equal(standing.args.failurePolicy, 'skip-dependents');
  assert.deepEqual(standing.args.plan.map(item => item.dependsOn), [undefined, ['US-08']]);
  assert.equal((await freezeRun({ inputs, run: RUN, teamRoot: team, standingBatch: true })).args.failurePolicy, 'skip-dependents', 'every standing batch skips dependents');
  assert.equal((await freezeRun({ inputs: [inputFixture(), second()], run: RUN, teamRoot: team, dependsOn: [[], ['US-08']] })).errors?.[0].code, 'INVALID_RUN', 'only a standing batch is frozen with dependsOn');
  assert.equal((await freezeRun({ inputs, run: RUN, teamRoot: team, standingBatch: true, dependsOn: [['US-09'], []] })).errors?.[0].code, 'ENGINE_REJECTED', 'a ticket depends only on one before it');
  let checks = 0;
  const failFirst = () => (++checks === 1 ? { pass: false, staticPass: false, e2ePass: true, summary: 'broken', commandsRun: [{ command: 'npm test', exitCode: 1 }], failures: ['x'] }
    : { pass: true, staticPass: true, e2ePass: true, summary: 'green', commandsRun: [{ command: 'npm test', exitCode: 0 }], failures: [] });
  const { result, calls } = await engine(team, standing.args, { budgetImpl: makeBudget({ total: 100_000_000 }), agentImpl: makeAgentImpl({ verifier: failFirst }) });
  assert.equal(types(calls).filter(type => type === 'sample-worker-exec').length, 1);
  assert.deepEqual(result.results.map(r => [r.ticket, r.workerStatus, r.skippedBecauseOf]), [['US-08', 'succeeded', undefined], ['US-09', 'skipped', ['US-08']]]);
  const account = accountRun({ args: standing.args, record: standing.record, result });
  assert.equal(account.status, 'accounted', JSON.stringify(account.findings));
  assert.deepEqual([account.calls, account.attempts], [{ tickets: 2, exec: 1, check: 1, guard: 1 }, [1, 0]]);
  assert.ok(account.blockers.includes('recovery-pending') && !account.blockers.includes('run-incomplete'), JSON.stringify(account.blockers));
  const unlinked = { ...standing.args, plan: standing.args.plan.map(({ dependsOn, ...item }) => item) };
  assert.deepEqual(accountRun({ args: unlinked, record: { ...standing.record, argsDigest: digest(unlinked) }, result }).findings, ['ARGS_NOT_THE_FROZEN_ARGS', 'SKIP_NOT_A_DEPENDENT'], 'a skip the frozen dependsOn does not explain');
});

test('a standing batch freezes a check-only ticket; the account counts its checker call and no exec call, only where the plan asked for it', async t => {
  const team = fixture(t), inputs = [inputFixture({ standing: true }), second({ standing: true })];
  const frozen = await freezeRun({ inputs, run: RUN, teamRoot: team, standingBatch: true, checkOnly: [true, false] });
  assert.equal(frozen.errors, undefined, JSON.stringify(frozen.errors));
  assert.deepEqual(frozen.args.plan.map(item => item.checkOnly), [true, undefined]);
  assert.equal((await freezeRun({ inputs: [inputFixture(), second()], run: RUN, teamRoot: team, checkOnly: [true, false] })).errors?.[0].code, 'INVALID_RUN', 'only a standing batch is frozen with checkOnly');
  assert.equal((await freezeRun({ inputs, run: RUN, teamRoot: team, standingBatch: true, checkOnly: [true] })).errors?.[0].code, 'INVALID_RUN', 'one flag per input');
  const { result, calls } = await engine(team, frozen.args, { budgetImpl: makeBudget({ total: 100_000_000 }), agentImpl: makeAgentImpl({}) });
  assert.deepEqual(types(calls), ['sample-worker-check', 'sample-worker-exec', 'sample-worker-check', 'sample-worker-guard']);
  const account = accountRun({ args: frozen.args, record: frozen.record, result });
  assert.equal(account.status, 'accounted', JSON.stringify(account.findings));
  assert.deepEqual([account.calls, account.attempts, account.blockers], [{ tickets: 2, exec: 1, check: 2, guard: 1 }, [1, 1], []]);
  // The status is the plan's to ask for: a return cannot claim it, or drop it, on its own.
  const asked = { ...frozen.args, plan: frozen.args.plan.map(({ checkOnly, ...item }) => item) };
  assert.deepEqual(accountRun({ args: asked, record: { ...frozen.record, argsDigest: digest(asked) }, result }).findings, ['ARGS_NOT_THE_FROZEN_ARGS', 'CHECK_ONLY_NOT_PLANNED'], 'the plan asked for a worker');
  const worked = { ...result, results: result.results.map((r, i) => (i ? r : { ...r, workerStatus: 'succeeded' })) };
  assert.deepEqual(accountRun({ args: frozen.args, record: frozen.record, result: worked }).findings, ['CHECK_ONLY_NOT_PLANNED'], 'the plan asked for the checker alone');
  const reported = { ...result, results: result.results.map((r, i) => (i ? r : { ...r, worker: { outcome: 'done' } })) };
  assert.deepEqual(accountRun({ args: frozen.args, record: frozen.record, result: reported }).findings, ['CHECK_ONLY_NOT_PLANNED'], 'a check-only record carries no worker report');
});

test('a missing Guardian fails closed: work that passed is still not continuable', async t => {
  const team = fixture(t), { args, record } = await freeze(team);
  const { result } = await engine(team, args, { agentImpl: makeAgentImpl({ guardian: () => { throw new Error('guardian unavailable'); } }) });
  assert.equal(result.allPassed, false); assert.equal(result.nextInvocationBlocked, true);
  const account = accountRun({ args, record, result });
  assert.equal(account.status, 'accounted'); assert.deepEqual(account.calls, { tickets: 2, exec: 2, check: 2, guard: 1 });
  assert.deepEqual(account.blockers, ['guardian-unavailable']);
});

test('a worker stop halts the run: the next ticket is never dispatched', async t => {
  const team = fixture(t), { args, record } = await freeze(team);
  const stop = () => ({ outcome: 'owner stop observed', progress: false, filesTouched: [], decisionsCount: 0, selfReportTokens: 10, blocked: false, terminalStop: true, notes: '' });
  const { result, calls } = await engine(team, args, { agentImpl: makeAgentImpl({ worker: stop }) });
  assert.equal(types(calls).filter(type => type === 'sample-worker-exec').length, 1);
  const account = accountRun({ args, record, result });
  assert.equal(account.status, 'accounted', JSON.stringify(account.findings)); assert.equal(account.calls.exec, 1);
  assert.ok(account.blockers.includes('run-incomplete'));
});

test('a return that does not match the frozen arguments is unaccounted', async t => {
  const team = fixture(t), { args, record } = await freeze(team), { result } = await engine(team, args);
  const mutations = [r => { r.runId = 'other-run'; }, r => { r.results.push(structuredClone(r.results[0])); },
    r => { r.results[1].ticket = 'US-99'; }, r => { r.results[0].agentType = 'sample-auditor'; },
    r => { r.mainSessionTodo.nextLifecycleNumberAfter += 1; }, r => { r.mainSessionTodo.lifecycleEntries.pop(); },
    r => { r.dispatchedCount = 1; }, r => { delete r.guardian; }];
  for (const mutate of mutations) {
    const changed = structuredClone(result); mutate(changed);
    assert.equal(accountRun({ args, record, result: changed }).status, 'unaccounted', mutate.toString());
  }
  const edited = structuredClone(args); edited.budgetCeilingTokens = 48000;
  assert.equal(accountRun({ args: edited, record, result }).status, 'unaccounted', 'arguments changed after the freeze');
  assert.equal(accountRun({ args, record, result: null }).status, 'unaccounted');
});

test('duplicate delivery of one return reconciles once: lifecycle entries and the counter are not doubled', async t => {
  const team = fixture(t), { args, record } = await freeze(team), { result } = await engine(team, args);
  write(team, 'agents/lifecycle.md', '# Lifecycle\n\n## [001] bootstrap — deployed\n\nNext NNN to assign: 002\n'); mkdirSync(join(team, 'messages'));
  write(team, 'result.json', JSON.stringify(result));
  const apply = () => spawnSync(process.execPath, [RECONCILE, join(team, 'result.json'), team], { encoding: 'utf8' });
  const first = apply(); assert.equal(first.status, 0, first.stdout + first.stderr);
  const once = readFileSync(join(team, 'agents/lifecycle.md'), 'utf8');
  const again = apply(); assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(readFileSync(join(team, 'agents/lifecycle.md'), 'utf8'), once);
  assert.equal(once.split('\n').filter(line => /^## \[\d+\]/.test(line)).length, 1 + accountRun({ args, record, result }).calls.tickets + 1, 'bootstrap, one entry per ticket, one Guardian entry');
  assert.match(once, /Next NNN to assign: 005/);
});

// Schema-v2 input selecting the pinned check method.
function methodInput(bundle) {
  const input = inputFixture();
  input.schemaVersion = 2; input.catalog = methodCatalog(bundle);
  input.policy = { ...input.policy, schemaVersion: 2, maxBriefChars: 20000, methodAllowlist: { exec: [], check: ['pstack-blast-radius'], guard: [] } };
  input.proposal = { ...input.proposal, checkMethodIds: ['pstack-blast-radius'], checkSelectionReason: 'Review downstream effects' };
  input.mandate.policyDigest = digest(input.policy);
  return input;
}
const ONE = { ...RUN, rounds: 1, budgetCeilingTokens: 23400, estimatedOutputTokens: 18000 };

test('an input selecting an approved method freezes with the loader-verified bundle; only the check brief carries the method', async t => {
  const team = fixture(t), bundle = loadMethods(), input = methodInput(bundle);
  const frozen = await freezeRun({ inputs: [input], run: ONE, teamRoot: team, methodBundle: bundle });
  assert.equal(frozen.errors, undefined, JSON.stringify(frozen.errors));
  const preview = compile(input, { methodBundle: bundle });
  assert.deepEqual(frozen.args.plan, [preview.enginePlanItem]);
  assert.equal(frozen.record.items[0].previewDigest, preview.manifest.digest);
  const withMethod = Object.entries(frozen.args.plan[0]).filter(([, value]) => typeof value === 'string' && value.includes('pstack-blast-radius')).map(([key]) => key);
  assert.equal(withMethod.length, 1, `fields naming the method: ${withMethod}`);
  assert.match(withMethod[0], /verif|check/i);
});

test('a method selection without a verified bundle, or with a serialized stand-in, emits no arguments', async t => {
  const team = fixture(t), bundle = loadMethods(), input = methodInput(bundle);
  for (const methodBundle of [undefined, {}, { catalog: methodCatalog(bundle) }]) {
    const refused = await freezeRun({ inputs: [input], run: ONE, teamRoot: team, methodBundle });
    assert.equal(refused.errors?.[0].code, 'METHOD_BUNDLE_REQUIRED', JSON.stringify(refused));
    assert.equal(refused.args, undefined);
  }
});

test('an engine run makes one attempt per ticket unless the run asks for the fresh-agent retry; every attempt is a call the accounting counts', async t => {
  const team = fixture(t);
  assert.equal((await freeze(team)).args.maxAttemptsPerTicket, 1);
  const { args, record } = await freeze(team, { maxAttemptsPerTicket: 2 });
  assert.equal(args.maxAttemptsPerTicket, 2); assert.equal(record.maxAttemptsPerTicket, 2);
  for (const value of [0, 4, '2']) assert.equal((await freeze(team, { maxAttemptsPerTicket: value })).errors?.[0].code, 'INVALID_RUN', String(value));
  let checks = 0;
  const failOnce = makeAgentImpl({ verifier: () => ++checks === 1
    ? { pass: false, staticPass: false, e2ePass: true, summary: 'one test fails', commandsRun: [{ command: 'npm test', exitCode: 1 }], failures: ['x'] }
    : { pass: true, staticPass: true, e2ePass: true, summary: 'all green', commandsRun: [{ command: 'npm test', exitCode: 0 }], failures: [] } });
  const { result, calls } = await engine(team, args, { agentImpl: failOnce });
  assert.deepEqual(types(calls), ['sample-worker-exec', 'sample-worker-check', 'sample-worker-exec', 'sample-worker-check', 'sample-worker-exec', 'sample-worker-check', 'sample-worker-guard']);
  const account = accountRun({ args, record, result });
  assert.equal(account.status, 'accounted', JSON.stringify(account.findings));
  assert.deepEqual(account.calls, { tickets: 2, exec: 3, check: 3, guard: 1 }); assert.deepEqual(account.attempts, [2, 1]);
  const old = structuredClone(result); for (const r of old.results) { delete r.verifierDispatched; r.estimates = { worker: {}, verifier: {} }; }
  assert.deepEqual(accountRun({ args, record, result: old }), account, 'a return from an engine without verifierDispatched is accounted as it was');
  assert.equal(accountRun({ args, record, result: { ...result, maxAttemptsPerTicket: 3 } }).status, 'unaccounted', 'a run with another attempt cap than the frozen one');
  const over = structuredClone(result); over.results[1].attempts = 3;
  assert.equal(accountRun({ args, record, result: over }).status, 'unaccounted', 'more attempts than the cap');
});
