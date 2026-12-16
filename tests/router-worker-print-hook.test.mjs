// The PM is the team's persistent main session: a large Bash or Read result stays in its context for the whole session.
// A PostToolUse hook tells it, after such a result, how to keep the next one small. It never blocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { PRINT_HOOK, printNote, hasPrintHook, withPrintHook, withoutPrintHook } from '../src/router-worker/print-hook.mjs';

const HOOK = fileURLToPath(new URL('../scripts/hooks/pm-large-output.mjs', import.meta.url));
const call = (tool, size, extra = {}) => ({ hook_event_name: 'PostToolUse', tool_name: tool, tool_input: {}, tool_response: { stdout: 'x'.repeat(size) }, ...extra });

test('a large Bash or Read result in the main session gets a note naming the tool, the size and the fix', () => {
  const bash = printNote(call('Bash', 20000));
  assert.match(bash, /Bash/); assert.match(bash, new RegExp(String(JSON.stringify(call('Bash', 20000).tool_response).length)));
  assert.match(bash, /head/); assert.match(bash, /worker/); assert.match(bash, /file/);
  const read = printNote(call('Read', 50000));
  assert.match(read, /Read/); assert.match(read, /offset and limit/); assert.match(read, /path and a summary/);
});

test('no note for a subagent\'s call, a result within the limit, another tool, or no result', () => {
  assert.equal(printNote(call('Bash', 20000, { agent_type: 'demo-worker-exec' })), null, 'a worker is not the PM');
  assert.equal(printNote(call('Bash', 9000)), null);
  assert.equal(printNote(call('Read', 30000)), null, 'Read has the larger limit');
  assert.equal(printNote(call('Grep', 90000)), null);
  assert.equal(printNote({ tool_name: 'Bash' }), null);
});

const runHook = input => spawnSync('sh', ['-c', `node "${HOOK}"`], { input, encoding: 'utf8', env: { PATH: process.env.PATH } });

test('the hook, run as the runtime runs it, prints the note as PostToolUse context, is silent otherwise and always exits 0', () => {
  const run = runHook(JSON.stringify(call('Bash', 20000)));
  assert.equal(run.status, 0);
  assert.deepEqual(JSON.parse(run.stdout), { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: printNote(call('Bash', 20000)) } });
  for (const input of [JSON.stringify(call('Bash', 10)), JSON.stringify(call('Bash', 20000, { agent_type: 'demo-worker-check' })), 'not json', '', 'null'])
    assert.deepEqual([runHook(input).status, runHook(input).stdout], [0, ''], input);
});

test('the large-output hook is registered under PostToolUse for Bash and Read, replaces an old registration and leaves the team\'s other hooks', () => {
  const path = '/kit/scripts/hooks/pm-large-output.mjs', ours = { matcher: 'Bash|Read', hooks: [{ type: 'command', command: `node "${path}"` }] }, other = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo audit' }] };
  assert.equal(PRINT_HOOK, 'scripts/hooks/pm-large-output.mjs');
  const settings = { model: 'x', hooks: { PostToolUse: [{ matcher: 'Bash|Read', hooks: [{ type: 'command', command: 'node "/old/kit/scripts/hooks/pm-large-output.mjs"' }, other.hooks[0]] }], Stop: [other] } };
  assert.equal(hasPrintHook(settings, path), false);
  const added = withPrintHook(settings, path);
  assert.deepEqual(added.hooks, { PostToolUse: [{ matcher: 'Bash|Read', hooks: [other.hooks[0]] }, ours], Stop: [other] });
  assert.equal(hasPrintHook(added, path), true); assert.deepEqual(withPrintHook(added, path), added, 'not doubled');
  assert.deepEqual(withoutPrintHook(added), { model: 'x', hooks: { PostToolUse: [{ matcher: 'Bash|Read', hooks: [other.hooks[0]] }], Stop: [other] } });
  assert.deepEqual(withoutPrintHook(withPrintHook({ model: 'x' }, path)), { model: 'x' });
  const plain = { model: 'x' }; assert.equal(withoutPrintHook(plain), plain, 'nothing to remove: the settings are returned as they are');
});
