// Every writer of pm-decisions.md and of a .jsonl ledger starts on a line of its own, whatever the file ended with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { appendToLedger } from '../src/router-worker/ledger-append.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { afterBatch, git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, edits, engineRun, checker, codePassed, codeReviewed } from './fixtures/router-worker/review.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), LEDGER = 'pm-decisions.md';

// The file cut before its last line end, as a hand edit or a write that died leaves it.
function cut(f, file) {
  const text = f.read(file).replace(/\n+$/, '');
  writeFileSync(join(f.root, file), text);
  return text;
}
function team(t) {
  const f = live(t), remote = join(f.base, 'forge.git');
  git(f.base, 'init', '-q', '--bare', remote);
  git(f.product, 'remote', 'add', 'origin', remote); git(f.product, 'push', '-q', 'origin', 'work:main'); git(f.product, 'remote', 'set-head', 'origin', 'main');
  return f;
}
const TICKETS = [ticket('T-1', ['src/list/a.js']), ticket('T-2', ['src/list/b.js'])];
const ran = async f => { const { result, open } = await engineRun(f, TICKETS, edits(['src/list/a.js', 'src/list/b.js'])); return { result, runId: open.runId }; };
const closed = async f => { const run = await ran(f); assert.equal(afterBatch({ ...f.common, result: run.result }).errors, undefined); return run; };
const committed = async f => { const run = await closed(f); codeReviewed(f); assert.equal(f.commit().errors, undefined); return run; };
const settled = async f => { const run = await committed(f); assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: run.runId }).errors, undefined); git(f.product, 'push', '-q', 'origin', 'work'); return run; };
const delivered = async f => { const run = await settled(f); assert.equal(recordDelivery({ ...f.common, runId: run.runId, state: 'pushed', ref: 'origin/work' }).errors, undefined); return run; };
const aborted = async f => { const run = await closed(f); codePassed(f); assert.equal(abortBatch(f.common).errors, undefined); return run; };
const left = f => { const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'left', '--instance', f.root], { encoding: 'utf8' }); return run.status ? { errors: run.stderr } : {}; };

// [the writer, what has run before it, its call, the ledger it writes, what its line says]
const WRITERS = [
  ['batch-close.mjs', ran, (f, { result }) => afterBatch({ ...f.common, result }), () => LEDGER, /^\d{4}-\d\d-\d\d BATCH \S+ CLOSED /],
  ['review-judge.mjs', closed, f => { codeReviewed(f); return {}; }, () => LEDGER, /^\d{4}-\d\d-\d\d REVIEW \S+ code /],
  ['batch-commit.mjs', async f => { const run = await closed(f); codeReviewed(f); return run; }, f => f.commit(), () => LEDGER, /^\d{4}-\d\d-\d\d BATCH \S+ COMMITTED /],
  ['batch-settle.mjs', committed, (f, { runId }) => markNotMetered({ ...f.common, reason: 'not measured in this test', runId }), () => LEDGER, /^\d{4}-\d\d-\d\d BATCH \S+ NOT METERED /],
  ['batch-deliver.mjs', settled, (f, { runId }) => recordDelivery({ ...f.common, runId, state: 'pushed', ref: 'origin/work' }), () => LEDGER, /^\d{4}-\d\d-\d\d BATCH \S+ DELIVERY pushed /],
  ['batch-deliver.mjs, its own record', delivered, (f, { runId }) => recordDelivery({ ...f.common, runId, state: 'pipeline-passed' }), ({ runId }) => `batches/${runId}/delivery.jsonl`, /^\{.*"state":"pipeline-passed".*\}$/],
  ['batch-abort.mjs', async f => { const run = await closed(f); codePassed(f); return run; }, f => abortBatch(f.common), () => LEDGER, /^\d{4}-\d\d-\d\d BATCH \S+ ARCHIVED WITHOUT COMMIT /],
  ['batch-left.mjs', aborted, left, () => LEDGER, /^\d{4}-\d\d-\d\d BATCH \S+ LEFT WORK SAVED /],
];
for (const [writer, prepare, write, fileOf, line] of WRITERS) test(`a ledger with no line end at its end keeps its last line whole: ${writer}`, async t => {
  const f = team(t), run = await prepare(f), file = fileOf(run), before = cut(f, file), done = write(f, run);
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  const text = f.read(file);
  assert.ok(text.startsWith(`${before}\n`), 'the last line ends where it ended');
  const added = text.slice(before.length + 1).split('\n');
  assert.ok(added.some(entry => line.test(entry)), added.join('\n'));
  assert.ok(text.endsWith('\n'));
});

for (const [what, before, after] of [['a missing file', null, 'x\ny\n'], ['an empty file', '', 'x\ny\n'], ['a file that ends with a line end', 'a\n', 'a\nx\ny\n'], ['a torn last line', 'a\n{"b":"\u00e9', 'a\n{"b":"\u00e9\nx\ny\n']]) test(`the helper appends whole lines to ${what}`, t => {
  const folder = mkdtempSync(join(tmpdir(), 'ledger-append-')), path = join(folder, 'ledger.jsonl');
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  if (before !== null) writeFileSync(path, before);
  appendToLedger(path, 'x\ny\n');
  assert.equal(readFileSync(path, 'utf8'), after);
});

const HELPER = 'src/router-worker/ledger-append.mjs';
// Not a ledger: the .gitignore of the instance, whose text that writer reads anyway.
const OTHER_FILES = ['src/dashboard/todo-store.mjs'];
const SCRIPT_APPENDS = /\bappendFile(Sync)?\b|\bcreateWriteStream\b|\bflags?:\s*['"`]a|\bopen(Sync)?\([^)]*,\s*['"`]a/, SHELL_APPENDS = />>.*(pm-decisions|lifecycle\.md|\.jsonl)/;
// The one append of the shell helper itself.
const SHELL_HELPER = { file: 'scripts/watchdog/watchdog-loop.sh', line: `printf '%s%s\\n' "$lead" "$1" >> "$LOG"` };
// The names a shell file gives a ledger's path.
const ledgerNames = text => [...text.matchAll(/\b(\w+)=\S*(?:pm-decisions|lifecycle\.md|\.jsonl)/g)].map(([, name]) => name);
function appends(file, text) {
  const script = /\.(mjs|cjs|js)$/.test(file), names = script ? [] : ledgerNames(text);
  const hits = line => script ? SCRIPT_APPENDS.test(line) : SHELL_APPENDS.test(line) || names.some(name => new RegExp(`>>\\s*"?\\$(${name}\\b|\\{${name}\\b)`).test(line));
  return text.split('\n').flatMap((line, i) => (hits(line) && !(file === SHELL_HELPER.file && line.trim() === SHELL_HELPER.line) ? [`${file}:${i + 1}`] : []));
}

test('no file under src/ or scripts/ appends to a ledger without the helper', () => {
  const files = ['src', 'scripts'].flatMap(top => readdirSync(join(ROOT, top), { recursive: true }).map(name => join(top, name))).filter(name => /\.(mjs|cjs|js|sh|py)$/.test(name) && name !== HELPER && !OTHER_FILES.includes(name));
  assert.ok(files.length > 100);
  assert.deepEqual(files.flatMap(file => appends(file, readFileSync(join(ROOT, file), 'utf8'))), [],
    `Append to a ledger with appendToLedger of ${HELPER}: it starts a new line when the file does not end with one; in the watchdog's shell, with its log_line. A file that is no ledger goes in OTHER_FILES with its reason`);
});
test('the check of the appends sees each way to append', () => {
  for (const line of ["appendFileSync(path, 'x\\n')", "await fs.promises.appendFile(path, line)", "createWriteStream(path)", "writeFileSync(path, line, { flag: 'a' })", "openSync(path, 'a')"]) assert.deepEqual(appends('src/x.mjs', `\n${line}`), ['src/x.mjs:2'], line);
  assert.deepEqual(appends('scripts/x.sh', 'echo "$line" >> "$ROOT/pm-decisions.md"'), ['scripts/x.sh:1']);
  for (const target of ['"$LOG"', '$LOG', '"${LOG}"', '"${LOG:-x}"']) assert.deepEqual(appends('scripts/x.sh', `LOG="$HOME/x.jsonl"\nprintf x >> ${target}`), ['scripts/x.sh:2'], target);
  assert.deepEqual(appends('scripts/x.sh', 'LOG="$HOME/x.jsonl"\nOUT="$HOME/x.log"\nprintf x >> "$OUT"\nprintf x >> "$LOG_DIR"'), []);
  assert.deepEqual(appends('src/x.mjs', "appendToLedger(path, 'x\\n')"), []);
});
