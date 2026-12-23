// The read-only search of a standing batch's exec and check workers (write-boundary.md, "The search"): a kit script that
// reads only what Git shows and no secret-looking file, which the write-boundary hook approves in one strict form, and
// which never counts as verification evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { decideCall, logEntry } from '../src/router-worker/write-boundary.mjs';
import { isSearch, IS_SEARCH } from '../src/router-worker/search.mjs';
import { checkExitsOf } from '../src/router-worker/command-exit.mjs';
import { runWorkflow, makeAgentImpl } from '../scripts/lib/workflow-harness.mjs';

const SEARCH = fileURLToPath(new URL('../scripts/rw-search.mjs', import.meta.url));
const ENGINE = fileURLToPath(new URL('../.claude/workflows/run-n-rounds.js', import.meta.url));

function repo(t, files, { ignore = '' } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rw-search-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  git('init', '-q');
  if (ignore) writeFileSync(join(root, '.gitignore'), ignore);
  for (const [path, body] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), body); }
  return { root, git };
}
const search = (root, ...args) => { const ran = spawnSync(process.execPath, [SEARCH, ...args], { cwd: root, encoding: 'utf8' }); return { exit: ran.status, out: ran.stdout, err: ran.stderr, lines: ran.stdout.split('\n').filter(Boolean) }; };

test('grep prints path:line:text over what Git shows, and files prints paths; no match is one plain line and exit 0', t => {
  const { root } = repo(t, { 'src/a.js': 'const alpha = 1;\nconst beta = 2;\n', 'src/b.js': 'ALPHA\n', 'docs/x.md': 'alpha in docs\n' });
  assert.deepEqual(search(root, 'grep', 'alpha').lines, ['docs/x.md:1:alpha in docs', 'src/a.js:1:const alpha = 1;']);
  assert.deepEqual(search(root, 'grep', '-i', 'alpha', 'src').lines, ['src/a.js:1:const alpha = 1;', 'src/b.js:1:ALPHA']);
  assert.deepEqual(search(root, 'grep', '-l', '-i', 'alpha', 'src/*.js').lines, ['src/a.js', 'src/b.js']);
  assert.deepEqual(search(root, 'grep', '-F', 'a = 1;').lines, ['src/a.js:1:const alpha = 1;']);
  assert.deepEqual(search(root, 'grep', 'b.ta', 'src/a.js').lines, ['src/a.js:2:const beta = 2;']);
  assert.deepEqual(search(root, 'files').lines, ['docs/x.md', 'src/a.js', 'src/b.js']);
  assert.deepEqual(search(root, 'files', '**/*.md').lines, ['docs/x.md']);
  const none = search(root, 'grep', 'gamma');
  assert.deepEqual([none.exit, none.lines.length], [0, 1]);
  assert.match(none.out, /no match/i);
  assert.deepEqual(search(root, 'files', '*.py').exit, 0);
});

test('an ignored file, a secret-looking file Git tracks, a link to one, a link out of the product, a binary and a large file are never read', t => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'rw-outside-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'far.txt'), 'needle far away\n');
  const { root, git } = repo(t, { 'src/a.js': 'needle\n', 'local.secret.txt': 'needle ignored\n', '.env': 'needle=tracked by mistake\n', '.env.local': 'needle\n',
    '.env.example': 'needle example\n', 'keys/site.pem': 'needle\n', 'keys/id_rsa.pub': 'needle\n', '.npmrc': 'needle\n', 'blob.bin': Buffer.from('needle\0binary'),
    'big.txt': `needle\n${'x'.repeat(1024 * 1024)}` }, { ignore: 'local.secret.txt\n' });
  symlinkSync(join(outside, 'far.txt'), join(root, 'link.txt'));
  symlinkSync(join(root, '.env'), join(root, 'config.txt'));
  git('add', '-A'); git('add', '-f', '.env');
  assert.deepEqual(search(root, 'grep', '-l', 'needle').lines, ['.env.example', 'src/a.js']);
  assert.deepEqual(search(root, 'files').lines, ['.env.example', '.gitignore', 'big.txt', 'blob.bin', 'config.txt', 'link.txt', 'src/a.js'], 'a name is listed; only grep reads');
});

test('a link is read only when its target is itself a file the search may read', t => {
  const { root, git } = repo(t, { 'src/a.js': 'needle\n', 'local-settings.txt': 'needle ignored\n' }, { ignore: 'local-settings.txt\n' });
  symlinkSync(join(root, 'local-settings.txt'), join(root, 'settings-link.txt'));
  symlinkSync(join(root, '.git', 'config'), join(root, 'git-link.txt'));
  symlinkSync(join(root, 'src', 'a.js'), join(root, 'a-link.js'));
  git('add', '-A');
  assert.deepEqual(search(root, 'grep', '-l', 'needle').lines, ['a-link.js', 'src/a.js']);
  assert.deepEqual(search(root, 'grep', '-l', 'repositoryformatversion').lines, ['No match.']);
});

test('more results than the cap are cut, with one last line that says how many were not shown', t => {
  const { root } = repo(t, { 'many.txt': Array.from({ length: 250 }, (_, i) => `hit ${i} ${'y'.repeat(400)}`).join('\n'), ...Object.fromEntries(Array.from({ length: 510 }, (_, i) => [`f/${String(i).padStart(3, '0')}.txt`, 'z\n'])) });
  const grep = search(root, 'grep', 'hit');
  assert.equal(grep.lines.length, 201);
  assert.ok(grep.lines.slice(0, 200).every(line => line.length <= 300));
  assert.match(grep.lines.at(-1), /50 more .*not shown.*narrow/i);
  const files = search(root, 'files', 'f/*');
  assert.equal(files.lines.length, 501);
  assert.match(files.lines.at(-1), /10 more .*not shown.*narrow/i);
});

test('a usage error exits 2: an invalid pattern, a path out of the product, an unknown form or flag', t => {
  const { root } = repo(t, { 'a.txt': 'a\n' });
  for (const args of [['grep', '('], ['grep', 'a', '../x'], ['grep', 'a', '/etc'], ['grep', 'a', 'src/../../x'], ['files', '../*'], ['grep'], ['find', 'a'], [], ['grep', '-x', 'a']])
    assert.equal(search(root, ...args).exit, 2, JSON.stringify(args));
});

const ROOT = '/p', SCRIPT = '/kit/scripts/rw-search.mjs', RUN = `node "${SCRIPT}"`;
const batch = { schemaVersion: 1, state: 'batch', productRoot: ROOT, wrappers: { 'w-check': { duty: 'check', writePaths: [], commands: ['npm test'] }, 'w-exec': { duty: 'exec', writePaths: ['src/**'], commands: ['npm test'] },
  'w-guard': { duty: 'guard', writePaths: [], commands: [] }, 'w-review': { duty: 'review', writePaths: [], commands: [] } } };
const asked = (command, { agent = 'w-check', cwd = '/t', boundary = batch, sandbox, searchScript = SCRIPT } = {}) =>
  decideCall({ input: { tool_name: 'Bash', agent_type: agent, cwd, tool_input: { command, ...(sandbox === undefined ? {} : { dangerouslyDisableSandbox: sandbox }) } }, boundary, searchScript }).decision;

test('the hook approves the search for an exec or check worker in a batch, in the accepted forms only', () => {
  for (const command of [`cd "${ROOT}" && ${RUN} grep 'TODO'`, `cd ${ROOT} && ${RUN} grep -i -l -F 'a b' 'src/**/*.js' docs`, `cd "${ROOT}" && ${RUN} files`, `cd "${ROOT}" && ${RUN} files '**/*.md'`, `  cd "${ROOT}" && ${RUN} grep '' \n`])
    assert.equal(asked(command), 'approve', command);
  assert.equal(asked(`${RUN} grep 'x'`, { cwd: ROOT }), 'approve', 'from the product root, with no cd');
  assert.equal(asked(`cd "${ROOT}" && ${RUN} files`, { agent: 'w-exec' }), 'approve');
  assert.equal(asked(`cd "${ROOT}" && ${RUN} files`, { sandbox: false }), 'approve');
  assert.equal(asked(`cd "${ROOT}" && ${RUN} grep 'a=b' k=v`), 'approve', 'an = inside a word is plain text');
});

test('the hook refuses any other text, another script, a reviewer or the Guardian, no open batch, or a call outside the sandbox', () => {
  const run = rest => `cd "${ROOT}" && ${RUN} ${rest}`;
  for (const command of [run(`grep 'a'; rm -rf src`), run(`grep 'a' && rm x`), run(`grep "$(id)"`), run('grep $(id)'), run('grep `id`'), run(`grep "a"`), run(`grep 'a' > out.txt`),
    run(`grep 'a'\nrm x`), run(`grep 'a' | sh`), run(`grep 'it'\\''s'`), run(`grep 'a\tb'`), run(`grep a\\ b`), run(`grep 'a' &`), run('files ~'), run('grep * '), run('grep =node'), run('files =ls'), run(`look 'a'`), run(''),
    `cd "${ROOT}" && node "/elsewhere/scripts/rw-search.mjs" files`, `cd "${ROOT}" && node ${SCRIPT} files`, `cd "/other" && ${RUN} files`, `${RUN} files`, `cd "${ROOT}"; ${RUN} files`, `grep -r a .`, 'find . -name x'])
    assert.equal(asked(command), 'deny', JSON.stringify(command));
  assert.equal(asked(run('files'), { sandbox: true }), 'deny', 'outside the sandbox');
  assert.equal(asked(run('files'), { agent: 'w-review' }), 'deny', 'a reviewer runs no shell command');
  assert.equal(asked(run('files'), { agent: 'w-guard' }), 'deny', 'the Guardian reads');
  const closed = { ...batch, state: 'closed', wrappers: Object.fromEntries(Object.entries(batch.wrappers).map(([name, entry]) => [name, { ...entry, commands: [] }])) };
  assert.equal(asked(run('files'), { boundary: closed }), 'deny', 'no batch open');
  assert.equal(asked(run('files'), { boundary: { ...batch, state: 'review' } }), 'deny', 'a batch in review');
  assert.equal(asked(run('files'), { searchScript: null }), 'deny', 'a hook that names no search script');
});

test('a worker refused in a batch is told the search command in the same denial', () => {
  const reason = decideCall({ input: { tool_name: 'Bash', agent_type: 'w-check', cwd: '/t', tool_input: { command: 'grep -r a .' } }, boundary: batch, searchScript: SCRIPT }).reason;
  assert.ok(reason.includes(`cd "${ROOT}" && ${RUN} grep '<pattern>'`), reason);
  assert.ok(reason.includes(`${RUN} files`), reason);
});

test('a search is never verification evidence: not logged as a checker run, its exit never paired, and the engine does not count it', async () => {
  const command = `cd "${ROOT}" && ${RUN} grep 'a'`, input = { tool_name: 'Bash', agent_type: 'w-check', cwd: '/t', tool_use_id: 'toolu_9', agent_id: 'agent-1', tool_input: { command } };
  const verdict = decideCall({ input, boundary: batch, searchScript: SCRIPT });
  const line = logEntry({ input, boundary: batch, decision: verdict.decision, command: verdict.command, at: 'now' });
  assert.equal(line.decision, 'approve');
  assert.equal(line.command, undefined, 'after counts only lines that carry a verification command');
  const frozen = { ...batch, wrappers: { ...batch.wrappers, 'w-check': { ...batch.wrappers['w-check'], commands: [`${RUN} grep 'a'`] } } };
  assert.equal(decideCall({ input, boundary: frozen, searchScript: SCRIPT }).command, undefined, 'a search a team froze as a command is still a search');
  assert.deepEqual(checkExitsOf({ commands: ['npm test'], runs: [], exits: [{ toolUseId: 'toolu_9', exit: 2 }], recorded: true }), [{ command: 'npm test', runs: [] }]);
  const verified = async commandsRun => (await runWorkflow({ scriptPath: ENGINE, agentImpl: makeAgentImpl({ verifier: () => ({ pass: true, staticPass: true, e2ePass: true, summary: 'ok', failures: [], commandsRun }) }),
    args: { rounds: 1, date: '2026-07-16', nextLifecycleNumber: 1, executionMode: 'inline', budgetCeilingTokens: 1_000_000, plan: [{ ticket: 'T-1', agentType: 'proj-builder', brief: 'x', isCodeShipping: true, acceptanceCount: 1 }] } })).result.results[0];
  const only = await verified([{ command, exitCode: 0 }]);
  assert.equal(only.verificationStatus, 'failed', 'a search alone grounds no pass');
  assert.match(only.verifierGroundingFailure, /search/);
  assert.equal((await verified([{ command: 'npm test', exitCode: 0 }, { command, exitCode: 2 }])).verificationStatus, 'passed', 'a search\'s exit fails no check');
  for (const other of ['node --check scripts/rw-search.mjs', 'npm test # rw-search.mjs', `node "${SCRIPT}" grep 'a'; false`, `node "${SCRIPT}"`]) {
    assert.equal(isSearch({ command: other, exitCode: 1 }), false, `${other} is a command of its own`);
    assert.equal((await verified([{ command: 'npm test', exitCode: 0 }, { command: other, exitCode: 1 }])).verificationStatus, 'failed', `${other} failing still fails the check`);
  }
  assert.equal(isSearch({ command, exitCode: 0 }), true);
  assert.equal(isSearch({ command: `node "${SCRIPT}" files`, exitCode: 0 }), true);
  assert.ok(readFileSync(ENGINE, 'utf8').includes(`/${IS_SEARCH.source}/.test(`), 'the engine keeps the same expression');
});

test('the log line of an approved search holds its first word and nothing else of the command; no other line has the field', () => {
  const lineOf = (command, { agent = 'w-exec', cwd = '/t', boundary = batch } = {}) => { const input = { tool_name: 'Bash', agent_type: agent, agent_id: 'agent-1', tool_use_id: 'toolu_1', cwd, tool_input: { command } };
    const verdict = decideCall({ input, boundary, searchScript: SCRIPT }); return logEntry({ input, boundary, ...verdict, at: 'now' }); };
  const line = { at: 'now', tool: 'Bash', agentType: 'w-exec', agentId: 'agent-1', toolUseId: 'toolu_1', judged: true, decision: 'approve' };
  assert.deepEqual(lineOf(`cd "${ROOT}" && ${RUN} grep -i 'diff files' 'src/secret-plan/**'`), { ...line, search: 'grep' });
  assert.deepEqual(lineOf(`  cd ${ROOT} && ${RUN} files 'src/grep/**' \n`), { ...line, search: 'files' });
  assert.deepEqual(lineOf(`${RUN} diff`, { cwd: ROOT }), { ...line, search: 'diff' });
  const odd = { ...batch, productRoot: '/p/node grep/x' };
  assert.deepEqual(lineOf(`cd "${odd.productRoot}" && ${RUN} files`, { boundary: odd }), { ...line, search: 'files' }, 'a word in the product path is not the search\'s');
  assert.deepEqual(lineOf(`cd "${ROOT}" && npm test`), line, 'a verification command');
  const refused = lineOf(`cd "${ROOT}" && ${RUN} grep 'a' | sh`);
  assert.deepEqual(refused, { ...line, decision: 'deny', command: `cd "${ROOT}" && ${RUN} grep 'a' | sh` }, 'a refused search keeps its text');
});

test('the briefs of a standing batch name the search in the form the team\'s hook approves, and the search runs there', async t => {
  const { live, ticket, batchOf } = await import('./fixtures/router-worker/review.mjs'), { runUnderHook } = await import('./fixtures/router-worker/standing-team.mjs');
  const f = live(t), open = await f.before(batchOf(ticket('T-1', ['src/list/a.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  const taskData = brief => JSON.parse(brief.split('\n').find(line => line.startsWith('{"assignmentId"')));
  const [{ brief, verifierBrief, agentType, verifierAgentType }] = open.args.plan;
  for (const [text, wrapper] of [[brief, agentType], [verifierBrief, verifierAgentType]]) {
    const [grep, files, diff] = taskData(text).search;
    assert.match(text, /rw-search\.mjs/);
    assert.match(text, /the diff line shows what this batch changed/);
    const typed = [grep.replace(/ \[-i\].*$/, ` -i 'needle' 'src/**'`), files.replace(/ \[.*$/, ` '**/*.js'`), diff.replace(/ \[.*$/, ` 'src/**'`)];
    assert.deepEqual(runUnderHook(f.root, wrapper, typed), ['approve', 'approve', 'approve'], typed.join('\n'));
    assert.equal(spawnSync('sh', ['-c', typed[1]], { encoding: 'utf8' }).status, 0, 'the kit beside the hook holds the search');
    const changed = spawnSync('sh', ['-c', typed[2]], { encoding: 'utf8' });
    assert.deepEqual([changed.status, changed.stdout.split('\n')[1]], [0, 'No path changed in this scope.'], changed.stdout);
  }
});

test('a compiled policy names the search only beside the product root, as a quotable absolute path to the kit\'s script', async () => {
  const { compile } = await import('../src/router-worker/compile.mjs'), { inputFixture } = await import('./fixtures/router-worker/input.mjs');
  const { digest } = await import('../src/loop/contracts.mjs');
  const withPolicy = extra => { const input = inputFixture({ standing: true }), policy = { ...input.policy, ...extra }; return { ...input, policy, mandate: { ...input.mandate, policyDigest: digest(policy) } }; };
  const field = extra => compile(withPolicy(extra), { standingBatch: true }).errors?.[0]?.field ?? null;
  assert.equal(field({ productRoot: ROOT, searchScript: SCRIPT }), null);
  for (const searchScript of ['kit/scripts/rw-search.mjs', '/kit/scripts/other.mjs', '/k"it/scripts/rw-search.mjs', '/k$it/scripts/rw-search.mjs'])
    assert.equal(field({ productRoot: ROOT, searchScript }), 'policy.searchScript', searchScript);
  assert.equal(field({ searchScript: SCRIPT }), 'policy.searchScript', 'no product root');
});
