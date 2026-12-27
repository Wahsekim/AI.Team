// The rotation of a deployed team's logs (scripts/rotate.mjs, src/rotate/): what moves, what no reader can lose, and what stops it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { digest } from '../src/loop/contracts.mjs';
import { memorySlice, lastLines, lifecycleSlice } from '../src/pm-start/digest.mjs';
import { unboundLimits } from '../src/router-worker/switch.mjs';
import { proposeSetup, confirmSetup, unusedSetup, usedLine } from '../src/router-worker/setup.mjs';
import { upkeepWarnings } from '../src/router-worker/upkeep.mjs';
import { recordedAttestations } from '../src/router-worker/monitoring.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { outsideBrief } from '../src/router-worker/review-periodic.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { planRotation, writeRotation } from '../src/rotate/apply.mjs';
import { datedName } from '../src/rotate/names.mjs';
import { ticket, live as liveTeam, runBatch, edits, codeReviewed } from './fixtures/router-worker/review.mjs';

const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, ''), LC = 'agents/lifecycle.md', PD = 'pm-decisions.md', PM = 'memory/pm.md', ARCHIVE = 'agents/archive';
const NNN = n => String(n).padStart(3, '0'), day = n => `2026-11-${String(1 + n % 28).padStart(2, '0')}`, PAD = 'x'.repeat(500);
const entry = (n, { status = 'completed', role = 'exec', pad = PAD } = {}) => [`## [${NNN(n)}] Worker (${role}) - ${day(n)}T10:00:00Z`, `- Ticket: T-${n}`, `- Brief: ${pad}`, '- Method: none', '- Estimated tokens: 1000',
  `- Status: ${status}`, ...(status === 'completed' ? ['- Completed: 2026-11-28T10:00:00Z', '- Tokens: 1000', '- Outcome: done'] : []), '', ''].join('\n');
const entries = (from, to, options = {}) => Array.from({ length: to - from + 1 }, (_, i) => entry(from + i, options[from + i])).join('');
const attested = run => `- Monitoring attestation ${run}: observer=pm; interval=2026-11-01T10:00:00Z/2026-11-01T11:00:00Z; coverage=attended; q3Events=0; q4Events=0\n\n`;
const batch = (run, from, to) => `### BATCH 2026-11-20 ${run} — 2 iterations\n${Array.from({ length: to - from + 1 }, (_, i) => `## [${NNN(from + i)}] iter ${i + 1} — passed`).join('\n')}\n`;
// The records by which the kit takes each run as reconciled.
const messageOf = run => `## 2026-11-20 — run-n-rounds batch ${run} (N=1, dispatched 1, halt: count-complete)\n\n- iter1 done`, resultOf = run => ({ runId: run, mainSessionTodo: { messagesLogBlock: messageOf(run) } });
const closedOf = run => { const body = { schemaVersion: 1, stage: 'batch-closed', runId: run, returnDigest: digest(resultOf(run)) }; return { ...body, digest: digest(body) }; };
const reconciled = (...runs) => ({ 'messages/2026-11-20.md': `${runs.map(messageOf).join('\n\n')}\n`, ...Object.fromEntries(runs.flatMap(run => [[`batches/${run}/after.json`, JSON.stringify(closedOf(run))], [`batches/${run}/return.json`, JSON.stringify(resultOf(run))]])) });
const lifecycle = (next, body) => `# Agent Lifecycle Log\n\n## Counter\n\nNext NNN to assign: **${NNN(next)}**\n\nMethod required from: [001]\n\nReview entries required from: 2026-11-01\n\n---\n\n${body}`;
const HEADER = '# PM Decisions\n\nTerse ledger.\n\n---\n\n';
const decision = n => `${day(n)} decision ${n} ${'y'.repeat(300)}\n`, decisions = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => decision(from + i)).join('');
const block = n => `## 2026-10-${String(n).padStart(2, '0')} - cycle ${NNN(n)}\n\n### State\n- ${'z'.repeat(2500)}\n\n`;
const memory = (counters = '', blocks = 3) => `# PM Memory\n\n## Counters\n\n\`\`\`yaml\nfeature_cycles_since_hardening: 0\n${counters}\`\`\`\n\n---\n\n${Array.from({ length: blocks }, (_, i) => block(i + 1)).join('')}`;
const SMALL = { [LC]: lifecycle(3, entries(1, 2)), [PD]: `${HEADER}${decisions(1, 3)}`, [PM]: memory() };

function team(t, files = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rotate-'))); t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  for (const [path, text] of Object.entries({ ...SMALL, ...files })) put(path, text);
  const read = path => readFileSync(join(root, path), 'utf8');
  const run = (...flags) => { const done = spawnSync('node', [join(KIT, 'scripts/rotate.mjs'), '--instance', root, ...flags], { encoding: 'utf8' }); return { code: done.status, out: done.stdout, err: done.stderr }; };
  const written = (...flags) => { const done = run('--write', ...flags); assert.equal(done.code, 0, done.err + done.out); return done.out; };
  const archives = (prefix = '') => existsSync(join(root, ARCHIVE)) ? readdirSync(join(root, ARCHIVE)).filter(name => name.startsWith(prefix)).sort() : [];
  const archived = prefix => { const names = archives(prefix); assert.equal(names.length, 1, names.join()); return read(join(ARCHIVE, names[0])); };
  const all = () => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => { const path = join(item.parentPath, item.name); return [path, readFileSync(path, 'utf8')]; }));
  const refused = (pattern, ...flags) => { const before = all(), done = run(...flags); assert.equal(done.code, 2, done.out); assert.match(done.err, pattern); assert.equal(done.err.trim().split('\n').length, 1, 'one line'); assert.deepEqual(all(), before, 'nothing is written'); };
  return { root, put, read, run, written, archives, archived, all, refused };
}
const lifecycleChecks = root => spawnSync('bash', [join(KIT, 'scripts/validate-team.sh'), '--mode', 'deployment', root], { encoding: 'utf8' }).stdout.split('\n').filter(line => / - lifecycle-/.test(line));
const numbers = text => [...text.matchAll(/^## \[(\d+)\]/gm)].map(found => Number(found[1]));
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test('logs under their caps are left alone, and a dry run over the cap prints the plan and changes no byte', t => {
  const small = team(t), before = small.all();
  for (const flags of [[], ['--write']]) { const done = small.run(...flags); assert.equal(done.code, 0, done.err); assert.match(done.out, /No log is over its cap/); assert.deepEqual(small.all(), before); }
  const f = team(t, { [LC]: lifecycle(201, entries(1, 200)) }), was = f.all(), done = f.run();
  assert.equal(done.code, 0, done.err); assert.deepEqual(f.all(), was);
  assert.match(done.out, /agents\/lifecycle\.md: \d+ bytes, \d+ lines, cap 100000\n {2}moves 190 entries, \d+ lines, \d+ bytes to agents\/archive\/lifecycle-n000001_000190\.md\n/);
  assert.match(done.out, /pm-decisions\.md: \d+ bytes, \d+ lines, cap 100000: left alone/); assert.match(done.out, /nothing was written.*--write/);
  assert.ok(done.out.length < 3000, 'the output is bounded');
});

test('lifecycle: closed entries move byte-identical, the last ten stay, and the live file passes the validator', t => {
  const body = entries(1, 200), text = lifecycle(201, body), f = team(t, { [LC]: text });
  f.written();
  const live = f.read(LC), moved = f.archived('lifecycle-n000001_000190.md'), head = text.slice(0, text.length - body.length);
  assert.equal(head + moved + live.slice(head.length), text, 'the archive and the live file are the log, cut once'); assert.ok(live.startsWith(head), 'counter and markers untouched');
  assert.deepEqual(numbers(live), range(191, 200)); assert.deepEqual(lifecycleSlice(live).entries, lifecycleSlice(text).entries);
  const checks = lifecycleChecks(f.root); assert.ok(checks.length >= 5); assert.deepEqual(checks.filter(line => !line.startsWith('PASS')), []);
  const after = f.all(); assert.match(f.written(), /No log is over its cap/); assert.deepEqual(f.all(), after, 'a rerun changes nothing');
});

test('lifecycle: an open entry holds back everything after it, is named, and still closes with the kit\'s command', t => {
  for (const status of ['spawned', 'running']) {
    const f = team(t, { [LC]: lifecycle(251, entries(1, 250, { 50: { status } })) });
    assert.match(f.written(), /entry \[050\] is open and holds back 191 entries/);
    assert.deepEqual(numbers(f.read(LC)), range(50, 250));
    const closed = spawnSync('node', [join(KIT, 'scripts/lifecycle-entry.mjs'), 'close', '--instance', f.root, '--entry', '050', '--status', 'completed', '--tokens', '1100', '--outcome', 'done late', '--progress', 'yes'], { encoding: 'utf8' });
    assert.equal(closed.status, 0, closed.stderr); assert.match(f.read(LC), /- Variance: \+10%/);
  }
  const held = team(t, { [LC]: lifecycle(251, entries(1, 250, { 1: { status: 'running' } })) }), before = held.all();
  assert.match(held.written(), /nothing can move: entry \[001\] is open and holds back 240 entries/); assert.deepEqual(held.all(), before);
});

test('lifecycle: a BATCH block is never cut, and the last one stays with all that follows it', t => {
  const inside = team(t, { [LC]: lifecycle(216, `${entries(1, 200)}${batch('rw-1', 201, 212)}${attested('rw-1')}${entries(213, 215)}`), ...reconciled('rw-1') });
  inside.written(); assert.ok(inside.read(LC).includes(batch('rw-1', 201, 212))); assert.deepEqual(numbers(inside.read(LC)), range(201, 215), 'the tenth entry from the end is inside the block');
  const last = team(t, { [LC]: lifecycle(241, `${entries(1, 200)}${batch('rw-1', 201, 203)}${attested('rw-1')}${entries(204, 220)}${batch('rw-2', 221, 222)}${attested('rw-2')}${entries(223, 240)}`), ...reconciled('rw-1', 'rw-2') });
  last.written(); assert.deepEqual(numbers(last.read(LC)), range(221, 240)); assert.equal(recordedAttestations(last.root, 'rw-1').length, 1, 'an attestation in the archive is still read once');
  assert.deepEqual(lifecycleChecks(last.root).filter(line => !line.startsWith('PASS')), []);
});

test('lifecycle: the block of a run that is not shown to be finished stays with all that follows it, and the plan says why', t => {
  const body = first => lifecycle(241, `${entries(1, 200)}${batch('rw-1', 201, 203)}${first}${entries(204, 220)}${batch('rw-2', 221, 222)}${attested('rw-2')}${entries(223, 240)}`), both = reconciled('rw-1', 'rw-2'), without = (...paths) => Object.fromEntries(Object.entries(both).filter(([path]) => !paths.includes(path)));
  const cases = [['no attestation', '', both, /has no attestation/], ['no return record and no message block', attested('rw-1'), reconciled('rw-2'), /has no return record \(batches\/rw-1\/return\.json\)/],
    ['no return record', attested('rw-1'), without('batches/rw-1/return.json'), /has no return record/], ['a return record nothing seals', attested('rw-1'), without('batches/rw-1/after.json'), /has a return record that its close does not confirm/],
    ['no day file', attested('rw-1'), without('messages/2026-11-20.md'), /has a day file under messages\/ that cannot be read/], ['no message block', attested('rw-1'), { ...both, 'messages/2026-11-20.md': `${messageOf('rw-2')}\n` }, /is not reconciled/]];
  for (const [name, first, records, why] of cases) {
    const f = team(t, { [LC]: body(first), ...records }), out = f.written();
    assert.match(out, new RegExp(`run rw-1 ${why.source}.* holds back 20 entries`), name); assert.deepEqual(numbers(f.read(LC)), range(201, 240), name);
  }
});

const sha = letter => `sha256:${letter.repeat(64)}`, AT = 'by its code, typed at an interactive terminal';
const limitsLine = (date, limits, word = 'LIMITS CHANGED') => `${date} ${word}: a -> b; proposal ${sha('2')} was confirmed ${AT}; limits ${limits}.\n`;
const profile = (limits, status = 'live') => JSON.stringify({ mode: 'router-worker', status, limits });

test('pm-decisions: the tail and the newest limits line stay, in order, and the limits stay bound', t => {
  const limits = { maxTickets: 2 }, newest = limitsLine('2026-11-04', digest(limits)), older = limitsLine('2026-11-02', sha('3')), notes = [decisions(1, 40), decisions(41, 400)];
  const text = `${HEADER}${older}${notes[0]}${newest}${notes[1]}`, f = team(t, { [PD]: text, 'profiles/team-mode.json': profile(limits) });
  assert.equal(unboundLimits(f.root), null); f.written();
  const live = f.read(PD), [name] = f.archives('pm-decisions-archive-'), moved = f.archived('pm-decisions-archive-'), record = live.slice(HEADER.length).split('\n')[0];
  assert.match(record, new RegExp(`^Rotated \\d{4}-\\d{2}-\\d{2}: \\d+ lines moved to agents/archive/${name}\\.$`));
  assert.ok(live.startsWith(`${HEADER}${record}\n${newest}`)); assert.equal(unboundLimits(f.root), null);
  const tail = live.slice(`${HEADER}${record}\n${newest}`.length);
  assert.ok(text.endsWith(tail) && tail.length <= 30000 && tail.length > 29000, `${tail.length}`); assert.ok(tail.startsWith('2026-'), 'cut at a line start');
  assert.equal(moved, `${older}${notes[0]}${notes[1].slice(0, -tail.length)}`); assert.deepEqual(lastLines(live), lastLines(text));
  const after = f.all(); f.written(); assert.deepEqual(f.all(), after);
});

test('pm-decisions: never fewer than the last 20 lines that are not blank, however long they are', t => {
  const long = n => `${day(n)} long ${n} ${'w'.repeat(4000)}\n\n`, text = `${HEADER}${Array.from({ length: 30 }, (_, i) => long(i)).join('')}`, f = team(t, { [PD]: text });
  f.written(); const live = f.read(PD); assert.deepEqual(lastLines(live), lastLines(text)); assert.equal(lastLines(live.slice(HEADER.length), 100).length, 21, 'the record of the rotation and 20 lines');
  const after = f.all(); f.written(); assert.deepEqual(f.all(), after);
  const all = team(t, { [PD]: `${HEADER}${Array.from({ length: 20 }, (_, i) => `${day(i)} ${'v'.repeat(6000)}\n`).join('')}` }), before = all.all();
  assert.match(all.written(), /nothing can move/); assert.deepEqual(all.all(), before);
});

test('pm-decisions: an unused setup confirmation stays usable once, and a used one never comes back', t => {
  const f = team(t, { 'profiles/team-mode.json': profile({}), 'kit.lock': 'x\n', [PD]: HEADER }); symlinkSync(KIT, join(f.root, 'kit'));
  const confirm = commands => { const options = { teamRoot: realpathSync(KIT), instanceRoot: f.root, commands }, { digest: code } = proposeSetup(options); assert.equal(confirmSetup({ ...options, confirm: code, atTerminal: true }).stage, 'setup-confirmed'); return code; };
  const used = confirm(['make used']), use = usedLine('2026-11-02T00:00:00Z', 'rw-1', [{ id: 'T-1', setupCommands: ['make used'] }], used);
  f.put(PD, f.read(PD) + use); const open = confirm(['make open']);
  assert.deepEqual([unusedSetup(f.root, ['make used']), unusedSetup(f.root, ['make open'])], [null, open]);
  f.put(PD, f.read(PD) + decisions(1, 400)); f.written();
  assert.deepEqual([unusedSetup(f.root, ['make used']), unusedSetup(f.root, ['make open'])], [null, open]);
  assert.doesNotMatch(f.read(PD), /make used/); assert.match(f.archived('pm-decisions-archive-'), /CONFIRMED: .*make used[^]*RUNS SETUP COMMANDS for T-1/);
  f.put(PD, f.read(PD) + usedLine('2026-11-29T00:00:00Z', 'rw-2', [{ id: 'T-2', setupCommands: ['make open'] }], open));
  assert.equal(unusedSetup(f.root, ['make open']), null);
});

test('pm-decisions: lines of an unfinished review, of open escalations and of the open outside review stay one by one', t => {
  const escalated = (id, run) => `2026-11-01 ESCALATED ${id}: ticket T was rejected in batch ${run}\n`, final = run => `2026-11-01 REVIEW ${run} code FINAL (resolve): passed none.\n`;
  const outside = id => `2026-11-01 OUTSIDE REVIEW ${id} code ACCEPTED (attempt 1).\n`;
  const esc = (id, run) => ({ id, ticket: 'T', kind: 'second-rejection', runIds: [run], findings: [], at: '2026-11-01T00:00:00Z' }), lifted = id => ({ id, atTerminal: true, escalationDigest: digest(esc(id, id === 'E-done' ? 'rw-done' : 'rw-open')) });
  const lines = [escalated('E-done', 'rw-done'), final('rw-done'), escalated('E-lifted', 'rw-open'), final('rw-open'), escalated('E-open', 'rw-done'), outside('outside-1'), outside('outside-2')];
  const f = team(t, { [PD]: `${HEADER}${lines.map((line, i) => line + decision(i)).join('')}${decisions(10, 400)}`,
    'reviews/escalations.jsonl': [esc('E-done', 'rw-done'), esc('E-lifted', 'rw-open'), esc('E-open', 'rw-done')].map(line => JSON.stringify(line) + '\n').join(''), 'reviews/acknowledged.jsonl': ['E-done', 'E-lifted'].map(id => JSON.stringify(lifted(id)) + '\n').join(''),
    'batches/rw-done/reviews.json': JSON.stringify({ runId: 'rw-done', entries: [], reviews: { code: { reviewer: 'code', state: 'final' } } }),
    'batches/rw-open/reviews.json': JSON.stringify({ runId: 'rw-open', entries: [], reviews: { code: { reviewer: 'code', state: 'final', intent: { event: 'abort' } } } }) });
  f.written();
  const kept = f.read(PD).slice(HEADER.length).split('\n').slice(1, 4).map(line => `${line}\n`);
  assert.deepEqual(kept, [lines[2], lines[3], lines[4]]);
  assert.ok(f.archived('pm-decisions-archive-').startsWith(`${lines[0]}${decision(0)}${lines[1]}${decision(1)}${decision(2)}`));
});

test('pm-decisions: in a team at work, the lines of the open outside review stay, and the limits stay bound', async t => {
  const f = liveTeam(t), { open } = await runBatch(f, [ticket('T-01', ['src/list/a.js'])], edits(['src/list/a.js'])); codeReviewed(f); assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  mkdirSync(join(f.product, 'docs'), { recursive: true }); writeFileSync(join(f.product, 'docs/early.md'), 'ok\n'); git(f.product, 'add', '--', 'docs/early.md'); git(f.product, 'commit', '-q', '-m', 'add by hand');
  const made = outsideBrief({ ...f.common, reviewer: 'code', commits: [git(f.product, 'rev-parse', 'HEAD').trim()] }); assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const { id } = JSON.parse(readFileSync(join(f.root, 'rw-outside-review-code.json'), 'utf8')), path = join(f.root, PD), line = outside => `2026-11-01 OUTSIDE REVIEW ${outside} security NOT TRIGGERED.\n`;
  writeFileSync(path, `${readFileSync(path, 'utf8')}${line(id)}${line('outside-2000-01-01T00-00-00-000Z')}${decisions(1, 400)}`);
  for (const [log, text] of [[LC, SMALL[LC]], [PM, SMALL[PM]]]) { mkdirSync(dirname(join(f.root, log)), { recursive: true }); writeFileSync(join(f.root, log), text); }
  const done = spawnSync('node', [join(KIT, 'scripts/rotate.mjs'), '--instance', f.root, '--write'], { encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr); assert.match(done.stdout, /1 line\(s\) for the limits in force.*1 line\(s\) for the open outside review/);
  const kept = readFileSync(path, 'utf8'); assert.ok(kept.includes(line(id))); assert.ok(!kept.includes('outside-2000')); assert.equal(unboundLimits(f.root), null);
});

test('pm-decisions: a team that is not live keeps its MODE SWITCH line', t => {
  const line = '2026-11-01 MODE SWITCH: router-worker to an earlier team.\n';
  const gone = team(t, { [PD]: `${HEADER}${line}${decisions(1, 400)}` }); gone.written(); assert.ok(gone.read(PD).includes(line));
  const live = team(t, { [PD]: `${HEADER}${line}${decisions(1, 400)}`, 'profiles/team-mode.json': profile({}) }); live.written(); assert.ok(!live.read(PD).includes(line));
});

test('memory: counters, undated sections and the last two dated blocks stay, and pm-start prints the same slice', t => {
  const text = memory('last_coaching_lifecycle_entry: none\n', 20).replace('## 2026-10-05', '## Pending tracker sync\n\n- T-9\n\n## 2026-10-05'), f = team(t, { [PM]: text });
  const start = () => { const done = spawnSync('node', [join(KIT, 'scripts/pm-start.mjs'), '--instance', f.root], { encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr); return done.stdout.split(/^## memory\/pm\.md .*\n/m)[1]; };
  const printed = start(); f.written(); assert.equal(start(), printed); assert.ok(printed.includes('cycle 020'));
  const live = f.read(PM), slice = memorySlice(live); assert.equal(slice.total, 2); assert.equal(slice.counters, memorySlice(text).counters); assert.ok(live.includes('## Pending tracker sync\n\n- T-9\n\n## 2026-10-19'));
  assert.equal(f.archived('pm-archive-'), range(1, 18).map(block).join(''));
});

test('counters that name an archived entry are printed as information, never refused, and the kit still finds the entry', t => {
  const f = team(t, { [LC]: lifecycle(201, entries(1, 200)), [PM]: memory('last_coaching_lifecycle_entry: [012]\nlast_audit_lifecycle_entry: none\nlast_hardening_reset_entry: "[195]"\n') });
  const out = f.written();
  assert.match(out, /last_coaching_lifecycle_entry names \[012\], now only in an archive/); assert.match(out, /Method required from names \[001\], now only in an archive/); assert.doesNotMatch(out, /last_hardening_reset_entry names|last_audit/);
  assert.deepEqual(upkeepWarnings(f.root), []);
});

test('an archive named by dates or by bare numbers does not stop the next one, and the readers see the entries in time order', t => {
  const old = (from, to) => entries(from, to, Object.fromEntries(range(from, to).map(n => [n, { pad: 'old' }])));
  const f = team(t, { [LC]: lifecycle(221, entries(21, 220)), [`${ARCHIVE}/lifecycle-2026-10-01_2026-10-20.md`]: old(1, 10), [`${ARCHIVE}/lifecycle-011_020.md`]: old(11, 20).replace('- Status: completed', '- Lessons: L01\n- Status: completed'), 'agents/lessons.md': '# Lessons\n\n## Index\n\n- L01 - active - one\n' });
  f.put(LC, f.read(LC).replace('- Status: completed', '- Lessons: L01\n- Status: completed'));
  f.written();
  const names = f.archives('lifecycle-'); assert.equal(names.at(-1), 'lifecycle-n000021_000210.md');
  const globbed = spawnSync('bash', ['-c', 'printf "%s\\n" "$1"/lifecycle-*.md', '_', join(f.root, ARCHIVE)], { encoding: 'utf8' }).stdout.trim().split('\n'); assert.ok(globbed.at(-1).endsWith(names.at(-1)), 'the order lessons-stats.sh reads them in');
  const stats = spawnSync('bash', [join(KIT, 'scripts/lessons-stats.sh'), f.root], { encoding: 'utf8' }).stdout; assert.match(stats, /L01.*\[?021/);
});

test('refusals name the fix and write nothing', t => {
  const over = { [LC]: lifecycle(201, entries(1, 200)) };
  for (const file of ['rw-batch.json', 'rw-batch-after.json']) for (const flags of [[], ['--write']]) team(t, { ...over, [file]: '{}' }).refused(/a batch is open/i, ...flags);
  const gone = team(t, over); rmSync(join(gone.root, PM)); gone.refused(/memory\/pm\.md is missing/, '--write');
  const shapes = { 'no entry': [LC, `${lifecycle(1, '')}${PAD.repeat(250)}\n`], 'a header with no number': [LC, lifecycle(201, entries(1, 200).replace('## [100]', '## [1OO]'))], 'numbers that go back': [LC, lifecycle(201, entries(1, 200).replace('## [100]', '## [007]'))],
    'a heading between entries': [LC, lifecycle(201, entries(1, 200).replace('## [100]', '## Rules\n\n## [100]'))], 'a counter that would move': [LC, `# Log\n\n${entries(1, 100)}Next NNN to assign: 201\n\n${entries(101, 200)}`],
    'a batch header with no run': [LC, lifecycle(201, entries(1, 200).replace('## [100]', '### BATCH\n## [100]'))], 'no dated line': [PD, `${HEADER}${'- a line with no date\n'.repeat(6000)}`],
    'no dated block': [PM, `# PM Memory\n\n${'- note\n'.repeat(7000)}`], 'a counter in a dated block': [PM, memory('', 20).replace('### State', 'last_coaching_lifecycle_entry: [002]\n### State')] };
  for (const [name, [path, text]] of Object.entries(shapes)) { const f = team(t, { [path]: text }); f.refused(new RegExp(path.replaceAll('.', '\\.')), '--write'); assert.match(f.run().err, /: /, name); }
  const taken = team(t, { ...over, [`${ARCHIVE}/lifecycle-n000001_000190.md`]: 'something else\n' }); taken.refused(/lifecycle-n000001_000190\.md exists with other content/, '--write');
  const later = team(t, { ...over, [`${ARCHIVE}/lifecycle-old.md`]: 'x\n' }); later.refused(/would not sort after agents\/archive\/lifecycle-old\.md.*rename/i, '--write');
  const usage = spawnSync('node', [join(KIT, 'scripts/rotate.mjs'), '--write'], { encoding: 'utf8' }); assert.equal(usage.status, 1); assert.match(usage.stderr, /usage: /);
});

test('a rotation cut off after its archive was written is finished by the next run, also when the log grew since', t => {
  const files = { [LC]: lifecycle(201, entries(1, 200)), [PD]: `${HEADER}${limitsLine('2026-11-01', sha('4'))}${decisions(1, 400)}`, [PM]: memory('', 20) };
  const clean = team(t, files); clean.written();
  const planted = Object.fromEntries(clean.archives().map(name => [`${ARCHIVE}/${name}`, clean.read(`${ARCHIVE}/${name}`)])); assert.equal(Object.keys(planted).length, 3);
  const cut = team(t, { ...files, ...planted }); cut.written();
  for (const path of [LC, PD, PM]) assert.equal(cut.read(path), clean.read(path)); assert.deepEqual(cut.archives(), clean.archives());
  const after = cut.all(); cut.written(); assert.deepEqual(cut.all(), after);
  const grown = team(t, { ...files, ...planted, [LC]: lifecycle(206, entries(1, 205)), [PD]: files[PD] + decisions(401, 420) }); grown.written();
  assert.deepEqual(grown.archives(), clean.archives(), 'no second archive holds the same entries'); assert.deepEqual(numbers(grown.read(LC)), range(191, 205)); assert.ok(grown.read(PD).endsWith(decisions(401, 420)));
});

const planted = (name, text) => ({ [`${ARCHIVE}/${name}`]: text }), datedArchive = text => datedName('pm-decisions-archive-', text.match(/[^\n]*\n/g), /^(\d{4}-\d{2}-\d{2}) /);
const setupLines = () => { const { digest: code, commandsDigest } = proposeSetupOf(['make used']); return { confirmed: `2026-11-01 SETUP COMMANDS CONFIRMED: 1 command(s) for the next batch that runs them (make used); proposal ${code} was confirmed ${AT}; commands ${commandsDigest}.\n`, use: usedLine('2026-11-02T00:00:00Z', 'rw-1', [{ id: 'T-1', setupCommands: ['make used'] }], code) }; };
const proposeSetupOf = commands => { const body = { schemaVersion: 1, stage: 'setup-proposed', commands, covers: 'the next batch that runs these commands, and no other', commandsDigest: digest(commands) }; return { ...body, digest: digest(body) }; };

test('pm-decisions: an archive no rotation of this log would have written is refused, and a spent setup confirmation stays spent', t => {
  const { confirmed, use } = setupLines(), text = `${HEADER}${confirmed}${use}${decisions(1, 400)}`;
  const f = team(t, { [PD]: text, ...planted(datedArchive(use), use) }); assert.equal(unusedSetup(f.root, ['make used']), null);
  f.refused(/exists with other content.*remove that archive/, '--write'); assert.equal(unusedSetup(f.root, ['make used']), null);
  const skipped = `${decision(1)}${decision(3)}`; team(t, { [PD]: `${HEADER}${decisions(1, 400)}`, ...planted(datedArchive(skipped), skipped) }).refused(/exists with other content/, '--write');
  const renamed = decisions(1, 3); team(t, { [PD]: `${HEADER}${decisions(1, 400)}`, ...planted('pm-decisions-archive-by-hand.md', renamed) }).refused(/exists with other content/, '--write');
});

test('lifecycle: an archive that holds other entries than its name says, or half an entry, is refused', t => {
  const log = { [LC]: lifecycle(121, entries(1, 120, Object.fromEntries(range(1, 120).map(n => [n, { pad: 'x'.repeat(1000) }])))) }, big = n => entry(n, { pad: 'x'.repeat(1000) });
  for (const [name, text] of [['lifecycle-n000001_000110.md', big(2)], ['lifecycle-n000002_000002.md', big(2)], ['lifecycle-n000001_000110.md', big(1)], ['lifecycle-n000001_000001.md', big(1).split('\n').slice(0, 3).join('\n') + '\n']]) team(t, { ...log, ...planted(name, text) }).refused(/exists with other content/, '--write');
  team(t, { ...log, ...planted('lifecycle-011_020.md', entries(11, 20)) }).refused(/entry \[011\] stands in .*lifecycle-011_020\.md and in the log/, '--write');
});

test('the writer refuses a plan that would lose or revive an authority, whatever cut made it', t => {
  const { confirmed, use } = setupLines(), limits = limitsLine('2026-11-01', sha('4')), escalated = '2026-11-01 ESCALATED E-open: ticket T was rejected in batch rw-1\n', open = entry(195, { status: 'running' });
  const esc = { id: 'E-open', ticket: 'T', kind: 'second-rejection', runIds: ['rw-1'], findings: [], at: '2026-11-01T00:00:00Z' };
  const f = team(t, { [LC]: lifecycle(201, `${entries(1, 194)}${open}${entries(196, 200)}`), [PD]: `${HEADER}${limits}${confirmed}${use}${escalated}${decisions(1, 400)}`, [PM]: memory('last_coaching_lifecycle_entry: none\n', 20), 'reviews/escalations.jsonl': `${JSON.stringify(esc)}\n` });
  const plans = planRotation(f.root, '2026-12-01'), before = f.all();
  const cuts = [[LC, live => live.replace(open, ''), /the numbers skip at \[196\]/], [LC, live => live.slice(0, live.indexOf(open)), /counter/], [LC, live => live.replace('**201**', '**202**'), /counter/], [LC, live => live.replace('- Status: running', '- Status: completed'), /entry \[195\] is open/],
    [LC, live => live.replace('## [191]', '## [190]\n\n## [191]'), /entry \[190\] stands in/], [PD, live => live.replace(limits, ''), /limits/], [PD, live => live.replace(HEADER, HEADER + confirmed), /setup confirmation/], [PD, live => live.replace(escalated, ''), /ESCALATED/],
    [PM, live => live.replace('last_coaching_lifecycle_entry: none\n', ''), /counters/]];
  for (const [path, cut, why] of cuts) {
    const bad = plans.map(plan => plan.path === path ? { ...plan, live: cut(plan.live) } : plan); assert.notDeepEqual(bad, plans, String(why));
    assert.throws(() => writeRotation(f.root, bad), error => error.message.startsWith(`${path}: `) && why.test(error.message), String(why)); assert.deepEqual(f.all(), before, 'nothing is written');
  }
  writeRotation(f.root, plans); assert.notDeepEqual(f.all(), before);
});

test('lifecycle: a counter that is not the last entry + 1, or numbers that skip, stop the rotation', t => {
  team(t, { [LC]: lifecycle(2, entries(1, 120, Object.fromEntries(range(1, 120).map(n => [n, { pad: 'x'.repeat(1000) }])))) }).refused(/counter gives \[002\].*last entry is \[120\].*repair the counter/, '--write');
  const across = entries(1, 190) + entries(192, 201); team(t, { [LC]: lifecycle(202, across) }).refused(/the numbers skip at \[192\], after \[190\]/, '--write');
  team(t, { [LC]: lifecycle(202, entries(1, 195) + entries(197, 201)) }).refused(/the numbers skip at \[197\]/, '--write');
});

test('pm-decisions: only the newest record of a rotation stays, and the older one moves with the next', t => {
  const f = team(t, { [PD]: `${HEADER}${decisions(1, 400)}` }); f.written();
  const [first] = f.archives(), kept = f.read(`${ARCHIVE}/${first}`), left = f.read(PD); assert.equal(left.match(/^Rotated /gm).length, 1);
  f.put(PD, left + decisions(401, 800)); const grown = f.read(PD); f.written();
  const live = f.read(PD), second = f.archives().find(name => name !== first), moved = f.read(`${ARCHIVE}/${second}`), record = live.slice(HEADER.length).split('\n')[0];
  assert.deepEqual(live.match(/^Rotated .*$/gm), [record]); assert.ok(record.includes(second)); assert.equal(f.read(`${ARCHIVE}/${first}`), kept);
  assert.equal(HEADER + moved + live.slice(`${HEADER}${record}\n`.length), grown); assert.ok(moved.startsWith('Rotated '));
  const cut = team(t, { [PD]: grown, ...planted(first, kept), ...planted(second, moved) }); cut.written(); assert.equal(cut.read(PD), live); assert.deepEqual(cut.archives(), f.archives());
});

{
  const same = '2026-11-01 checked, nothing to do\n', long = n => `${day(n)} long ${n} ${'v'.repeat(6000)}\n`, longs = (from, to) => range(from, to).map(long).join('');
  const quiet = '## 2026-10-01 - quiet\n\n- nothing to do\n\n', big = n => block(n).repeat(18), rotations = /^Rotated .*\n/gm;
  const cases = [[PD, HEADER, [same + same + longs(1, 19), same + longs(20, 39), same + longs(40, 59)], 'pm-decisions-archive-'], [PM, memory('', 0), [quiet + quiet + block(2).replace('z', 'z'.repeat(40000)), quiet + big(3), quiet + big(4)], 'pm-archive-']];
  for (const [path, head, grown, prefix] of cases) test(`${path}: a finished rotation is never taken for one that was cut off, however often its lines come back`, t => {
    const f = team(t, { [path]: head }), order = [];
    for (const [turn, more] of grown.entries()) {
      f.put(path, f.read(path) + more); const before = f.read(path); f.written();
      const fresh = f.archives(prefix).filter(name => !order.includes(name)); assert.equal(fresh.length, 1, `${path}, rotation ${turn + 1}`); order.push(...fresh);
      const held = [...order.map(name => f.read(`${ARCHIVE}/${name}`)), f.read(path).replace(rotations, '').slice(head.length)].join('').replace(rotations, '');
      assert.equal(held, grown.slice(0, turn + 1).join(''), `${path}, rotation ${turn + 1}: every line is in one place, in order`);
      const cut = team(t, { [path]: before, ...Object.fromEntries(order.map(name => [`${ARCHIVE}/${name}`, f.read(`${ARCHIVE}/${name}`)])) }); cut.written();
      assert.equal(cut.read(path), f.read(path), `${path}, rotation ${turn + 1}: cut off after its archive, it is finished`); assert.deepEqual(cut.archives(prefix), f.archives(prefix));
    }
    assert.equal(f.read(path).match(rotations).length, 1, 'the newest record alone stays');
  });
}

test('memory: a log with no rule under its counters rotates, and pm-start reads the same slice', t => {
  const text = memory('last_coaching_lifecycle_entry: none\n', 20).replace('---\n\n', ''), f = team(t, { [PM]: text }); f.written();
  const { counters, blocks } = memorySlice(f.read(PM)); assert.deepEqual({ counters, blocks }, { counters: memorySlice(text).counters, blocks: memorySlice(text).blocks });
});

test('lifecycle: a second rotation of entries that differ in their numbers alone goes on', t => {
  const f = team(t, { [LC]: lifecycle(201, entries(1, 200)) }); f.written(); f.put(LC, f.read(LC).replace('**201**', '**401**') + entries(201, 400)); f.written();
  assert.deepEqual(f.archives(), ['lifecycle-n000001_000190.md', 'lifecycle-n000191_000390.md']); assert.deepEqual(numbers(f.read(LC)), range(391, 400));
});

test('pm-decisions: a log that stays over its cap is not rotated again for its record line alone', t => {
  const f = team(t, { [PD]: `${HEADER}${Array.from({ length: 30 }, (_, i) => `${day(i)} ${'v'.repeat(6000)}\n`).join('')}` }); f.written(); const after = f.all();
  assert.match(f.written(), /nothing can move/); assert.deepEqual(f.all(), after);
});

test('in a two-root team the logs of the instance rotate and nothing is written under kit/', t => {
  const f = team(t, { [LC]: lifecycle(201, entries(1, 200)), 'kit.lock': 'x\n' });
  for (const part of ['scripts', 'src', 'config']) cpSync(join(KIT, part), join(f.root, 'kit', part), { recursive: true });
  const kit = () => Object.keys(f.all()).filter(path => path.startsWith(join(f.root, 'kit/'))), before = kit();
  const done = spawnSync('node', ['kit/scripts/rotate.mjs', '--instance', '.', '--write'], { cwd: f.root, encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr); assert.deepEqual(kit(), before); assert.deepEqual(f.archives(), ['lifecycle-n000001_000190.md']);
});
