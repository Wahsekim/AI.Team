// ADR 0011, amendment of 2026-12-15: the PM decides on each candidate of an accepted deepening scan; a queued one becomes at
// most three tickets that name it as origin, and such a ticket is reviewed by the Architect. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, mkdirSync, chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { scanBrief } from '../src/router-worker/review-periodic.mjs';
import { decideCandidate, originDropped, DECISIONS_FILE, ACCEPTANCE, deliveredOf } from '../src/router-worker/scan-decisions.mjs';
import { measuresOf, readScanLog } from '../src/router-worker/measures.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, edits, transcriptOf, codeReviewed } from './fixtures/router-worker/review.mjs';

const KIT = fileURLToPath(new URL('../', import.meta.url));
const SCAN = 'scan-2030-01-01T00-00-00-000Z';
const candidate = (n, extra = {}) => ({ id: `C-${n}`, title: `Candidate ${n}`, problem: 'The same normalisation is written in two files.', change: 'Gather the normalisation behind one module.',
  benefit: 'Locality', blastRadius: 'src/ only', risk: 'Low', acceptance: 'One module holds the normalisation.', files: ['src/shared.js'], location: 'src/shared.js:1', cost: 'S', ...extra });
const sealed = body => ({ ...body, digest: digest(body) });
// A scan line as the kit records it.
function scanLine(f, { id = SCAN, outcome = 'accepted', candidates = [candidate(1), candidate(2)], tokens = null } = {}) {
  mkdirSync(join(f.root, 'reviews'), { recursive: true });
  appendFileSync(join(f.root, 'reviews/scan.jsonl'), JSON.stringify(sealed({ schemaVersion: 1, stage: 'scan-review', id, reviewer: 'architect', attempt: 1, outcome, counted: [],
    tokens, result: outcome === 'accepted' ? (candidates.length ? 'candidates' : 'none') : null, candidates: outcome === 'accepted' ? candidates : [], at: '2030-01-01T00:00:00.000Z' })) + '\n');
  return id;
}
const decide = (f, candidateId, outcome, reason = 'worth doing now', scan = SCAN) => decideCandidate({ ...f.common, scan, candidate: candidateId, outcome, reason });
const decisions = f => f.lines(DECISIONS_FILE);
const origin = (n = 1, scan = SCAN) => ({ origin: { scan, candidate: `C-${n}` } });
const settle = (f, runId) => markNotMetered({ ...f.common, reason: 'fixture', runId });

test('a decision is recorded with a ledger line, and a later one on the same candidate replaces it', t => {
  const f = live(t); scanLine(f);
  const shelved = decide(f, 'C-1', 'shelved', 'later, after the release');
  assert.equal(shelved.errors, undefined, JSON.stringify(shelved.errors));
  assert.equal(shelved.ticket, undefined, 'only a queued candidate prints ticket content');
  const queued = decide(f, 'C-1', 'queued');
  assert.equal(queued.errors, undefined, JSON.stringify(queued.errors));
  assert.deepEqual(decisions(f).map(line => [line.scan, line.candidate, line.outcome, line.reason]), [[SCAN, 'C-1', 'shelved', 'later, after the release'], [SCAN, 'C-1', 'queued', 'worth doing now']]);
  assert.match(f.ledger(), new RegExp(`DEEPENING SCAN ${SCAN} DECISION C-1 \\(Candidate 1\\) SHELVED: later, after the release\\.\\n.*DECISION C-1 \\(Candidate 1\\) QUEUED: worth doing now\\.`));
});

test('a decision is refused, and nothing recorded, for an unknown or refused scan, an unknown candidate, a bad outcome or no reason', t => {
  const f = live(t); scanLine(f); scanLine(f, { id: 'scan-2030-01-02T00-00-00-000Z', outcome: 'refused' });
  for (const [args, pattern] of [
    [['C-1', 'queued', 'why', 'scan-2031-01-01T00-00-00-000Z'], /names no deepening scan/],
    [['C-1', 'queued', 'why', 'scan-2030-01-02T00-00-00-000Z'], /was not accepted/],
    [['C-1', 'queued', 'why', '../scan'], /is not a scan id/],
    [['C-9', 'queued'], /C-9 is not a candidate of scan-2030-01-01T00-00-00-000Z \(C-1, C-2\)/],
    [['C-x', 'queued'], /is not a candidate id/],
    [['C-1', 'done'], /outcome must be queued, rejected or shelved/],
    [['C-1', 'queued', '   '], /Give the reason/],
    [['C-1', 'queued', null], /Give the reason/]]) {
    const refused = refusal(decide(f, ...args));
    assert.equal(refused?.code, 'SCAN_DECISION_REFUSED', JSON.stringify(args));
    assert.match(refused.reason, pattern);
  }
  assert.equal(existsSync(join(f.root, DECISIONS_FILE)), false);
});

test('a reason is bounded and made plain before it is stored', t => {
  const f = live(t); scanLine(f);
  const done = decide(f, 'C-2', 'rejected', `not\nnow ${'x'.repeat(400)}`);
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(done.reason.length, 300);
  assert.ok(done.reason.startsWith('not?now '), done.reason.slice(0, 20));
});

test('queued prints the ticket content the PM completes, with its origin and the fixed acceptance clauses', t => {
  const f = live(t); scanLine(f);
  const { ticket: content } = decide(f, 'C-1', 'queued');
  assert.deepEqual(Object.keys(content).sort(), ['acceptance', 'goal', 'origin', 'title']);
  assert.equal(content.title, 'Candidate 1');
  assert.ok(content.goal.includes('The same normalisation is written in two files.') && content.goal.includes('Gather the normalisation behind one module.'), content.goal);
  assert.deepEqual(content.acceptance, ['One module holds the normalisation.', ...ACCEPTANCE]);
  assert.deepEqual(content.origin, { scan: SCAN, candidate: 'C-1' });
  for (const clause of [/verification commands pass/, /diff of the batch shows no test deleted, newly skipped or loosened, and none left with fewer cases; where the diff is unavailable or does not show the tests, this clause is unproven/, /the diff shows, for each rewrite, the observable behaviour it keeps and the assertion that replaces/, /characterisation test comes first/, /the worker stops and reports/])
    assert.ok(ACCEPTANCE.some(line => clause.test(line)), String(clause));
});

test('before accepts a ticket whose origin is queued, and keeps the origin in the batch record', async t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued');
  const open = await f.before(batchOf(ticket('US-01', ['src/a.js'], origin(1))));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual(open.tickets[0].origin, { scan: SCAN, candidate: 'C-1' });
  assert.deepEqual(open.tickets[0].declared, [`origin:${SCAN}/C-1`]);
});

test('before refuses an origin that names no accepted scan, no candidate of it, or a candidate not queued', async t => {
  const f = live(t); scanLine(f); scanLine(f, { id: 'scan-2030-01-02T00-00-00-000Z', outcome: 'refused' }); decide(f, 'C-2', 'rejected', 'not worth it');
  for (const [given, code, pattern] of [
    [origin(1, 'scan-2031-01-01T00-00-00-000Z'), 'ORIGIN_SCAN_UNKNOWN', /no accepted deepening scan/],
    [origin(1, 'scan-2030-01-02T00-00-00-000Z'), 'ORIGIN_SCAN_UNKNOWN', /no accepted deepening scan/],
    [origin(7), 'ORIGIN_CANDIDATE_UNKNOWN', /C-7 is not a candidate of/],
    [origin(2), 'ORIGIN_NOT_QUEUED', /C-2 of scan-\S+ is rejected, not queued.*scan-decide/],
    [origin(1), 'ORIGIN_NOT_QUEUED', /C-1 of scan-\S+ is undecided, not queued/],
    [{ origin: { scan: SCAN } }, 'ORIGIN_INVALID', /origin must carry exactly scan and candidate/],
    [{ origin: 'C-1' }, 'ORIGIN_INVALID', /origin must carry exactly scan and candidate/]]) {
    const refused = refusal(await f.before(batchOf(ticket('US-01', ['src/a.js'], given))));
    assert.equal(refused?.code, code, JSON.stringify(given));
    assert.match(refused.reason, pattern);
    assert.equal(f.state(), 'closed');
  }
});

test('the fourth ticket of one scan is refused; a split ticket counts twice', async t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued'); decide(f, 'C-2', 'queued');
  const refused = refusal(await f.before(batchOf(ticket('US-01', ['src/a.js'], origin(1)), ticket('US-02', ['src/b.js'], origin(1)), ticket('US-03', ['src/c.js'], origin(2)), ticket('US-04', ['src/d.js'], origin(2)))));
  assert.equal(refused?.code, 'SCAN_TICKETS_OVER');
  assert.match(refused.reason, /4 tickets name scan-\S+ as origin \(US-01, US-02, US-03, US-04\): at most 3/);
});

test('a ticket run again under the same id counts once toward the scan\'s three', async t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued');
  const three = ['US-01', 'US-02', 'US-03'].map((id, i) => ticket(id, [`src/t${i}.js`], origin(1)));
  const { open } = await runBatch(f, three, {});
  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(settle(f, open.runId).errors, undefined);
  const replan = { cause: 'the worker changed nothing', feasible: 'the change fits one file', change: 'name the file to change' };
  const again = await f.before(batchOf(ticket('US-01', ['src/t0.js'], { ...origin(1), replan })));
  assert.equal(again.errors, undefined, JSON.stringify(again.errors));
  assert.equal(abortBatch(f.common).errors, undefined);
  const fourth = refusal(await f.before(batchOf(ticket('US-04', ['src/t3.js'], origin(1)))));
  assert.equal(fourth?.code, 'SCAN_TICKETS_OVER');
});

test('a ticket with an origin is reviewed by the Architect on every path it changed, with no trigger; a risk flag still goes to Security only', async t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued');
  const { open, after } = await runBatch(f, [ticket('US-01', ['src/list/view.js', 'src/list/model.js'], origin(1)), ticket('US-02', ['src/pay.js'], { riskFlags: ['payments'] })],
    edits(['src/list/view.js', 'src/list/model.js', 'src/pay.js']));
  assert.deepEqual(open.reviewEstimate.reviewers.map(entry => [entry.reviewer, entry.tickets]), [['security', ['US-02']], ['architect', ['US-01']], ['code', ['US-01', 'US-02']]]);
  const every = path => ({ reviewer: 'code', trigger: 'kit.every-change', path });
  const review = id => after.tickets.find(entry => entry.id === id).review;
  const declared = `origin:${SCAN}/C-1`;
  assert.deepEqual(review('US-01'), { required: ['architect', 'code'], because: [every('src/list/model.js'), every('src/list/view.js'), { reviewer: 'architect', declared, path: 'src/list/model.js' }, { reviewer: 'architect', declared, path: 'src/list/view.js' }],
    flaggedFiles: ['src/list/model.js', 'src/list/view.js'] });
  assert.deepEqual(review('US-02'), { required: ['security', 'code'], because: [every('src/pay.js'), { reviewer: 'security', declared: 'riskFlag:payments', path: 'src/pay.js' }], flaggedFiles: ['src/pay.js'] });
  assert.deepEqual(after.reviews, { security: { tickets: ['US-02'] }, architect: { tickets: ['US-01'] }, code: { tickets: ['US-01', 'US-02'] } });
  assert.match(f.brief('architect').brief, new RegExp(`required \\(declared ${declared} on src/list/model\\.js, declared ${declared} on src/list/view\\.js\\)`));
});

test('before refuses a ticket with an origin when no Architect is staffed', async t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued');
  writeFileSync(join(f.root, 'agents/roster.md'), f.read('agents/roster.md').replace(/^\| architect .*$/m, '| architect | agents/architect.md | - (pending governance staffing) | owner-selected | owner-selected | dormant |'));
  assert.match(refusal(await f.before(batchOf(ticket('US-01', ['src/a.js'], origin(1))))).reason, /architect.*not staffed/);
});

// One committed ticket and `count - 1` commits by hand, so that a scan is due.
async function scanDueTeam(f, count = 50) {
  const { open } = await runBatch(f, [ticket('US-01', ['src/one.js'])], edits(['src/one.js']));
  codeReviewed(f);
  assert.equal(f.commit().errors, undefined);
  assert.equal(settle(f, open.runId).errors, undefined);
  for (let i = 1; i < count; i++) {
    writeFileSync(join(f.product, `src/hand-${i}.js`), `// ${i}\n`); git(f.product, 'add', '--', `src/hand-${i}.js`); git(f.product, 'commit', '-q', '-m', `change ${i} by hand`);
  }
}

test('the next brief shows each earlier candidate with its current decision', async t => {
  const f = live(t);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, 'At counter = `100`'));
  scanLine(f, { candidates: [candidate(1), candidate(2), candidate(3), candidate(4)] });
  decide(f, 'C-1', 'shelved'); decide(f, 'C-1', 'queued'); decide(f, 'C-2', 'rejected', 'the two copies differ on purpose'); decide(f, 'C-3', 'shelved', 'after the release');
  await scanDueTeam(f);
  const made = scanBrief(f.common);
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  for (const line of [`- ${SCAN} C-1: Candidate 1 (src/shared.js:1): queued`, `- ${SCAN} C-2: Candidate 2 (src/shared.js:1): rejected: the two copies differ on purpose`,
    `- ${SCAN} C-3: Candidate 3 (src/shared.js:1): shelved`, `- ${SCAN} C-4: Candidate 4 (src/shared.js:1): undecided`])
    assert.ok(made.brief.includes(line), line);
});

test('the next brief lists a candidate whose ticket was committed as delivered with the ticket, and keeps the decision of one whose ticket was not', async t => {
  const f = live(t);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, 'At counter = `100`'));
  scanLine(f, { candidates: [candidate(1), candidate(2), candidate(3)] });
  const batch = async (...tickets) => {
    const { open } = await runBatch(f, tickets, edits(tickets.flatMap(entry => entry.paths)));
    assert.equal(f.judge('architect', transcriptOf(f, f.brief('architect'))).outcome, 'accepted');
    codeReviewed(f); assert.equal(f.resolve().errors, undefined);
    const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
    assert.equal(settle(f, open.runId).errors, undefined); return open.runId;
  };
  decide(f, 'C-1', 'queued'); decide(f, 'C-2', 'queued'); decide(f, 'C-3', 'queued');
  await batch(ticket('US-11', ['src/list/view.js'], origin(1)), ticket('US-12', ['src/list/model.js'], origin(1)));
  const dropped = await batch(ticket('US-13', ['src/list/other.js'], origin(2)));
  assert.equal(recordDelivery({ ...f.common, runId: dropped, state: 'abandoned', note: 'scratch branch deleted' }).errors, undefined);
  await scanDueTeam(f);
  const made = scanBrief(f.common); assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const standings = made.brief.split('\n').filter(line => line.startsWith(`- ${SCAN} C-`)).map(line => line.replace(/^.*src\/shared\.js:1\): /, ''));
  assert.deepEqual(standings, ['delivered by US-11, US-12', 'queued', 'queued'], 'a delivery recorded as abandoned is none');
  const log = `batches/${dropped}/delivery.jsonl`; writeFileSync(join(f.root, log), `damaged\n${f.read(log)}`);
  assert.deepEqual([...deliveredOf(f.root).values()], [['US-11', 'US-12']], 'nor is one whose delivery log is damaged');
  assert.equal(abortBatch(f.common).errors, undefined);
  decide(f, 'C-1', 'rejected', 'no further ticket');
  assert.ok(scanBrief(f.common).brief.includes('delivered by US-11, US-12; rejected: no further ticket\n'));
});

test('settle lists the undecided candidates of accepted scans with the command to decide them', async t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued');
  const { open } = await runBatch(f, [ticket('US-01', ['src/one.js'])], edits(['src/one.js']));
  codeReviewed(f);
  assert.equal(f.commit().errors, undefined);
  const settled = settle(f, open.runId);
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  const step = settled.upkeep.next.find(line => /undecided/.test(line));
  assert.ok(step, settled.upkeep.next.join('\n'));
  assert.match(step, new RegExp(`1 candidate\\(s\\) of accepted deepening scans are undecided: ${SCAN} C-2 \\(Candidate 2\\)\\. Decide each with: rw-batch\\.mjs scan-decide --instance <instance-root> --scan <scan id> --candidate C-<n> --outcome queued\\|rejected\\|shelved --reason "<why>"`));
});

test('scan-decide runs from rw-batch.mjs and prints the decision with the ticket content', t => {
  const f = live(t); scanLine(f);
  const cli = (...args) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'scan-decide', ...args], { encoding: 'utf8' });
  const done = cli('--instance', f.root, '--scan', SCAN, '--candidate', 'C-1', '--outcome', 'queued', '--reason', 'worth doing now');
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(JSON.parse(done.stdout).ticket.origin, { scan: SCAN, candidate: 'C-1' });
  assert.equal(cli('--instance', f.root, '--scan', SCAN, '--candidate', 'C-1', '--outcome', 'queued').status, 1, 'a reason is required');
  assert.equal(cli('--instance', f.root, '--scan', SCAN, '--candidate', 'C-9', '--outcome', 'queued', '--reason', 'x').status, 2);
});

test('the measures count scans, candidates, decisions by outcome, the ceilings reached and the scan tokens', t => {
  const root = mkdtempSync(join(tmpdir(), 'scan-measures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = { root };
  scanLine(f, { candidates: [1, 2, 3, 4, 5].map(n => candidate(n)), tokens: 300000 });
  scanLine(f, { id: 'scan-2030-02-01T00-00-00-000Z', outcome: 'refused', tokens: 20000 });
  scanLine(f, { id: 'scan-2030-02-01T00-00-00-000Z', candidates: [], tokens: 100000 });
  const line = (candidateId, outcome) => appendFileSync(join(root, DECISIONS_FILE), JSON.stringify(sealed({ schemaVersion: 1, stage: 'scan-decision', scan: SCAN, candidate: candidateId, title: 't', outcome, reason: 'r', at: '2030-01-02T00:00:00.000Z' })) + '\n');
  line('C-1', 'shelved'); line('C-1', 'queued'); line('C-2', 'rejected'); line('C-3', 'queued');
  const archived = [{ runId: 'rw-1', records: { batch: { state: 'read', value: sealed({ stage: 'batch-open', runId: 'rw-1', tickets: ['A', 'B', 'C'].map(id => ({ id, ...origin(1) })) }) } } }];
  const { scans } = measuresOf(archived, readScanLog(root));
  assert.deepEqual(scans.recorded, { value: { accepted: 2 }, unit: 'scans, by final outcome' });
  assert.deepEqual(scans.candidatesPerScan, { value: 2.5, unit: 'candidates per accepted scan', numerator: 5, denominator: 2 });
  assert.deepEqual(scans.decisions, { value: { queued: 2, rejected: 1, undecided: 2 }, unit: 'candidates of accepted scans, by current decision' });
  assert.deepEqual(scans.ceilings, { value: { fiveCandidates: 1, threeTickets: 1 }, unit: 'scans that reached a ceiling' });
  assert.deepEqual(scans.tokens, { value: 420000, unit: 'metered tokens of every scan attempt', metered: 3, attempts: 3 });
  const table = spawnSync(process.execPath, [join(KIT, 'scripts/kit-measures.mjs'), '--instance', root], { encoding: 'utf8' });
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /Deepening scans recorded, by outcome: accepted 2\n  candidates per accepted scan: 2\.5 \(5 \/ 2\)\n  candidates by decision: queued 2, rejected 1, undecided 2\n  scans at a ceiling: 1 with 5 candidates, 0 with 3 tickets\n  metered scan tokens: 420,000 \(3 of 3 attempts metered\)/);
});

test('a ticket that ran with an origin does not run again without it, or with another', async t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued'); decide(f, 'C-2', 'queued');
  const { open } = await runBatch(f, [ticket('US-01', ['src/t0.js'], origin(1))], {});
  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(settle(f, open.runId).errors, undefined);
  const replan = { cause: 'the worker changed nothing', feasible: 'the change fits one file', change: 'name the file to change' };
  for (const [id, extra] of [['US-01', { replan }], ['US-01', { ...origin(2), replan }], ['US-02', { continues: 'US-01', replan }]]) {
    const again = refusal(await f.before(batchOf(ticket(id, ['src/t0.js'], extra))));
    assert.equal(again?.code, 'ORIGIN_DROPPED', JSON.stringify(again));
    assert.match(again.reason, new RegExp(`Ticket ${id} continues work that ran as a ticket of ${SCAN} C-1; keep that origin on it: "origin": \\{"scan":"${SCAN}","candidate":"C-1"\\}`));
  }
  const kept = await f.before(batchOf(ticket('US-02', ['src/t0.js'], { ...origin(1), continues: 'US-01', replan })));
  assert.equal(kept.errors, undefined, JSON.stringify(kept.errors));
});

test('work with no earlier run that froze an origin is held to none: an id filed again after its commit is new work', () => {
  assert.equal(originDropped([ticket('US-01', ['src/a.js'])], [{ runs: [], count: 0 }]), null);
  assert.equal(originDropped([ticket('US-01', ['src/a.js'])], [{ runs: [], count: 0, origin: { scan: 'not a scan' } }]), null, 'a malformed archived origin holds no one');
});

test('a decisions file whose last line does not end is refused before a line is added to it', t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued');
  const path = join(f.root, DECISIONS_FILE), cut = f.read(DECISIONS_FILE).trimEnd();
  writeFileSync(path, cut);
  const refused = decide(f, 'C-2', 'rejected');
  assert.match(refused.errors?.[0]?.reason ?? '', /last line of reviews\/scan-decisions\.jsonl/);
  assert.equal(f.read(DECISIONS_FILE), cut, 'nothing was added');
});

test('a damaged decisions file refuses the scan brief before the review boundary opens, so batches still open', async t => {
  const f = live(t);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, 'At counter = `100`'));
  scanLine(f); decide(f, 'C-1', 'queued');
  await scanDueTeam(f);
  appendFileSync(join(f.root, DECISIONS_FILE), '{"schemaVersion":1,"stage":"scan-decision","scan":"x"}\n');
  const made = scanBrief(f.common);
  assert.match(made.errors?.[0]?.reason ?? '', /reviews\/scan-decisions\.jsonl was changed/);
  const open = await f.before(batchOf(ticket('US-90', ['src/next.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
});

test('a decisions line holding a number that cannot be sealed is a changed file, not a crash: settle still settles', async t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued');
  appendFileSync(join(f.root, DECISIONS_FILE), '{"schemaVersion":1,"stage":"scan-decision","n":1e999}\n');
  const { open } = await runBatch(f, [ticket('US-01', ['src/one.js'])], edits(['src/one.js']));
  codeReviewed(f);
  assert.equal(f.commit().errors, undefined);
  const settled = settle(f, open.runId);
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.ok(settled.upkeep.next.some(line => /candidates could not be read .*scan-decisions\.jsonl was changed/.test(line)), settled.upkeep.next.join('\n'));
});

test('an archived batch record that cannot be read refuses a ticket with an origin: the scan\'s tickets cannot be counted', async t => {
  const f = live(t); scanLine(f); decide(f, 'C-1', 'queued');
  const { open } = await runBatch(f, [ticket('US-01', ['src/t0.js'], origin(1))], {});
  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(settle(f, open.runId).errors, undefined);
  const path = join(f.root, 'batches', open.runId, 'batch.json'), record = JSON.parse(f.read(`batches/${open.runId}/batch.json`));
  const other = { ...record, runId: 'rw-another-batch', tickets: [] }, elsewhere = JSON.stringify(sealed((({ digest: _, ...body }) => body)(other)));
  for (const damaged of ['{', '{}', '[]', '{"tickets":[]}', JSON.stringify({ ...record, tickets: [] }), elsewhere]) {
    writeFileSync(path, damaged);
    const refused = refusal(await f.before(batchOf(ticket('US-02', ['src/t1.js'], origin(1)))));
    assert.equal(refused?.code, 'SCAN_TICKETS_UNCOUNTED', `${damaged.slice(0, 40)}: ${JSON.stringify(refused)}`);
    assert.match(refused.reason, new RegExp(`batches/${open.runId}/batch\\.json is not the record the kit sealed`));
  }
});

test('an archive folder that cannot be listed starts no batch: nothing in it could be checked', async t => {
  const f = live(t), dir = join(f.root, 'batches');
  mkdirSync(dir, { recursive: true }); chmodSync(dir, 0o000);
  t.after(() => chmodSync(dir, 0o700));
  const refused = refusal(await f.before(batchOf(ticket('US-01', ['src/a.js']))));
  assert.match(refused?.reason ?? '', /batches\/ cannot be listed \(EACCES\)/, JSON.stringify(refused));
});

test('a scan line that cannot be sealed does not stop settle either', async t => {
  const f = live(t); scanLine(f);
  appendFileSync(join(f.root, 'reviews/scan.jsonl'), '{"stage":"scan-review","n":1e999}\n');
  const { open } = await runBatch(f, [ticket('US-01', ['src/one.js'])], edits(['src/one.js']));
  codeReviewed(f);
  assert.equal(f.commit().errors, undefined);
  const settled = settle(f, open.runId);
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.ok(settled.upkeep.next.some(line => /candidates could not be read/.test(line)), settled.upkeep.next.join('\n'));
});

test('the measures skip a scan or decision line whose seal cannot be computed', t => {
  const root = mkdtempSync(join(tmpdir(), 'scan-measures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  scanLine({ root });
  appendFileSync(join(root, 'reviews/scan.jsonl'), '{"stage":"scan-review","n":1e999}\n');
  writeFileSync(join(root, DECISIONS_FILE), '{"stage":"scan-decision","n":1e999}\n');
  const log = readScanLog(root);
  assert.deepEqual([log.scans.length, log.decisions.length], [1, 0]);
});
