// A reviewer is dispatched with a short prompt that names the file the kit kept its brief in; the judging rebuilds the
// brief from the transcript's Reads of that file, as strictly as from a brief carried in the prompt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, rmSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { VERDICTS_FILE } from '../src/router-worker/review-judge.mjs';
import { REVIEW_FILE } from '../src/router-worker/review-brief.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, live, runBatch, edits, transcriptOf, reportOf, briefReads, flaggedReads, readResult, COMMANDS } from './fixtures/router-worker/review.mjs';

const fresh = f => { for (const path of [join(f.root, VERDICTS_FILE), join(f.root, REVIEW_FILE('security')), f.projectsRoot]) rmSync(path, { recursive: true, force: true }); };
// A reviewer dispatched by file hands its report back through SubagentHandback, as Claude Code 2.1.333 does.
const handedBack = report => `Review done.\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`;
const byFile = (f, made, reads = briefReads(made), extra = {}) => transcriptOf(f, made, { prompt: made.prompt, reads: [...reads, ...flaggedReads(f, made)],
  ...(extra.report === null ? {} : { handback: handedBack(extra.report ?? reportOf(made)) }), ...extra });
const codes = verdict => verdict.refusals.map(item => item.code);
// The transcript `file` with `rows` after its prompt, before its Reads.
const inserted = (file, rows) => { const all = readFileSync(file, 'utf8').trim().split('\n'); writeFileSync(file, [...all.slice(0, 2), ...rows.map(row => JSON.stringify(row)), ...all.slice(2)].join('\n') + '\n'); return file; };

test('the PM dispatches with a short prompt naming the brief file; the Reads of that whole file evidence the brief, in one Read or in ranges', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], edits(['src/authz.js']));
  const made = f.brief('security');
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  assert.equal(readFileSync(made.file, 'utf8'), made.brief, 'the kit keeps the brief, briefDigest line included, in the team folder');
  assert.ok(made.file.startsWith(join(f.root, 'reviews/briefs/')) && made.file.endsWith('/security-1.md'), made.file);
  assert.ok(made.prompt.startsWith(`${made.brief.split('\n')[0]}\n`) && made.prompt.includes(made.file) && made.prompt.endsWith(`briefDigest: ${made.record.briefDigest}\n`), made.prompt);
  assert.ok(made.prompt.length * 4 < made.brief.length, `the prompt (${made.prompt.length}) is a fraction of the brief (${made.brief.length})`);
  const verdict = f.judge('security', byFile(f, made));
  assert.deepEqual([verdict.outcome, verdict.refusals], ['accepted', []], JSON.stringify(verdict));
  // A second batch-sized brief read in ranges of ten lines, out of order, is accepted the same.
  fresh(f);
  const again = f.brief('security'), ranged = briefReads(again, 10).reverse();
  assert.ok(ranged.length > 2);
  assert.equal(f.judge('security', byFile(f, again, ranged)).outcome, 'accepted');
});

test('the judging refuses REVIEW_BRIEF_NOT_FOUND a Read of part of the brief file, of a brief edited before the Read, of another file, or with no prompt naming it', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], edits(['src/authz.js']));
  const check = (why, shape) => {
    fresh(f);
    const made = f.brief('security'), verdict = f.judge('security', shape(made));
    assert.equal(verdict.errors, undefined, `${why}: ${JSON.stringify(verdict.errors)}`);
    assert.deepEqual([verdict.outcome, codes(verdict)], ['refused', ['REVIEW_BRIEF_NOT_FOUND']], `${why}: ${JSON.stringify(verdict.refusals)}`);
  };
  check('the Reads stop before the briefDigest line', made => byFile(f, made, briefReads(made, 10).filter(read => !read.result.includes(`\tbriefDigest: ${made.record.briefDigest}`))));
  check('a line in the middle is not read', made => byFile(f, made, briefReads(made, 10).filter((_, i) => i !== 1)));
  check('the brief was edited in its file before the Read', made => {
    const edited = made.brief.replace('Goal of US-01', 'Goal of nothing');
    writeFileSync(made.file, edited);
    return byFile(f, made, [{ path: made.file, result: readResult(edited) }]);
  });
  check('two Reads give one line differently', made => byFile(f, made, [...briefReads(made), { path: made.file, input: { offset: 3, limit: 1 }, result: '3\tsomething else' }]));
  check('a copy of the brief at another path is read', made => {
    const copy = join(f.base, 'copy-of-brief.md');
    writeFileSync(copy, made.brief);
    return transcriptOf(f, made, { prompt: made.prompt.replace(made.file, copy), reads: [{ path: copy, result: readResult(made.brief) }, ...flaggedReads(f, made)] });
  });
  check('the prompt names neither the brief nor its file', made => byFile(f, made, briefReads(made), { prompt: 'Review the batch.' }));
  check('the Read of the brief file failed', made => byFile(f, made, [{ path: made.file, error: true }]));
});

test('no line of a brief is longer than the Read tool returns: an unchanged diff line is cut and says so, a changed one is folded with nothing dropped', async t => {
  const f = live(t);
  const css = `.welcome{${'color:red;'.repeat(3800)}}`, added = `export const table = '${'x'.repeat(4500)}';`;
  mkdirSync(join(f.product, 'src'), { recursive: true });
  writeFileSync(join(f.product, 'src/authz.js'), `// head\n${css}\n// tail\n`);
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'a minified line');
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], { 'src/authz.js': `// head changed\n${css}\n// tail\n${added}\n` });
  const made = f.brief('security');
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const long = made.brief.split('\n').filter(line => line.length > 1000);
  assert.deepEqual(long, [], 'every line of the brief fits');
  assert.ok(!made.brief.includes(css.slice(0, 1000)) && made.brief.includes(`${` ${css}`.slice(0, 200)} [unchanged line cut: 200 of its ${css.length + 1} characters shown]`), 'the unchanged context line is cut with a marker');
  assert.ok(made.brief.replace(/\n↪ /g, '').includes(`+${added}`), 'the added line is folded, every character kept');
  assert.match(made.brief, /longer than 1000 characters is folded/);
  assert.equal(f.judge('security', byFile(f, made, briefReads(made, 25))).outcome, 'accepted', 'the folded brief is read back whole');
});

test('a dispatch whose prompt names only the brief file is waited for, and alone is judged; review-brief prints the short prompt', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], edits(['src/authz.js']));
  const made = f.brief('security'), pointer = `Read ${made.file} whole and follow it.`;
  const stopped = byFile(f, made, briefReads(made), { prompt: pointer, report: null, session: 'session-1' });
  const waiting = refusal(f.noAnswer('security', 'it never answered'));
  assert.ok(waiting?.reason.includes(realpathSync(stopped)), `--no-answer waits for the dispatch that names the file: ${waiting?.reason}`);
  const later = refusal(f.judge('security', byFile(f, made, briefReads(made), { prompt: pointer, session: 'session-2' })));
  assert.ok(later?.reason.includes(realpathSync(stopped)) && /began before this transcript/.test(later.reason), later?.reason);
  const judged = f.judge('security', stopped);
  assert.deepEqual([judged.outcome, codes(judged)], ['refused', ['REVIEW_NO_REPORT']], 'the file carried the brief: only the report is missing');
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'review-brief', '--reviewer', 'security', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const second = JSON.parse(f.read(REVIEW_FILE('security'))).entries.at(-1), file = join(f.root, 'reviews/briefs', second.runId, 'security-2.md');
  assert.ok(cli.stdout.includes(file) && cli.stdout.endsWith(`briefDigest: ${second.briefDigest}\n`) && !cli.stdout.includes('## Protocol'), cli.stdout);
});

test('a carriage return from a CRLF file or a command output is shown as ␍, so the brief reads back from its file and is accepted', async t => {
  const f = live(t, { commands: [...COMMANDS, "printf 'crlf out\\r\\n'"] });
  mkdirSync(join(f.product, 'src'), { recursive: true });
  writeFileSync(join(f.product, 'src/authz.js'), '\ufeff// head\r\nkept\r\nend\r\n');
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'a CRLF file');
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], { 'src/authz.js': '\ufeff// head changed\r\nkept\r\nmid\rline\r\r\nend\r\n' });
  const made = f.brief('security');
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  assert.ok(!made.brief.includes('\r'), 'no carriage return is left in the brief');
  for (const shown of ['+\ufeff// head changed\u240d\n', ' kept\u240d\n', '+mid\u240dline\u240d\u240d\n', 'crlf out\u240d\n']) assert.ok(made.brief.includes(shown), JSON.stringify(shown));
  assert.match(made.brief, /A carriage return in the text below, .* is shown as \u240d\./);
  const verdict = f.judge('security', byFile(f, made));
  assert.deepEqual([verdict.outcome, verdict.refusals], ['accepted', []], JSON.stringify(verdict));
  fresh(f);
  const inline = f.judge('security', transcriptOf(f, f.brief('security')));
  assert.deepEqual([inline.outcome, inline.refusals], ['accepted', []], 'the same brief carried in the prompt is accepted too');
});

test('a brief carried in the prompt counts only with its heading on a line of its own, so the waiting rule sees every transcript the judging accepts', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], edits(['src/authz.js']));
  const made = f.brief('security'), verdict = f.judge('security', transcriptOf(f, made, { prompt: `Brief: ${made.brief}` }));
  assert.deepEqual([verdict.outcome, codes(verdict)], ['refused', ['REVIEW_BRIEF_NOT_FOUND']], JSON.stringify(verdict.refusals));
  fresh(f);
  const third = f.brief('security'), stopped = transcriptOf(f, third, { prompt: `Brief:\n${third.brief}`, report: null, session: 'session-1' });
  const waiting = refusal(f.judge('security', transcriptOf(f, third, { prompt: `Brief:\n${third.brief}`, session: 'session-2' })));
  assert.ok(waiting?.reason.includes(realpathSync(stopped)) && /began before this transcript/.test(waiting.reason), waiting?.reason);
});

test('the brief returned by a Bash cat or written in an assistant text block is not a Read of its file', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], edits(['src/authz.js']));
  const check = (why, rows) => {
    fresh(f);
    const made = f.brief('security'), verdict = f.judge('security', inserted(byFile(f, made, []), rows(made)));
    assert.deepEqual([verdict.outcome, codes(verdict)], ['refused', ['REVIEW_BRIEF_NOT_FOUND']], `${why}: ${JSON.stringify(verdict.refusals)}`);
  };
  check('a Bash cat of the file', made => [
    { type: 'assistant', message: { id: 'msg_cat', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_cat', name: 'Bash', input: { command: `cat -n ${made.file}`, file_path: made.file } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_cat', content: readResult(made.brief) }] } }]);
  check('the brief in an assistant text block', made => [
    { type: 'assistant', message: { id: 'msg_text', role: 'assistant', content: [{ type: 'text', text: readResult(made.brief) }] } }]);
});
