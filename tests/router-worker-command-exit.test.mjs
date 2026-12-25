// The exit code of each shell command a team worker runs, recorded by a PostToolUse and PostToolUseFailure hook beside the
// write-boundary log, paired at the close with the checker's approved runs, and reported at the settlement. Nothing is held on it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { exitEntry, checkExitsOf, exitNotes } from '../src/router-worker/command-exit.mjs';
import { EXIT_HOOK, hasExitHook, withExitHook, withoutExitHook } from '../src/router-worker/exit-hook.mjs';
import { digest } from '../src/loop/contracts.mjs';

const HOOK = fileURLToPath(new URL('../scripts/hooks/rw-command-exit.mjs', import.meta.url));
const boundary = { schemaVersion: 1, state: 'batch', productRoot: '/p', wrappers: { 'demo-check': { duty: 'check', writePaths: [], commands: ['npm test'] }, 'demo-exec': { duty: 'exec', writePaths: ['src/**'], commands: ['npm test'] } } };
const ran = (event, extra = {}) => ({ session_id: 's', cwd: '/p', hook_event_name: event, tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'toolu_01', agent_type: 'demo-check', agent_id: 'agent-1', duration_ms: 12, ...(event === 'PostToolUse' ? { tool_response: { stdout: 'ok', stderr: '', interrupted: false } } : {}), ...extra });
const entry = input => exitEntry({ input, boundary, at: 'now' });
const line = (exit, extra = {}) => ({ at: 'now', tool: 'Bash', agentType: 'demo-check', agentId: 'agent-1', event: 'exit', toolUseId: 'toolu_01', exit, ...extra });

test('a worker\'s shell command is recorded with its exit: 0 after success, N from the first line "Exit code N", null when there is none', () => {
  assert.deepEqual(entry(ran('PostToolUse')), line(0));
  for (const [response, why] of [[{ stdout: '', backgroundTaskId: 'b1' }, 'moved to the background: it has not ended'],
    [{ stdout: '', returnCodeInterpretation: 'No matches found' }, 'the runtime read its return code as no error'], [null, 'no result'], [undefined, 'no result']])
    assert.deepEqual(entry(ran('PostToolUse', { tool_response: response })), line(null), why);
  assert.deepEqual(entry(ran('PostToolUseFailure', { error: 'Exit code 1\n1 test failed', is_interrupt: false })), line(1));
  assert.deepEqual(entry(ran('PostToolUseFailure', { error: 'Exit code 137' })), line(137));
  assert.deepEqual(entry(ran('PostToolUse', { tool_response: 'Exit code 2\nfailed' })), line(2), 'a failed call the runtime reports through PostToolUse is not a success');
  assert.deepEqual(entry(ran('PostToolUse', { tool_response: 'could not start' })), line(null));
  assert.deepEqual(entry(ran('PostToolUseFailure', { error: 'spawn /bin/sh ENOENT' })), line(null), 'the shell could not start: not recorded');
  assert.deepEqual(entry(ran('PostToolUseFailure', { error: 'output\nExit code 1' })), line(null), 'only the first line names the exit');
  assert.deepEqual(entry(ran('PostToolUse', { tool_response: { stdout: '', interrupted: true } })), line(null, { interrupted: true }), 'interrupted, in a call the runtime does not report as failed');
  assert.deepEqual(entry(ran('PostToolUseFailure', { error: 'Exit code 2\n', is_interrupt: true })), line(null, { interrupted: true }), 'an interrupted call has no exit');
  assert.deepEqual(entry(ran('PostToolUse', { agent_id: undefined })), (({ agentId: _id, ...rest }) => rest)(line(0)), 'the agent id when the input has one');
});

test('no line for a call that is not a worker\'s shell command, or for an input that cannot be read', () => {
  assert.equal(entry(ran('PostToolUse', { tool_name: 'Write' })), null, 'not Bash');
  assert.equal(entry(ran('PostToolUse', { agent_type: 'demo-architect' })), null, 'an agent the boundary does not name');
  assert.equal(entry(ran('PostToolUse', { agent_type: undefined })), null, 'the main session');
  assert.equal(entry(ran('PreToolUse')), null, 'another event');
  assert.equal(exitEntry({ input: ran('PostToolUse'), boundary: { ...boundary, wrappers: { 'demo-check': { duty: 'check', writePaths: [] } } }, at: 'now' }), null, 'a wrapper whose shell is not judged');
  for (const input of [null, 7, 'x', [], {}, ran('PostToolUse', { tool_use_id: undefined }), ran('PostToolUse', { tool_use_id: 5 })])
    assert.equal(entry(input), null, JSON.stringify(input));
  assert.deepEqual(entry(ran('PostToolUseFailure', { error: 42 })), line(null), 'an error that is not text names no exit');
});

function project(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rw-command-exit-'))); t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.claude'));
  const { digest: _d, ...body } = { ...boundary, productRoot: dir };
  writeFileSync(join(dir, '.claude/rw-write-boundary.json'), JSON.stringify({ ...body, digest: digest(body) }));
  return dir;
}
const runHook = (dir, input) => spawnSync('sh', ['-c', `node "${HOOK}"`], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: dir } });
const logged = dir => existsSync(join(dir, '.claude/rw-write-boundary.log.jsonl')) ? readFileSync(join(dir, '.claude/rw-write-boundary.log.jsonl'), 'utf8').split('\n').filter(Boolean).map(text => JSON.parse(text)) : [];

test('the hook, run as the runtime runs it, appends the exit line, prints nothing and always exits 0', t => {
  const dir = project(t);
  for (const input of [ran('PostToolUse'), ran('PostToolUseFailure', { tool_use_id: 'toolu_02', error: 'Exit code 3\nfailed' }), ran('PostToolUse', { agent_type: 'demo-architect' }), 'not json', '']) {
    const run = runHook(dir, input);
    assert.deepEqual([run.status, run.stdout], [0, ''], JSON.stringify(input));
  }
  assert.deepEqual(logged(dir).map(({ at, ...rest }) => (assert.match(at, /^\d{4}-\d\d-\d\dT/), rest)), [
    { tool: 'Bash', agentType: 'demo-check', agentId: 'agent-1', event: 'exit', toolUseId: 'toolu_01', exit: 0 },
    { tool: 'Bash', agentType: 'demo-check', agentId: 'agent-1', event: 'exit', toolUseId: 'toolu_02', exit: 3 }]);
  assert.ok(!readFileSync(join(dir, '.claude/rw-write-boundary.log.jsonl'), 'utf8').includes('npm test'), 'no command text in the line');
  const gone = runHook(join(dir, 'missing'), ran('PostToolUse'));
  assert.deepEqual([gone.status, gone.stdout], [0, ''], 'a project it cannot write to changes nothing');
});

test('the checker\'s approved runs are paired with their exits by tool call id and name their agent; a run with none recorded is null, and an earlier kit\'s batch is all null', () => {
  const run = (agentId, exit) => ({ agentId, exit });
  const runs = [{ command: 'npm test', toolUseId: 'a', agentId: 'k1' }, { command: 'npm run lint', toolUseId: 'b', agentId: 'k1' }, { command: 'npm test', toolUseId: 'c', agentId: 'k2' }, { command: 'npm test' }];
  const exits = [{ toolUseId: 'c', exit: 1 }, { toolUseId: 'a', exit: 0 }, { toolUseId: 'x', exit: 2 }, { toolUseId: 'b', exit: null, interrupted: true }];
  assert.deepEqual(checkExitsOf({ commands: ['npm test', 'npm run lint'], runs, exits, recorded: true }),
    [{ command: 'npm test', runs: [run('k1', 0), run('k2', 1), run(null, null)] }, { command: 'npm run lint', runs: [run('k1', null)] }]);
  assert.deepEqual(checkExitsOf({ commands: ['npm test', 'npm run lint'], runs, exits, recorded: false }),
    [{ command: 'npm test', runs: [run('k1', null), run('k2', null), run(null, null)] }, { command: 'npm run lint', runs: [run('k1', null)] }], 'not recorded, never missing');
  assert.deepEqual(checkExitsOf({ commands: ['npm test'], runs: [{ command: 'npm test', toolUseId: 'a' }], exits: [{ toolUseId: 'a', exit: 'one' }], recorded: true }), [{ command: 'npm test', runs: [run(null, null)] }], 'an exit that is not an integer is not recorded');
});

test('the settlement notes a passed ticket whose own last checker call last ran one of its commands with an exit other than 0', () => {
  const batch = { verificationCommands: ['npm test', 'npm run lint'], tickets: [{ id: 'US-01' }, { id: 'US-02', verificationCommands: ['npm test'] }, { id: 'US-03' }] };
  const after = commands => ({ tickets: [{ id: 'US-01', status: 'passed' }, { id: 'US-02', status: 'passed' }, { id: 'US-03', status: 'not-passed' }], checkExits: { commands } });
  const calls = [{ ticket: 'US-01', duty: 'exec', agentId: 'e1' }, { ticket: 'US-01', duty: 'check', agentId: 'k1a' }, { ticket: 'US-01', duty: 'check', agentId: 'k1' }, { ticket: 'US-02', duty: 'check', agentId: 'k2' }, { ticket: 'US-03', duty: 'check', agentId: 'k3' }, { ticket: null, duty: 'guard', agentId: 'g' }];
  const run = (agentId, exit) => ({ agentId, exit }), bare = notes => notes.map(({ note: _note, ...rest }) => rest);
  const notes = exitNotes({ batch, calls, after: after([{ command: 'npm test', runs: [run('k1a', 1), run('k1', 0), run('k2', 0), run('k2', 2), run('k2', null), run('k3', 1), run(null, 1)] }, { command: 'npm run lint', runs: [run('k1', 3), run('k2', 4)] }]) });
  assert.deepEqual(bare(notes), [{ ticket: 'US-01', command: 'npm run lint', lastExit: 3 }, { ticket: 'US-02', command: 'npm test', lastExit: 2 }],
    'an earlier checker call, another ticket\'s run, a run of no known agent, a command the ticket does not verify with and a ticket that did not pass are no note');
  assert.match(notes[0].note, /nothing is held/);
  assert.deepEqual(exitNotes({ batch, calls, after: after([{ command: 'npm test', runs: [run('k1', 0), run('k2', 1), run('k2', 0)] }, { command: 'npm run lint', runs: [run('k1', null)] }]) }), [], 'the last recorded exit was 0; none recorded is no note');
  assert.deepEqual(bare(exitNotes({ batch, calls, after: after([{ command: 'npm test', runs: [run('k1', 2), run('k2', 0)] }]) })), [{ ticket: 'US-01', command: 'npm test', lastExit: 2 }], 'another ticket\'s later pass of the command does not hide it');
  assert.deepEqual(exitNotes({ batch, calls, after: after([{ command: 'npm test' }]) }), [], 'a command entry without runs is no note');
  assert.deepEqual(exitNotes({ batch, calls: [], after: after([{ command: 'npm test', runs: [run('k1', 1)] }]) }), [], 'no metered checker call for the ticket: not recorded');
  assert.equal(exitNotes({ batch, calls, after: { tickets: [] } }), null, 'a close record without exits: not recorded');
});

test('the command-exit hook is registered under PostToolUse and PostToolUseFailure for Bash, replaces an old registration and leaves the team\'s other hooks', () => {
  const path = '/kit/scripts/hooks/rw-command-exit.mjs', ours = { matcher: 'Bash', hooks: [{ type: 'command', command: `node "${path}"` }] }, other = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo audit' }] };
  assert.equal(EXIT_HOOK, 'scripts/hooks/rw-command-exit.mjs');
  const settings = { model: 'x', hooks: { PostToolUse: [other], Stop: [other], PostToolUseFailure: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "/old/kit/scripts/hooks/rw-command-exit.mjs"' }, other.hooks[0]] }] } };
  assert.equal(hasExitHook(settings, path), false);
  const added = withExitHook(settings, path);
  assert.deepEqual(added.hooks, { PostToolUse: [other, ours], Stop: [other], PostToolUseFailure: [other, ours] });
  assert.equal(hasExitHook(added, path), true); assert.deepEqual(withExitHook(added, path), added, 'not doubled');
  assert.equal(hasExitHook({ hooks: { PostToolUse: [ours] } }, path), false, 'both events are needed');
  assert.deepEqual(withoutExitHook(added), { model: 'x', hooks: { PostToolUse: [other], Stop: [other], PostToolUseFailure: [other] } });
  assert.deepEqual(withoutExitHook(withExitHook({ model: 'x' }, path)), { model: 'x' });
  const plain = { model: 'x' }; assert.equal(withoutExitHook(plain), plain, 'nothing to remove: the settings are returned as they are');
});
