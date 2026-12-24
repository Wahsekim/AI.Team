import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

// A PATH whose `git` writes `warning` on standard error at every call and then runs the real one; `ending`, a shell
// command, ends the listing of the product's files after the warning instead.
export function gitShim(dir, warning, ending = '') {
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  mkdirSync(dir, { recursive: true });
  const listing = ending && `case " $* " in *' ls-files -co '*) ${ending};; esac\n`;
  writeFileSync(join(dir, 'git'), `#!/bin/sh\necho '${warning}' >&2\n${listing}exec '${real}' "$@"\n`, { mode: 0o755 });
  return `${dir}:${process.env.PATH}`;
}

// `run` with PATH set to `path` in this process.
export function withPath(path, run) {
  const before = process.env.PATH;
  process.env.PATH = path;
  try { return run(); } finally { process.env.PATH = before; }
}

// The export `call` of `module` run in a process of its own with `path` as PATH: its result, and all it wrote to a terminal.
export function inTerminal({ module, call, options, setting, base, codex, path }) {
  const script = `import { readFileSync, writeFileSync } from 'node:fs';
    const input = JSON.parse(process.argv[1]), bytes = readFileSync(input.codex), kit = await import(input.module);
    const result = await kit[input.call]({ ...input.options, testOnly: { setting: input.setting, base: input.base, platform: 'darwin', identify: candidate => candidate.equals(bytes) } });
    writeFileSync(input.out, JSON.stringify(result));`;
  const out = join(base, 'result.json'), ran = spawnSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify({ module, call, options, setting, base, codex, out })],
    { encoding: 'utf8', env: { ...process.env, PATH: path }, timeout: 120000 });
  if (ran.status !== 0) throw new Error(`the command ended with ${ran.status ?? ran.signal}: ${ran.stderr.slice(0, 500)}`);
  return { result: readFileSync(out, 'utf8'), terminal: ran.stdout + ran.stderr };
}
