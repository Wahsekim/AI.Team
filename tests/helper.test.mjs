// The helper session of a team (scripts/helper.mjs, src/helper/, scripts/hooks/helper-boundary.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { decideHelperCall, helperLaunch, HOOK } from '../src/helper/launch.mjs';

const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const SCRIPT = join(KIT, 'scripts/helper.mjs'), HOOK_SCRIPT = join(KIT, HOOK);
const SCRATCH = '/tmp/helper scratch', TEAM = '/work/team';
const call = (tool_name, tool_input, cwd = TEAM) => decideHelperCall({ tool_name, tool_input, cwd }, { scratch: SCRATCH }).decision;
const bash = command => call('Bash', { command });

test('a file tool writes only under the scratch folder', () => {
  assert.equal(call('Write', { file_path: `${SCRATCH}/notes/a.md` }), 'allow');
  assert.equal(call('Edit', { file_path: 'a.md' }, SCRATCH), 'allow', 'a relative path counts from the session\'s folder');
  assert.equal(call('NotebookEdit', { notebook_path: `${SCRATCH}/n.ipynb` }), 'allow');
  for (const [tool, input] of [['Write', { file_path: `${TEAM}/pm-decisions.md` }], ['Edit', { file_path: 'agents/lifecycle.md' }], ['Write', { file_path: `${SCRATCH}/../x.md` }],
    ['Write', { file_path: `${SCRATCH} two/x.md` }], ['Write', { file_path: SCRATCH }], ['NotebookEdit', { notebook_path: `${TEAM}/n.ipynb` }], ['Write', {}], ['Edit', { file_path: 7 }]])
    assert.equal(call(tool, input), 'deny', `${tool} ${JSON.stringify(input)}`);
  assert.equal(call('Write', { file_path: `${SCRATCH}/..notes/a.md` }), 'allow', 'a name that starts with two dots is not the folder above');
  for (const cwd of [null, 7]) assert.equal(call('Write', { file_path: 'a.md' }, cwd), 'deny', 'a relative path with no folder to count from');
  assert.match(decideHelperCall({ tool_name: 'Write', tool_input: { file_path: '/x' } }, { scratch: SCRATCH }).reason, /only under \/tmp\/helper scratch; .* say to the PM$/);
  assert.equal(call('Read', { file_path: `${TEAM}/charter.md` }), 'allow', 'a tool that does not write is not the hook\'s');
});

test('git reads, and nothing that changes the work tree the PM is using', () => {
  for (const command of ['git status --short', 'git --no-pager log -3 && git diff main...HEAD', 'git -C "/a b/repo" show HEAD:x', 'cd product; git blame -L 1,3 a.js | head', 'node kit/scripts/pm-start.mjs --instance .',
    'ls -la && cat charter.md', 'node kit/scripts/dashboard.mjs --instance .', '', 'git', 'git --version', 'git log --format="%an <%ae>" --grep="fix; done" -3', 'git diff --stat > /tmp/out.txt',
    'git branch --show-current 2>/dev/null', 'git branch -a', 'git tag --list', 'git remote -v', 'git stash list', 'git worktree list', 'git config --get user.name', 'git reflog -5',
    'cat .git/HEAD .gitignore docs/git/notes.md', 'ls legit; git-lfs env', 'gh pr view 12 --json state', 'gh pr checks 12', 'gh -R o/r run list', 'gh api repos/o/r/pulls', 'gh auth status', 'git ls-remote origin gh-pages',
    'grep -rn "git commit" docs', 'rg -n \'git push\' .', 'git log --oneline --grep="git commit"', 'git log -S"git push" | grep "git push"', 'echo "remember: git commit is the PM\'s"', 'echo "say \\"git push\\" to the PM"',
    'git branch --list \'feat/*\'', 'git branch --merged main', 'git branch -r --contains HEAD', 'git tag -l \'v*\'', 'git tag --sort=-creatordate', 'git stash show -p stash@{0}', 'git remote show origin',
    'git config --get-regexp user', 'git config --show-origin --list', 'gh label list', 'gh api graphql -f query=\'query { viewer { login } }\'', 'git status 2>&1 | head', 'git log <<< x',
    'cat > /tmp/n.md <<\'EOF\'\nnext: git push, then git commit\nEOF', 'cat <<EOF\nEOF\ngit status', 'git branch -vv --no-color', 'git branch --format="%(refname:short)"', 'git tag -n'])
    assert.equal(bash(command), 'allow', command);
  for (const command of ['git commit -m x', 'git -C /x push origin main', 'cd product && git checkout main', 'git -c user.name=a commit --amend', 'git status; git stash', '(git reset --hard)', 'echo $(git tag v1)',
    'git --git-dir=/x/.git merge other', 'git branch new', 'git add -A', '/usr/bin/git commit -m x', 'git --git-dir /x commit', 'git -C"/a b" commit', 'bash -c "git commit -m x"', 'sh -c \'git push\'',
    'git "commit" -m x', 'git \\\n  commit', 'git\tpush', 'xargs git rm', 'GIT_DIR=x git push', 'git branch -D old', 'git tag -d v1', 'git remote add o url', 'git stash', 'git stash pop', 'git worktree add ../w',
    'git config user.name x', 'git reflog expire --all', 'gh pr merge 12 --merge', 'gh pr create --fill', 'gh api -X PUT repos/o/r/pulls/1/merge', 'gh api repos/o/r/issues -f title=x', 'gh repo delete o/r', 'gh workflow run ci.yml',
    'git branch </dev/null newb', 'git branch &>/dev/null newb', 'git branch > "x y" newb', 'git branch 2>/dev/null newb', 'git tag <x v1', 'git tag --sort=x v1', 'git reflog --expire=now expire', 'git branch -a newb',
    'eval "git push"', 'bash -lc \'cd x && git commit -m "y"\'', 'gh api graphql -f query=\'mutation { x }\'', 'gh pr comment 1 -b x', 'gh run rerun 5', 'time git push', 'ls # then git commit',
    'cat > /tmp/n.md <<\'EOF\'\ndon\'t forget\nEOF\ngit commit -m \'x\'', 'cat <<EOF > /tmp/n.md && git push\nnotes\nEOF', 'bash <<EOF\ngit push\nEOF', 'cat <<EOF | sh\ngit push\nEOF',
    'echo "$(git push)"', 'echo "now: `git push`"', 'git branch --format=x newb', 'git tag -n v1'])
    assert.equal(bash(command), 'deny', command);
  assert.match(decideHelperCall({ tool_name: 'Bash', tool_input: { command: 'git status && git push' } }, { scratch: SCRATCH }).reason, /git and gh only to read, not "git push"; a change to the repository/);
  assert.match(decideHelperCall({ tool_name: 'Bash', tool_input: { command: 'git branch -D old' } }, { scratch: SCRATCH }).reason, /not "git branch -D old"/);
  assert.match(decideHelperCall({ tool_name: 'Bash', tool_input: { command: 'gh pr merge 12 --merge' } }, { scratch: SCRATCH }).reason, /not "gh pr merge 12 --merge"/);
  for (const command of ['node kit/scripts/rw-batch.mjs before BATCH.json --instance .', 'node scripts/launch-router-worker.mjs next --team-root .'])
    assert.match(decideHelperCall({ tool_name: 'Bash', tool_input: { command } }, { scratch: SCRATCH }).reason ?? '', /does not run (rw-batch|launch-router-worker)\.mjs/, command);
  assert.equal(call('Bash', {}), 'allow', 'no command is no git command');
});

test('the launch carries the limits, for that session only', () => {
  const kit = '/kits/it\'s here', launch = helperLaunch({ kit, instance: TEAM, scratch: SCRATCH, plugins: ['a@m', 'b@m'], rest: ['--bg', 'what failed?'] });
  assert.deepEqual([launch.command, launch.cwd, launch.args.slice(0, 3).filter((_, at) => at !== 2), launch.args.slice(-2)], ['claude', TEAM, ['--name', 'helper-team'], ['--bg', 'what failed?']]);
  const settings = JSON.parse(launch.args[launch.args.indexOf('--settings') + 1]), role = launch.args[launch.args.indexOf('--append-system-prompt') + 1];
  assert.deepEqual(settings.permissions, { deny: ['Agent', 'Task', 'Workflow'], additionalDirectories: [SCRATCH] });
  assert.deepEqual(settings.env, { GIT_OPTIONAL_LOCKS: '0' });
  assert.deepEqual(settings.enabledPlugins, { 'a@m': true, 'b@m': true });
  assert.deepEqual(settings.hooks.PreToolUse, [{ matcher: 'Bash|Write|Edit|NotebookEdit', hooks: [{ type: 'command', command: `node '/kits/it'\\''s here/${HOOK}' '${SCRATCH}'` }] }]);
  assert.match(role, /not the PM/); assert.match(role, /scripts\/pm-start\.mjs' --instance '\/work\/team'/); assert.ok(role.includes(`a file write outside ${SCRATCH},`));
  assert.equal('enabledPlugins' in JSON.parse(helperLaunch({ kit, instance: TEAM, scratch: SCRATCH }).args[3]), false, 'no plugin asked, none named');
});

test('the hook and the launcher as commands', () => {
  const hook = (stdin, ...args) => spawnSync('node', [HOOK_SCRIPT, ...args], { input: stdin, encoding: 'utf8' });
  const refused = hook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' } }), SCRATCH);
  assert.equal(refused.status, 2); assert.match(refused.stderr, /^Helper session: the helper runs git and gh only to read, not "git push"/);
  assert.equal(hook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git log' } }), SCRATCH).status, 0);
  assert.equal(hook('not json', SCRATCH).status, 2, 'an unreadable call is refused');
  assert.equal(hook(JSON.stringify({ tool_name: 'Read', tool_input: {} })).status, 2, 'no scratch folder, no verdict');

  const dir = mkdtempSync(join(tmpdir(), 'helper-')), run = (...args) => spawnSync('node', [SCRIPT, ...args], { encoding: 'utf8' });
  try {
    for (const args of [['--instance'], ['--instance', dir, '--plugin'], ['--instance', dir, '--plugin', 'a b@m', '--print'], ['--instance', dir, '--plugin', 'a@m@x', '--print'], ['--instance', dir, '--plugin', 'a', '--print'], ['--instance', dir, '--scratch', '--print'], ['--instance', dir, '--other', 'x'], ['--instance', dir, '--instance', dir]]) {
      const bad = run(...args); assert.equal(bad.status, 1, args.join(' ')); assert.match(bad.stderr, /^usage: node scripts\/helper\.mjs \[--instance <root>\]/);
    }
    const missing = run('--instance', join(dir, 'absent'), '--print');
    assert.equal(missing.status, 2); assert.match(missing.stderr, /^helper: not a folder: /);
    const scratch = join(dir, 'scratch'), printed = run('--instance', dir, '--scratch', scratch, '--plugin', 'a@m', '--print', '--', '--bg', '--print');
    assert.equal(printed.status, 0, printed.stderr);
    const launch = JSON.parse(printed.stdout), settings = JSON.parse(launch.args[3]);
    assert.ok(existsSync(scratch), 'the scratch folder is there before the session starts');
    assert.deepEqual([launch.cwd, launch.args.slice(-2), settings.permissions.additionalDirectories, settings.enabledPlugins], [dir, ['--bg', '--print'], [realpathSync(scratch)], { 'a@m': true }]);
    assert.ok(settings.hooks.PreToolUse[0].hooks[0].command.startsWith(`node '${HOOK_SCRIPT}' '`), 'the hook is the kit\'s own, by its full path');
    const here = spawnSync('node', [SCRIPT, '--scratch', scratch, '--print'], { encoding: 'utf8', cwd: dir });
    assert.equal(JSON.parse(here.stdout).cwd, realpathSync(dir), 'no --instance: the folder it is run from');
    const profile = join(dir, 'profiles', 'helper.json'), pluginsOf = (...args) => JSON.parse(JSON.parse(run('--instance', dir, '--scratch', scratch, '--print', ...args).stdout).args[3]).enabledPlugins;
    mkdirSync(join(dir, 'profiles')); writeFileSync(profile, JSON.stringify({ plugins: ['t@m', 'a@m'] }));
    assert.deepEqual([pluginsOf(), pluginsOf('--plugin', 'a@m', '--plugin', 'b@m')], [{ 't@m': true, 'a@m': true }, { 't@m': true, 'a@m': true, 'b@m': true }], 'the team\'s plugins and the ones asked for, each once');
    for (const wrong of ['{', '[]', '{"plugins":"t@m"}', '{"plugins":["t"]}', '{"plugins":["t@m",3]}', '{"plugin":["t@m"]}']) {
      writeFileSync(profile, wrong);
      const bad = run('--instance', dir, '--scratch', scratch, '--print'); assert.equal(bad.status, 2, wrong); assert.match(bad.stderr, /^helper: profiles\/helper\.json must be \{"plugins": \["<plugin>@<marketplace>", \.\.\.\]\}/, wrong);
    }
    rmSync(profile); mkdirSync(profile);
    const unreadable = run('--instance', dir, '--scratch', scratch, '--print'); assert.equal(unreadable.status, 2); assert.match(unreadable.stderr, /^helper: profiles\/helper\.json cannot be read: /);
    rmSync(profile, { recursive: true });
    const twin = join(dir, 'other', 'team'), first = join(dir, 'team'), scratchOf = root => JSON.parse(JSON.parse(run('--instance', root, '--print').stdout).args[3]).permissions.additionalDirectories[0];
    mkdirSync(twin, { recursive: true }); mkdirSync(first);
    const defaults = [scratchOf(first), scratchOf(twin)];
    try {
      assert.match(defaults[0], /ai-team-helper\/team-[0-9a-f]{8}$/); assert.notEqual(defaults[0], defaults[1], 'two teams with the same folder name do not share a scratch folder');
      const blocked = run('--instance', dir, '--scratch', join(SCRIPT, 'under-a-file'), '--print');
      assert.equal(blocked.status, 2); assert.match(blocked.stderr, /^helper: the scratch folder cannot be made: /);
      const noClaude = spawnSync(process.execPath, [SCRIPT, '--instance', dir, '--scratch', scratch], { encoding: 'utf8', env: { PATH: dir } });
      assert.equal(noClaude.status, 2); assert.match(noClaude.stderr, /^helper: claude did not start: /);
    } finally { for (const made of defaults) rmSync(made, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a hand-off on standard input is the first message of a background helper', () => {
  const dir = mkdtempSync(join(tmpdir(), 'helper-')), scratch = join(dir, 'scratch');
  const run = (input, ...args) => spawnSync('node', [SCRIPT, '--instance', dir, '--scratch', scratch, '--handoff', '--print', ...args], { encoding: 'utf8', input });
  try {
    for (const empty of ['', ' \n']) {
      const bad = run(empty); assert.equal(bad.status, 2, JSON.stringify(empty)); assert.match(bad.stderr, /^helper: the hand-off is empty: pipe its text on standard input/);
    }
    assert.deepEqual(readdirSync(scratch), [], 'no hand-off, no file');
    const printed = run('The owner asked why ticket T-3 failed.\n');
    assert.equal(printed.status, 0, printed.stderr);
    const notes = readdirSync(scratch), args = JSON.parse(printed.stdout).args;
    assert.equal(notes.length, 1); assert.match(notes[0], /^handoff-\d{8}T\d{9}Z\.md$/);
    assert.equal(readFileSync(join(scratch, notes[0]), 'utf8'), 'The owner asked why ticket T-3 failed.\n');
    const role = args.indexOf('--append-system-prompt') + 1;
    assert.deepEqual([args.length, args[role + 1]], [role + 3, '--bg'], 'a hand-off starts in the background');
    assert.match(args.at(-1), /^The PM session handed a conversation with the owner over to you\. Read /); assert.ok(args.at(-1).includes(join(realpathSync(scratch), notes[0])));
    assert.ok(!args.some(arg => arg.includes('ticket T-3')), 'the text stays in the file, out of the arguments');
    for (const flag of ['--bg', '--background']) {
      const asked = JSON.parse(run('x', '--', flag, '--add-dir', '/d').stdout).args;
      assert.deepEqual([asked.slice(-3), asked.filter(arg => arg === '--bg' || arg === '--background').length], [[flag, '--add-dir', '/d'], 1], 'asked for already, not added twice');
      assert.match(asked.at(-4), /^The PM session handed/, 'the message comes before an option that takes several values');
    }
    assert.equal(readdirSync(scratch).length, 3, 'each hand-off has a file of its own');
    const slow = spawnSync('sh', ['-c', `(sleep 1; echo late) | node "$0" --instance "$1" --scratch "$2" --handoff --print`, SCRIPT, dir, scratch], { encoding: 'utf8' });
    assert.equal(slow.status, 0, slow.stderr); assert.equal(readdirSync(scratch).length, 4, 'a text that arrives after the launcher started is still read');
    const plain = JSON.parse(spawnSync('node', [SCRIPT, '--instance', dir, '--scratch', scratch, '--print'], { encoding: 'utf8', input: 'ignored' }).stdout).args;
    assert.equal(plain.at(-2), '--append-system-prompt', 'no --handoff: no first message, no --bg');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
