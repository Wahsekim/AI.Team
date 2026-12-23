// ADR 0010, amendment of 2026-12-01: a setup ticket runs one-off commands the owner confirmed at an interactive terminal for
// one batch only; it is verified as any ticket, and reviewed by Security on every path it changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readBoundary, decideCall } from '../src/router-worker/write-boundary.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { proposeSetup, confirmSetup } from '../src/router-worker/setup.mjs';
import { live, ticket, batchOf, refusal, runBatch, edits } from './fixtures/router-worker/review.mjs';

const [EXEC, CHECK, GUARD] = ['exec', 'check', 'guard'].map(duty => `tag-list-fixture-worker-${duty}`);
const taskData = brief => JSON.parse(brief.split('\n').find(line => line.startsWith('{"assignmentId"')));
const GENERATE = 'npx --yes create-fixture-app@1.0.0 web', ADD = 'npm install --save left-pad@1.3.0';
const setupTicket = (commands = [GENERATE, ADD]) => ticket('T-SETUP', ['web/**', 'package.json'], { expectedPaths: ['package.json'], setupCommands: commands });
const confirmed = (f, commands, extra = {}) => { const proposal = proposeSetup({ ...f.common, commands }); assert.equal(proposal.errors, undefined, JSON.stringify(proposal.errors)); return confirmSetup({ ...f.common, commands, confirm: proposal.digest, atTerminal: true, ...extra }); };

test('a setup ticket opens no batch until the owner confirmed exactly its commands at a terminal', async t => {
  const f = live(t);
  const unconfirmed = refusal(await f.before(batchOf(setupTicket())));
  assert.equal(unconfirmed.code, 'SETUP_NOT_CONFIRMED');
  assert.match(unconfirmed.reason, /team-mode\.mjs setup <SETUP\.json> --instance <instance-root>/);
  assert.match(refusal(confirmSetup({ ...f.common, commands: [GENERATE, ADD], confirm: proposeSetup({ ...f.common, commands: [GENERATE, ADD] }).digest, atTerminal: false })).reason, /typed at an interactive terminal|types their code at an interactive terminal/);
  assert.match(refusal(confirmSetup({ ...f.common, commands: [GENERATE, ADD], confirm: 'sha256:' + '0'.repeat(64), atTerminal: true })).reason, /code does not confirm/);
  assert.equal(confirmed(f, [GENERATE]).errors, undefined);
  assert.equal(refusal(await f.before(batchOf(setupTicket()))).code, 'SETUP_NOT_CONFIRMED', 'a confirmation of other commands does not count');
  assert.match(refusal(proposeSetup({ ...f.common, commands: ['rm  -rf /'] })).reason, /single spaces/);
  const file = join(f.base, 'SETUP.json'); writeFileSync(file, JSON.stringify({ commands: [GENERATE, ADD] }));
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/team-mode.mjs'), 'setup', file, '--instance', f.root], { encoding: 'utf8', input: '' });
  assert.equal(cli.status, 2, cli.stderr); assert.match(cli.stderr, /Nothing was changed\. This is confirmed by a person/);
  assert.equal(f.ledger().match(/SETUP COMMANDS CONFIRMED/g).length, 1, 'only the confirmation of the other commands is in the ledger');
});

test('a confirmed setup ticket: the exec worker alone may run its commands, the record and the ledger name them, and the confirmation is used up', async t => {
  const f = live(t);
  const yes = confirmed(f, [ADD, GENERATE]);
  assert.match(f.ledger(), new RegExp(`SETUP COMMANDS CONFIRMED: 2 command\\(s\\).*proposal ${yes.proposal} was confirmed by its code, typed at an interactive terminal; commands ${yes.commandsDigest}\\.`));
  const open = await f.before(batchOf(setupTicket(), ticket('T-2', ['src/app.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual([open.tickets[0].setupCommands, open.setup], [[GENERATE, ADD], { proposal: yes.proposal, commandsDigest: yes.commandsDigest, tickets: ['T-SETUP'] }]);
  assert.ok(open.tickets[0].declared.includes('setup'), 'a setup ticket is reviewed by Security on every path it changed');
  assert.match(f.ledger(), new RegExp(`BATCH ${open.runId} RUNS SETUP COMMANDS for T-SETUP \\(${GENERATE} \\| ${ADD.replace(/[.]/g, '\\.')}\\); confirmed by the owner for this batch only, proposal ${yes.proposal}\\.`));
  const shell = (agent, command) => decideCall({ boundary: readBoundary(f.root), input: { tool_name: 'Bash', agent_type: agent, cwd: f.root, tool_input: { command: `cd "${f.product}" && ${command}` } } }).decision;
  for (const command of [GENERATE, ADD]) assert.deepEqual([EXEC, CHECK, GUARD].map(agent => shell(agent, command)), ['approve', 'deny', 'deny'], command);
  assert.equal(shell(EXEC, 'npm install --save left-pad@1.3.1'), 'deny');
  const [first, second] = open.args.plan;
  assert.deepEqual([taskData(first.brief).setupCommands, taskData(second.brief).setupCommands], [[GENERATE, ADD], []]);
  assert.ok(taskData(first.brief).runAs.includes(`cd "${f.product}" && ${GENERATE}`));
  assert.ok(!first.verifierBrief.includes(GENERATE), 'the checker is not given the setup commands');
  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(refusal(await f.before(batchOf(setupTicket()))).code, 'SETUP_NOT_CONFIRMED', 'the confirmation covered one batch');
});

test('a setup ticket is verified like any ticket and flagged for Security on each path it changed', async t => {
  const f = live(t);
  confirmed(f, [GENERATE]);
  const { after } = await runBatch(f, [setupTicket([GENERATE])], edits(['web/index.js', 'package.json']));
  assert.deepEqual(after.reviews?.security?.tickets, ['T-SETUP']);
  const flagged = after.tickets[0].review.because.filter(entry => entry.reviewer === 'security' && entry.declared).map(entry => [entry.declared, entry.path]);
  assert.deepEqual(flagged, [['setup', 'package.json'], ['setup', 'web/index.js']]);
});

test('a confirmation line counts only with the digest of the proposal its commands make; a setup command belongs to one ticket', async t => {
  const f = live(t);
  const yes = confirmed(f, [GENERATE, ADD]), line = f.ledger().split('\n').find(text => text.includes('SETUP COMMANDS CONFIRMED'));
  const open = await f.before(batchOf(setupTicket()));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors)); assert.equal(abortBatch(f.common).errors, undefined);
  // A line written by hand with the right commands digest and another proposal's digest confirms nothing.
  appendFileSync(join(f.root, 'pm-decisions.md'), line.replace(yes.proposal, 'sha256:' + '1'.repeat(64)) + '\n');
  assert.equal(refusal(await f.before(batchOf(setupTicket()))).code, 'SETUP_NOT_CONFIRMED', 'a forged line must also forge the proposal digest');
  // One confirmed command handed to two tickets is refused, though the confirmation covers it.
  confirmed(f, [GENERATE]);
  const shared = refusal(await f.before(batchOf(setupTicket([GENERATE]), ticket('T-2', ['src/app.js'], { setupCommands: [GENERATE] }))));
  assert.match(shared.reason, /Ticket T-2: the setup command npx --yes create-fixture-app@1\.0\.0 web is another ticket's setup command too; give each setup command to one ticket/);
});
