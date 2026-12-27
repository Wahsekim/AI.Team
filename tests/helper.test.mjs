// The helper session of a team (scripts/helper.mjs, src/helper/, scripts/hooks/helper-boundary.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  assert.match(decideHelperCall({ tool_name: 'Write', tool_input: { file_path: '/x' } }, { scratch: SCRATCH }).reason, /only under \/tmp\/helper scratch; .* put it in a hand-back$/);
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

// A team folder in a Git work tree, with the helper command run in it.
function handbackTeam(t) {
  const dir = mkdtempSync(join(tmpdir(), 'helper-')), folder = join(dir, 'helper-handbacks'); t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', dir]).status, 0); writeFileSync(join(dir, 'charter.md'), '# Charter\n');
  const run = (args, input = '') => spawnSync('node', [SCRIPT, '--instance', dir, ...args], { encoding: 'utf8', input });
  return { dir, folder, run, idOf: said => /^read helper hand-back ([0-9a-f]{6})\n$/.exec(said.stdout)?.[1] };
}

test('a hand-back is kept in the instance, out of git, and prints the line that names it', t => {
  const { dir, folder, run, idOf } = handbackTeam(t), text = 'To-dos 3 and 4 are settled.\n\nThe PM must run rw-batch.mjs next, then git push.\n';
  for (const [input, reason] of [['', /^helper: the hand-back is empty: pipe its text on standard input/], [' \n', /^helper: the hand-back is empty/], ['x'.repeat(4001), /^helper: the hand-back is 4001 bytes, over the limit of 4000 bytes \(one page\)/],
    ['é'.repeat(2001), /^helper: the hand-back is 4002 bytes/]]) {
    const bad = run(['--handback'], input); assert.deepEqual([bad.status, bad.stdout], [2, '']); assert.match(bad.stderr, reason);
  }
  assert.ok(!existsSync(folder) && !existsSync(join(dir, '.gitignore')), 'a refused hand-back writes nothing');
  const first = run(['--handback'], text), id = idOf(first);
  assert.equal(first.status, 0, first.stderr); assert.ok(id, `one fixed line: ${first.stdout}`);
  assert.deepEqual(readdirSync(folder), [`${id}.md`]); assert.equal(readFileSync(join(folder, `${id}.md`), 'utf8'), text);
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), '/helper-handbacks/\n'); assert.match(first.stderr, /^for the PM: ignored: added \/helper-handbacks\/ to .*Commit that change\n$/);
  assert.equal(spawnSync('git', ['-C', dir, 'status', '--short'], { encoding: 'utf8' }).stdout, '?? .gitignore\n?? charter.md\n');
  const second = run(['--handback'], 'x'.repeat(4000));
  assert.equal(second.status, 0, second.stderr); assert.notEqual(idOf(second), id); assert.equal(second.stderr, '', 'the ignore line is added once');
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), '/helper-handbacks/\n');
  for (const args of [['--handback', '--handoff'], ['--handback', '--print'], ['--handback', '--read-handback', id], ['--read-handback'], ['--read-handback', id, '--', '--bg'], ['--handback', '--plugin', 'a@m']]) {
    const bad = run(args, text); assert.equal(bad.status, 1, args.join(' ')); assert.match(bad.stderr, /^usage: .*--handback.*--read-handback <id>/);
  }
  assert.equal(readdirSync(folder).length, 2);
});

test('a hand-back is read once, by its id', t => {
  const { dir, folder, run, idOf } = handbackTeam(t);
  const none = run(['--read-handback', 'abcdef']); assert.deepEqual([none.status, none.stdout], [2, '']); assert.match(none.stderr, /^helper: there is no hand-back abcdef in /);
  const id = idOf(run(['--handback'], 'The owner chose option B.\n')), other = idOf(run(['--handback'], 'Another one.\n'));
  writeFileSync(join(dir, 'secret.md'), 'outside');
  for (const wrong of ['../secret', `../helper-handbacks/${id}`, join(dir, 'secret'), `${id}.md`, `${id}.read`, '.', id.toUpperCase() + 'Z']) {
    const bad = run(['--read-handback', wrong]); assert.deepEqual([bad.status, bad.stdout], [2, ''], wrong); assert.match(bad.stderr, /^helper: not a hand-back id: /, wrong);
  }
  const read = run(['--read-handback', id]); assert.deepEqual([read.status, read.stdout, read.stderr], [0, 'The owner chose option B.\n', '']);
  const again = run(['--read-handback', id]); assert.deepEqual([again.status, again.stdout], [2, '']); assert.match(again.stderr, new RegExp(`^helper: hand-back ${id} was already read`));
  assert.equal(run(['--read-handback', other]).stdout, 'Another one.\n', 'reading one leaves the others unread');
  assert.equal(readdirSync(folder).length, 2, 'a hand-back that was read is kept');
});

test('a hand-back is written and read only in the instance of a team', t => {
  const { dir, folder, run, idOf } = handbackTeam(t), id = idOf(run(['--handback'], 'Settled.\n'));
  rmSync(join(dir, 'charter.md')); rmSync(join(dir, '.gitignore'));
  const before = readdirSync(dir), refused = /^helper: not the instance of a team: .* has no charter\.md and no profiles\/team-mode\.json\n$/;
  for (const args of [['--handback'], ['--read-handback', id]]) {
    const bad = run(args, 'Text.\n'); assert.deepEqual([bad.status, bad.stdout], [2, ''], args[0]); assert.match(bad.stderr, refused);
  }
  assert.deepEqual([readdirSync(dir), readdirSync(folder)], [before, [`${id}.md`]], 'nothing is written or marked read');
  mkdirSync(join(dir, 'profiles')); writeFileSync(join(dir, 'profiles/team-mode.json'), '{}');
  assert.equal(run(['--read-handback', id]).stdout, 'Settled.\n', 'the mode profile shows a team too');
});

test('a hand-back is never written or read through a link', t => {
  const { dir, folder, run, idOf } = handbackTeam(t), outside = mkdtempSync(join(tmpdir(), 'helper-outside-')); t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'abcdef.md'), 'outside text');
  for (const [put, reason] of [[() => symlinkSync(outside, folder), /is a symbolic link, which is not followed\n$/], [() => symlinkSync(join(outside, 'absent'), folder), /is a symbolic link, which is not followed\n$/], [() => writeFileSync(folder, 'x'), /is not a folder\n$/]]) {
    put();
    for (const args of [['--handback'], ['--read-handback', 'abcdef']]) {
      const bad = run(args, 'Text.\n'); assert.deepEqual([bad.status, bad.stdout], [2, ''], args[0]); assert.match(bad.stderr, reason);
    }
    rmSync(folder);
  }
  assert.deepEqual([readdirSync(outside), existsSync(join(dir, '.gitignore'))], [['abcdef.md'], false]);
  const id = idOf(run(['--handback'], 'Kept.\n'));
  symlinkSync(join(outside, 'abcdef.md'), join(folder, 'abcdef.md')); mkdirSync(join(folder, 'aaaaaa.md'));
  for (const wrong of ['abcdef', 'aaaaaa']) {
    const bad = run(['--read-handback', wrong]); assert.deepEqual([bad.status, bad.stdout], [2, ''], wrong); assert.match(bad.stderr, /is not a regular file\n$/);
  }
  assert.deepEqual(readdirSync(folder).sort(), ['aaaaaa.md', 'abcdef.md', `${id}.md`].sort(), 'a refused entry is not marked read');
});

test('the hook lets the hand-back command of the role text run, and no file tool write into the instance', () => {
  const args = helperLaunch({ kit: '/kits/it\'s here', instance: TEAM, scratch: SCRATCH }).args, role = args[args.indexOf('--append-system-prompt') + 1];
  const command = /run: (node .*--handback < )FILE/.exec(role)?.[1];
  assert.ok(command?.includes(`--instance '${TEAM}'`), role); assert.match(role, /at most a page/);
  assert.equal(bash(`${command}'${SCRATCH}/result.md'`), 'allow');
  assert.equal(bash(`${command}'${SCRATCH}/result.md' && git add -A`), 'deny');
  for (const path of ['helper-handbacks/abcdef.md', 'helper-handbacks/new.md', '.gitignore', 'charter.md'])
    for (const file_path of [path, `${TEAM}/${path}`]) for (const tool of ['Write', 'Edit']) assert.equal(call(tool, { file_path }), 'deny', `${tool} ${file_path}`);
});

test('the role text passes a decision on to the PM without the owner repeating it', t => {
  const { dir, run, idOf } = handbackTeam(t);
  const roleIn = instance => { const { args } = helperLaunch({ kit: KIT, instance, scratch: SCRATCH }); return args[args.indexOf('--append-system-prompt') + 1]; };
  const role = roleIn(dir), close = /run: (node .*owner-todo\.mjs' done )<number>( .*) --quote "<the owner's words>"/.exec(role);
  assert.ok(close, role);
  const todo = { kind: 'decision', title: 'Choose the order', why: 'Only the owner sets it.', blocks: [{ note: 'the next batch' }], decisions: [{ title: 'Order', now: 'A first.', change: 'B first.', recommend: 'yes', reason: 'B blocks C.' }] };
  const added = spawnSync('node', [join(KIT, 'scripts/owner-todo.mjs'), 'add', '--instance', dir], { encoding: 'utf8', input: JSON.stringify(todo) });
  assert.equal(added.status, 0, added.stderr);
  const command = `${close[1]}1${close[2]} --quote "B first, then git push" --accept`;
  assert.equal(bash(command), 'allow', 'the owner\'s words may name a git write');
  const closed = spawnSync('sh', ['-c', command], { encoding: 'utf8' });
  assert.equal(closed.status, 0, closed.stderr); assert.match(closed.stdout, /^Owner to-do 1 closed: Choose the order/);
  assert.match(role, /never record an answer they did not give/); assert.match(role, /expected output/);

  assert.match(role, /SendMessage/); assert.match(role, /ListAgents/); assert.equal(call('SendMessage', { to: 'x', message: 'y' }), 'allow');
  assert.doesNotMatch(role, /give them the exact line|give the owner the line it prints/);
  assert.match(role, /own request in the PM session/);
  const line = run(['--handback'], 'Settled.\n'), fixed = line.stdout.trim().replace(idOf(line), '<id>');
  const pm = readFileSync(join(KIT, 'agents/pm.md'), 'utf8').split('## Helper Session')[1].split('\n## ')[0].replace(/\s+/g, ' ');
  for (const text of [role, pm]) assert.ok(text.includes(fixed), 'the helper sends the line that the PM\'s rules name');
  assert.ok(pm.includes('`helper-<team folder>`')); assert.doesNotMatch(pm, /Never read one the owner did not name/);
});

test('a to-do whose steps name an expected output is refused from the helper and closed by the PM', t => {
  const { dir } = handbackTeam(t), { args } = helperLaunch({ kit: KIT, instance: dir, scratch: SCRATCH }), role = args[args.indexOf('--append-system-prompt') + 1];
  const [, start, end] = /run: (node .*owner-todo\.mjs' done )<number>( .*?) --quote/.exec(role), todoScript = join(KIT, 'scripts/owner-todo.mjs');
  const cli = (args, input = '') => spawnSync('node', [todoScript, ...args, '--instance', dir], { encoding: 'utf8', input });
  const steps = [{ text: 'Check it.', command: 'db ping', expect: 'alive' }], base = { why: 'Only the owner can.', blocks: [{ note: 'the next batch' }], steps };
  const todos = [{ ...base, kind: 'environment', title: 'Start it' }, { ...base, kind: 'decision', title: 'Choose', decisions: [{ title: 'Order', now: 'A first.', change: 'B first.', recommend: 'yes', reason: 'B blocks C.' }] }];
  for (const todo of [...todos, { ...todos[0], title: 'No output named', steps: [{ text: 'Sign in.' }] }]) assert.equal(cli(['add'], JSON.stringify(todo)).status, 0);
  const answer = ' --quote "B first" --accept', record = () => readFileSync(join(dir, 'owner-todo.json'), 'utf8'), before = record();
  for (const [id, said] of [[1, ''], [2, answer]]) {
    const refused = spawnSync('sh', ['-c', `${start}${id}${end}${said}`], { encoding: 'utf8' });
    assert.deepEqual([refused.status, refused.stdout], [2, ''], `to-do ${id}`);
    assert.match(refused.stderr, new RegExp(`^owner-todo: to-do ${id} not closed: a step names an expected output.*PM.*hand-back`));
  }
  assert.equal(record(), before, 'both stay open');
  assert.equal(spawnSync('sh', ['-c', `${start}3${end}`]).status, 0, 'steps with no expected output close from the helper');
  assert.match(cli(['done', '1']).stdout, /^Owner to-do 1 closed: Start it/); assert.match(cli(['done', '2', '--quote', 'B first', '--accept']).stdout, /^Owner to-do 2 closed: Choose/);
  assert.match(cli(['done', '1', '--from-helper']).stdout, /^Owner to-do 1 was already closed/);
  assert.equal(cli(['list', '--from-helper']).status, 2, 'only done takes the option');
});

test('the hook lets the helper close a to-do only with the option that has its output check', () => {
  for (const command of ['node /k/scripts/owner-todo.mjs done 3 --from-helper --instance .', 'node \'/k it/scripts/owner-todo.mjs\' done --from-helper 3 --instance . --quote "B first; then git push" --accept',
    'node /k/scripts/owner-todo.mjs done 3 --instance . --quote "yes" --accept --from-helper', 'node /k/scripts/owner-todo.mjs list --instance .', 'grep -rn "owner-todo.mjs done 3" docs',
    'cat > /tmp/n.md <<\'EOF\'\nrun: owner-todo.mjs done 3\nEOF', 'node k/owner-todo.mjs done 3 --instance . \\\n  --from-helper', 'node k/owner-todo.mjs done 3 --instance . --quote "B first\nthen C" --accept --from-helper',
    'node k/owner-todo.mjs done 3 --from-helper --instance .\nnode k/owner-todo.mjs done 4 --from-helper --instance .'])
    assert.equal(bash(command), 'allow', command);
  for (const command of ['node /k/scripts/owner-todo.mjs done 3 --instance .', 'node \'/k it/scripts/owner-todo.mjs\' done 3 --instance . --quote "git push" --accept', 'node "/k/scripts/owner-todo.mjs" "done" 3 --instance .',
    'node k/owner-todo.mjs done 3 --instance . --quote "no --from-helper here" --accept', 'node k/owner-todo.mjs done 3 --from-helper --instance . && node k/owner-todo.mjs done 4 --instance .',
    'node k/owner-todo.mjs \\\n  done 3 --instance .', 'bash -c "node k/owner-todo.mjs done 3 --instance ."', 'echo "$(node k/owner-todo.mjs done 3 --instance .)"',
    'node k/owner-todo.mjs done 3 --instance .\nnode k/owner-todo.mjs done 4 --from-helper --instance .', 'node k/owner-todo.mjs done 3 --instance .\n\nnode k/owner-todo.mjs done 4 --instance . --from-helper'])
    assert.equal(bash(command), 'deny', command);
  assert.match(decideHelperCall({ tool_name: 'Bash', tool_input: { command: 'node k/owner-todo.mjs done 3 --instance .' } }, { scratch: SCRATCH }).reason, /owner-todo\.mjs done.*--from-helper/);
});

test('an answer that names a batch tool is refused by the hook, and the role text names the way out', () => {
  const { args } = helperLaunch({ kit: KIT, instance: TEAM, scratch: SCRATCH }), role = args[args.indexOf('--append-system-prompt') + 1];
  for (const tool of ['rw-batch.mjs', 'launch-router-worker.mjs']) assert.equal(bash(`node k/owner-todo.mjs done 3 --from-helper --instance . --quote "run ${tool} first" --accept`), 'deny', tool);
  assert.match(role, /the hook refuses .*owner's words.*leave that to-do open.*hand-back for the PM to close/);
});

test('a refused call points to the hand-back, and a repository change to the owner\'s own request', () => {
  const reasonOf = (tool_name, tool_input) => decideHelperCall({ tool_name, tool_input, cwd: TEAM }, { scratch: SCRATCH }).reason;
  for (const reason of [reasonOf('Write', { file_path: 'charter.md' }), reasonOf('Bash', { command: 'node scripts/rw-batch.mjs before' }), reasonOf('Bash', { command: 'git commit -m x' })]) {
    assert.match(reason, /that is the PM's: put it in a hand-back/); assert.doesNotMatch(reason, /line to say/);
  }
  assert.match(reasonOf('Bash', { command: 'git push' }), /a commit or a push needs the owner's own request in the PM session/);
});
