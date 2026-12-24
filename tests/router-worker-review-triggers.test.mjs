// ADR 0011, decisions 1, 3 and 8 to 10: the kit flags, per ticket, which reviewer a batch's changes require.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { runWorkflow, makeAgentImpl } from '../scripts/lib/workflow-harness.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { loadReview, flagPaths, triggerChanges } from '../src/router-worker/review-triggers.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { fixture, checksRan, beforeBatch, afterBatch, passing } from './fixtures/router-worker/standing-team.mjs';

const refusal = result => result.errors?.[0];
const ticket = (id, paths, extra = {}) => ({ id, title: `Ticket ${id}`, goal: `Do ${id}`, acceptance: [`${id} works`], paths, estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000 }, methods: { check: 'none' }, ...extra });
const batchOf = (...tickets) => ({ tickets, verificationCommands: ['npm test'], sensitivePaths: ['src/auth/**'], nextLifecycleNumber: 1 });
const PROJECT = 'profiles/review.json';
// US-01 filed again after a run the kit did not commit carries a replan of its own (ADR 0010, amendment of 2026-11-27).
const again = n => batchOf(ticket('US-01', ['src/a.js'], { replan: { cause: `Run ${n} was archived without commit`, feasible: 'The goal fits the paths as written', change: `Filing ${n + 1} runs it under the new trigger list` } }));

function live(t) {
  const f = fixture(t, { switched: ['npm test'] });
  const before = batch => beforeBatch({ teamRoot: f.kit, instanceRoot: f.root, batch, runner: passing }), abort = () => assert.equal(abortBatch({ teamRoot: f.kit, instanceRoot: f.root }).errors, undefined);
  const project = review => writeFileSync(join(f.root, PROJECT), JSON.stringify(review, null, 2));
  return { ...f, before, abort, project };
}
// An open batch run by the real engine with mock agents and closed by after; `edits` is what the workers leave in the product.
async function close(f, open, edits = {}) {
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  const { result } = await runWorkflow({ scriptPath: join(f.root, '.claude/workflows/run-n-rounds.js'), args: open.args, agentImpl: makeAgentImpl({}) });
  for (const [path, text] of Object.entries(edits)) { mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), text); }
  checksRan(f.root, open);
  const after = afterBatch({ teamRoot: f.kit, instanceRoot: f.root, result });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  return after;
}
const closed = async (t, tickets, edits) => { const f = live(t); return close(f, await f.before(batchOf(...tickets)), edits); };
// Only a batch that reached after is archived by abort; it is then marked so the next one may open.
async function archive(f, open) {
  await close(f, open); f.abort();
  assert.equal(markNotMetered({ teamRoot: f.kit, instanceRoot: f.root, reason: 'test', runId: open.runId }).errors, undefined);
}

test('after flags a dependency manifest for Security and the Architect, a path naming auth for Security, and every change for the code reviewer', async t => {
  const after = await closed(t, [ticket('US-01', ['package.json']), ticket('US-02', ['src/authz.js']), ticket('US-03', ['src/list/view.js'])],
    { 'package.json': '{"dependencies":{"x":"1"}}\n', 'src/authz.js': 'export const can = () => true;\n', 'src/list/view.js': 'view\n' });
  const [manifest, auth, plain] = after.tickets;
  assert.deepEqual(manifest.review.required, ['security', 'architect', 'code']);
  assert.deepEqual(manifest.review.because, [{ reviewer: 'security', trigger: 'kit.dependency-manifest', path: 'package.json' }, { reviewer: 'architect', trigger: 'kit.dependency-manifest', path: 'package.json' }, { reviewer: 'code', trigger: 'kit.every-change', path: 'package.json' }]);
  assert.deepEqual(manifest.review.flaggedFiles, ['package.json']); assert.match(manifest.content['package.json'], /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(auth.review.required, ['security', 'code']); assert.deepEqual(auth.review.because, [{ reviewer: 'security', trigger: 'kit.sensitive-word', path: 'src/authz.js' }, { reviewer: 'code', trigger: 'kit.every-change', path: 'src/authz.js' }]);
  assert.deepEqual(plain.review, { required: ['code'], because: [{ reviewer: 'code', trigger: 'kit.every-change', path: 'src/list/view.js' }], flaggedFiles: ['src/list/view.js'] }); assert.match(plain.content['src/list/view.js'], /^sha256:/);
  assert.deepEqual(after.reviews, { security: { tickets: ['US-01', 'US-02'] }, architect: { tickets: ['US-01'] }, code: { tickets: ['US-01', 'US-02', 'US-03'] } });
  assert.deepEqual(after.commits.map(commit => commit.ticket), ['US-01', 'US-02', 'US-03'], 'the flags do not gate a commit yet');
});

test('a batch whose changes match no other trigger flags the code reviewer alone; a ticket that changed nothing carries no review', async t => {
  const after = await closed(t, [ticket('US-01', ['src/list/view.js']), ticket('US-02', ['src/api/tags.js'])], { 'src/list/view.js': 'view\n' });
  assert.deepEqual(after.tickets[0].review.required, ['code']); assert.equal(after.tickets[1].review, undefined);
  assert.deepEqual(after.reviews, { code: { tickets: ['US-01'] } }); assert.equal(after.status, 'review');
});

test('before freezes the merged trigger list and logs each trigger or rule added, and each removed for the owner\'s spot review', async t => {
  const f = live(t), one = batchOf(ticket('US-01', ['src/a.js'])), ledger = () => f.read('pm-decisions.md');
  const project = { schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['security'], match: { glob: ['src/billing/**'] } }], rules: [{ id: 'no-raw-sql', reviewer: 'security', text: 'Queries go through the repository layer.' }], adrs: ['decisions/0003-auth.md'] };
  f.project(project);
  const first = await f.before(one);
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  assert.deepEqual(first.review.triggers.map(trigger => trigger.id).slice(-1), ['billing']); assert.ok(first.review.triggers.some(trigger => trigger.id === 'kit.dependency-manifest'));
  assert.deepEqual(first.review.reviewers, ['security', 'architect', 'code']); assert.deepEqual(first.review.adrs, ['decisions/0003-auth.md']); assert.match(first.review.digest, /^sha256:/);
  assert.deepEqual(JSON.parse(f.read(BATCH_FILE)).review, first.review, 'frozen in the batch record');
  assert.equal(first.triggerChanges.previous, null); assert.match(ledger(), /REVIEW TRIGGERS FROZEN.*no earlier list.*owner spot review/);
  await archive(f, first);
  const same = await f.before(again(1)); assert.equal(same.triggerChanges.previous, first.review.digest); assert.deepEqual([same.triggerChanges.added, same.triggerChanges.removed], [[], []]); await archive(f, same);
  const lines = ledger().split('\n').length;
  f.project({ ...project, triggers: [], rules: [...project.rules, { id: 'layers', reviewer: 'architect', text: 'UI code does not import the database.' }] });
  const narrowed = await f.before(again(2));
  assert.deepEqual(narrowed.triggerChanges.removed, ['trigger billing security glob:src/billing/**']); assert.deepEqual(narrowed.triggerChanges.added, ['rule layers architect']);
  assert.match(ledger(), /REVIEW TRIGGERS REMOVED OR NARROWED \(owner spot review\): trigger billing security glob:src\/billing\/\*\*\./);
  assert.match(ledger(), /REVIEW TRIGGERS ADDED: rule layers architect\./);
  // US-01 ran in both archived batches and the kit committed it in neither: before names those runs too.
  assert.match(ledger(), new RegExp(`BATCH ${narrowed.runId} RUNS US-01 AGAIN \\(owner spot review\\): 2 earlier run\\(s\\)`)); assert.equal(ledger().split('\n').length, lines + 3);
  await archive(f, narrowed); f.project({ ...project, triggers: [{ ...project.triggers[0], match: { glob: ['src/billing/**', 'src/pay/**'] } }] });
  // US-01 has now run three times without a commit and goes to the owner: another ticket shows the next change.
  const widened = await f.before(batchOf(ticket('US-02', ['src/b.js'])));
  assert.equal(widened.errors, undefined, JSON.stringify(widened.errors));
  assert.deepEqual(widened.triggerChanges.added, ['trigger billing security glob:src/billing/**', 'trigger billing security glob:src/pay/**']);
  assert.deepEqual(widened.triggerChanges.removed, ['rule layers architect']);
});

test('before refuses a team with no valid project trigger list, and names the fix', async t => {
  const f = live(t), one = batchOf(ticket('US-01', ['src/a.js']));
  const untouched = () => { assert.equal(readLease({ productRoot: f.product }).status, 'free'); assert.equal(existsSync(join(f.root, BATCH_FILE)), false); };
  assert.deepEqual(JSON.parse(f.read(PROJECT)), JSON.parse(readFileSync(join(f.kit, 'profiles/review.template.json'), 'utf8')), 'bootstrap instantiates the seed');
  rmSync(join(f.root, PROJECT));
  assert.match(refusal(await f.before(one)).reason, /profiles\/review\.json is missing.*cp kit\/profiles\/review\.template\.json profiles\/review\.json/); untouched();
  for (const [bad, why] of [[{ schemaVersion: 1, triggers: [{ id: 'x', reviewers: ['coach'], match: { glob: ['a'] } }], rules: [], adrs: [] }, /reviewer coach/],
    [{ schemaVersion: 1, triggers: [{ id: 'kit.mine', reviewers: ['security'], match: { contains: ['pay'] } }], rules: [], adrs: [] }, /kit\./],
    [{ schemaVersion: 1, triggers: [{ id: 'x', reviewers: ['security'], match: {} }], rules: [], adrs: [] }, /match/],
    [{ schemaVersion: 1, triggers: [], rules: [], adrs: ['../outside.md'] }, /adrs/]]) {
    f.project(bad); assert.match(refusal(await f.before(one)).reason, new RegExp(`profiles/review\\.json is not valid.*${why.source}`)); untouched();
  }
  writeFileSync(join(f.root, PROJECT), '{'); assert.match(refusal(await f.before(one)).reason, /profiles\/review\.json is not valid/); untouched();
});

test('dependsOn names tickets that come earlier in the batch or in an archived batch, and is frozen', async t => {
  const f = live(t);
  assert.match(refusal(await f.before(batchOf(ticket('US-01', ['src/a.js'], { dependsOn: ['US-99'] })))).reason, /US-01 depends on US-99, which is not a ticket of this batch or of an archived batch/);
  assert.match(refusal(await f.before(batchOf(ticket('US-01', ['src/a.js'], { dependsOn: ['US-02'] }), ticket('US-02', ['src/b.js'])))).reason, /US-01 depends on US-02, which does not run before it in this batch/);
  assert.match(refusal(await f.before(batchOf(ticket('US-01', ['src/a.js'], { dependsOn: 'US-02' })))).reason, /dependsOn must be a list of ticket ids/);
  assert.match(refusal(await f.before(batchOf(ticket('US-01', ['src/a.js']), ticket('US-02', ['src/b.js'], { dependsOn: ['US-01', 'us-01'] })))).reason, /dependsOn must be a list of ticket ids, each named once/);
  mkdirSync(join(f.root, 'batches/rw-earlier'), { recursive: true }); writeFileSync(join(f.root, 'batches/rw-earlier/batch.json'), JSON.stringify({ tickets: [{ id: 'US-50' }] }));
  const open = await f.before(batchOf(ticket('US-01', ['src/a.js']), ticket('US-02', ['src/b.js'], { dependsOn: ['US-01', 'US-50'] })));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual(open.tickets.map(entry => entry.dependsOn), [[], ['US-01', 'US-50']]);
});

const sealed = value => { const { digest: _, ...body } = value; return { ...body, digest: digest(body) }; };

test('a removal is judged against the list frozen in the newest archived batch, so a rewritten side file cannot hide it', async t => {
  const f = live(t), one = batchOf(ticket('US-01', ['src/a.js']));
  const project = { schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['security'], match: { glob: ['src/billing/**'] } }], rules: [], adrs: [] };
  f.project(project);
  const first = await f.before(one); await archive(f, first);
  const narrowed = sealed({ ...first.review, triggers: first.review.triggers.filter(trigger => trigger.id !== 'billing') });
  mkdirSync(join(f.root, 'reviews'), { recursive: true }); writeFileSync(join(f.root, 'reviews/frozen-last.json'), JSON.stringify(narrowed));
  f.project({ ...project, triggers: [] });
  const second = await f.before(again(1)); assert.equal(second.errors, undefined, JSON.stringify(second.errors));
  assert.deepEqual(second.triggerChanges.removed, ['trigger billing security glob:src/billing/**']);
  assert.equal(second.triggerChanges.previous, first.review.digest);
});

test('an archived list of the wrong shape counts as none kept: the whole list goes to the owner\'s spot review', async t => {
  const f = live(t), one = batchOf(ticket('US-01', ['src/a.js']));
  const first = await f.before(one); await archive(f, first);
  const path = join(f.root, 'batches', first.runId, 'batch.json'), record = JSON.parse(readFileSync(path, 'utf8')), bad = sealed({ reviewers: ['security'], triggers: 5, rules: [], adrs: [] });
  writeFileSync(path, JSON.stringify(sealed({ ...record, review: bad })));
  mkdirSync(join(f.root, 'reviews'), { recursive: true }); writeFileSync(join(f.root, 'reviews/frozen-last.json'), JSON.stringify(bad));
  const lines = f.read('pm-decisions.md').split('\n').length, second = await f.before(again(1));
  assert.equal(second.errors, undefined, JSON.stringify(second.errors));
  assert.equal(second.triggerChanges.previous, null);
  assert.match(f.read('pm-decisions.md').split('\n').slice(lines - 1).join('\n'), /REVIEW TRIGGERS FROZEN.*owner spot review/);
});

test('a folder or file name with a line break is still under every trigger its path matches, the code reviewer\'s first', t => {
  const f = live(t), review = loadReview({ instance: f.root });
  for (const path of ['src/a\nb/file.js', 'src/a\u2028b/file.js', 'a\rb.js', 'src/auth/a\nb.js']) {
    const { required, because } = flagPaths(review, [path]);
    assert.ok(required.includes('code'), JSON.stringify(path));
    assert.ok(because.some(entry => entry.trigger === 'kit.every-change'), JSON.stringify(path));
  }
  assert.ok(flagPaths(review, ['.github/workflows/a\nb.yml']).because.some(entry => entry.trigger === 'kit.ci-deploy'));
});

test('the kit triggers cover lock files, build manifests, credentials and nested CI and deploy folders', t => {
  const f = live(t), review = loadReview({ instance: f.root }), flagged = path => flagPaths(review, [path]).because.map(entry => entry.trigger);
  for (const path of ['pnpm-lock.yaml', 'yarn.lock', 'pom.xml', 'app/build.gradle', 'build.gradle.kts', '.npmrc', 'Gemfile', 'Gemfile.lock', 'pubspec.yaml', 'pubspec.lock', 'ios/Podfile', 'Package.swift', 'Package.resolved'])
    assert.ok(flagged(path).includes('kit.dependency-manifest'), path);
  for (const path of ['analysis_options.yaml', 'packages/core/analysis_options.yaml']) assert.ok(flagged(path).includes('kit.lint-test-config'), path);
  for (const path of ['config/credentials.yml', 'src/auth/index.js']) assert.ok(flagged(path).includes('kit.sensitive-word'), path);
  for (const path of ['.github/workflows/ci.yml', 'svc/.github/workflows/ci.yml', 'deploy/run.sh', 'svc/deploy/run.sh']) assert.ok(flagged(path).includes('kit.ci-deploy'), path);
});

test('a Markdown file under a migrations folder requires the code reviewer alone; every other file there, and SQL anywhere, requires all three', t => {
  const f = live(t), review = loadReview({ instance: f.root }), required = path => flagPaths(review, [path]).required;
  for (const path of ['db/migrations/README.md', 'migrations/0001-plan.md', 'src/Migrations/notes.MARKDOWN']) assert.deepEqual(required(path), ['code'], path);
  for (const path of ['db/migrations/0001_init.sql', 'db/seed.sql', 'migrations/0002_users.py', 'src/Migrations/20260101_Init.cs', 'db/migrations/changelog.xml', 'db/migrations/up', 'db/migrations/README.md.sql'])
    assert.deepEqual(required(path), ['security', 'architect', 'code'], path);
  assert.ok(flagPaths(review, ['db/migrations/session.md']).required.includes('security'), 'another trigger still flags what this one leaves out');
});

test('a trigger\'s not leaves out paths its glob or contains matches; it needs one of those beside it and a non-empty list of relative patterns', t => {
  const f = live(t), load = match => { f.project({ schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['security'], match }], rules: [], adrs: [] }); return loadReview({ instance: f.root }); };
  const required = (match, path) => flagPaths(load(match), [path]).required.includes('security');
  const match = { glob: ['src/billing/**'], contains: ['invoice'], not: ['**/*.txt'] };
  assert.deepEqual(['src/billing/a.js', 'src/billing/a.txt', 'docs/invoice.js', 'docs/invoice.txt'].map(path => required(match, path)), [true, false, true, false]);
  for (const bad of [{ not: ['**/*.txt'] }, { glob: ['src/**'], not: [] }, { glob: ['src/**'], not: '**/*.txt' }, { glob: ['src/**'], not: ['/abs/**'] }, { glob: ['src/**'], except: ['a'] }])
    assert.throws(() => load(bad), /trigger billing: match holds glob or contains, and optionally not, each a non-empty list of relative patterns/, JSON.stringify(bad));
});

test('a not added to a trigger goes to the owner\'s spot review as a narrowing, and one withdrawn from it shows too', () => {
  const list = match => ({ reviewers: ['security'], triggers: [{ id: 'kit.migration', reviewers: ['security'], match }], rules: [], adrs: [] }), seal = body => ({ ...body, digest: digest(body) });
  const wide = list({ glob: ['**/migrations/**'] }), narrow = list({ glob: ['**/migrations/**'], not: ['**/*.md'] });
  const markdown = 'trigger kit.migration not:**/*.md';
  const changes = (from, to) => { const { previous, added, removed } = triggerChanges(seal(from), to); assert.ok(previous); return { added, removed }; };
  assert.deepEqual(changes(wide, narrow), { added: [], removed: [markdown] });
  assert.deepEqual(changes(narrow, wide), { added: [`${markdown} withdrawn`], removed: [] });
  assert.deepEqual(changes(narrow, narrow), { added: [], removed: [] });
  assert.equal(triggerChanges(seal(list({ glob: ['a'], not: 'b' })), narrow).previous, null, 'a kept list whose not is no list is of the wrong shape');
  const one = list({ glob: ['**/migrations/**'], not: ['a not:b'] }), two = list({ glob: ['**/migrations/**'], not: ['a', 'b'] }), of = glob => `trigger kit.migration not:${glob}`;
  assert.deepEqual(changes(one, two), { added: [`${of('a not:b')} withdrawn`], removed: [of('a'), of('b')] }, 'an exclusion holding " not:" is not two exclusions');
  const none = { ...narrow, triggers: [] };
  assert.deepEqual(changes(none, narrow), { added: ['trigger kit.migration security glob:**/migrations/**', markdown], removed: [] }, 'a new trigger narrows nothing');
  assert.deepEqual(changes(narrow, none), { added: [], removed: ['trigger kit.migration security glob:**/migrations/**', markdown] });
});

test('the first batch after the kit narrowed kit.migration logs it as removed or narrowed, for the owner\'s spot review', async t => {
  const f = live(t), first = await f.before(batchOf(ticket('US-01', ['src/a.js']))); await archive(f, first);
  const path = join(f.root, 'batches', first.runId, 'batch.json'), record = JSON.parse(readFileSync(path, 'utf8')), wide = ({ not, ...match }) => match;
  writeFileSync(path, JSON.stringify(sealed({ ...record, review: sealed({ ...record.review, triggers: record.review.triggers.map(trigger => ({ ...trigger, match: wide(trigger.match) })) }) })));
  const second = await f.before(again(1)); assert.equal(second.errors, undefined, JSON.stringify(second.errors));
  assert.deepEqual(second.triggerChanges.removed, ['trigger kit.migration not:**/*.md', 'trigger kit.migration not:**/*.markdown']);
  assert.match(f.read('pm-decisions.md'), /REVIEW TRIGGERS REMOVED OR NARROWED \(owner spot review\): trigger kit\.migration not:\*\*\/\*\.md, trigger kit\.migration not:\*\*\/\*\.markdown\./);
});

const STEMS = ['auth', 'session', 'token', 'crypto', 'secret', 'credential'];
const EXCEPTED = ['author', 'authors', 'authored', 'authoring', 'authorship', 'coauthor', 'coauthors', 'tokenize', 'tokenizes', 'tokenized', 'tokenizer', 'tokenizers', 'tokenizing', 'tokenization', 'tokenizations', 'tokenise', 'tokenised', 'tokeniser', 'tokenisers', 'tokenising', 'tokenisation'];
const COMPOUNDS = ['localauthentication', 'basicauthentication', 'tlsauthentication', 'gitcredentials', 'accesstoken', 'csrftoken', 'ptrauth', 'authzid', 'auth3', 'oauth2', 'webauthn', 'authguard', 'authmiddleware', 'oauthbearer',
  'unauthorized', 'authorisation', 'authority', 'reauth', 'sessionstore', 'subsession', 'session5', 'encryptor', 'libcrypto', 'clientsecret', 'authorlist', 'tokenizerengine'];

test('kit.sensitive-word flags a path word that holds a sensitive stem, as a folder, a file name or a part of a name, in any case', t => {
  const f = live(t), review = loadReview({ instance: f.root }), flagged = path => flagPaths(review, [path]).because.some(entry => entry.trigger === 'kit.sensitive-word');
  for (const word of [...STEMS, ...COMPOUNDS]) {
    const Word = word[0].toUpperCase() + word.slice(1);
    for (const path of [`src/${word}/index.js`, `lib/${word}.rb`, `src/user${Word}Store.js`, `src/HTTP${Word}.java`, `app/user_${word}_check.py`, `src/new-${word}-form.ts`, `config/${word}s.yml`, `config/MY_${word.toUpperCase()}.ini`, `src/${word.toUpperCase()}client.c`])
      assert.ok(flagged(path), path);
  }
  for (const path of ['src/OAuthClient.cs', 'src/OAuth2Client.cs', 'src/JWTToken.java', 'src/XSRFtoken.js', 'src/userIDToken.ts', 'src/sha256Token.js', 'src/AuthN.cs', 'docs/token-usage.md', 'docs/\u8ba4\u8bc1token\u8bf4\u660e.md', 'src/auth\nb.js'])
    assert.ok(flagged(path), JSON.stringify(path));
});

test('kit.sensitive-word leaves out each excepted word, and still flags a path that holds a sensitive word beside it', t => {
  const f = live(t), review = loadReview({ instance: f.root }), required = path => flagPaths(review, [path]).required;
  for (const word of EXCEPTED) {
    const Word = word[0].toUpperCase() + word.slice(1);
    for (const path of [`docs/${word}.md`, `src/${word}/index.js`, `src/${word}-list.js`, `src/${word}List.js`, `src/JSON${Word}.java`, `app/my_${word}_page.py`, `docs/${word.toUpperCase()}`]) assert.deepEqual(required(path), ['code'], path);
    for (const path of [`src/auth/${word}.js`, `src/${word}Token.js`, `src/${word}_session.py`, `src/${word}/${word}list.js`]) assert.deepEqual(required(path), ['security', 'code'], path);
  }
});

test('kit.sensitive-word ignores a sensitive stem only where it lies wholly inside one excepted word', t => {
  const f = live(t), review = loadReview({ instance: f.root }), flagged = path => flagPaths(review, [path]).required.includes('security');
  for (const [path, hit] of [['src/CrypTokenizer.js', true], ['src/authorsEssion.js', true], ['src/SecreTokenizer.js', true], ['src/tokenizerSecret.js', true], ['src/authorToken.js', true], ['src/authorizeToken/tokenizer.js', true],
    ['docs/authors.md', false], ['src/tokenizer.js', false], ['lib/Tokenizer/index.js', false], ['AUTHORS', false], ['src/tokenizer/tokenizer.js', false], ['docs/authors/authors-tokenizer.md', false], ['docs/\u0130/authors.md', false], ['src/\u0130/CrypTokenizer.js', true]])
    assert.equal(flagged(path), hit, path);
});

test('a stem that ends where an excepted word ends but starts before it still matches', t => {
  const f = live(t); f.project({ schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['architect'], match: { contains: ['repay'], exceptWord: ['pay'] } }], rules: [], adrs: [] });
  assert.deepEqual(flagPaths(loadReview({ instance: f.root }), ['src/rePay.js']).required, ['architect', 'code']);
});

test('over generated paths, kit.sensitive-word loses against the plain substring rule only stems inside excepted words', t => {
  const f = live(t), review = loadReview({ instance: f.root }), flagged = path => flagPaths(review, [path]).required.includes('security');
  const cuts = path => [...Array(path.length + 1).keys()].filter(i => i === 0 || i === path.length || /[^A-Za-z0-9]/.test(path.slice(i - 1, i + 1)) || /[a-z0-9][A-Z]/.test(path.slice(i - 1, i + 1)) || /^[A-Z][A-Z][a-z]/.test(path.slice(i - 1, i + 2)));
  const outside = path => {
    const at = cuts(path), spans = at.slice(1).map((end, i) => [at[i], end]).filter(([start, end]) => EXCEPTED.includes(path.slice(start, end).toLowerCase()));
    return STEMS.flatMap(stem => [...path.toLowerCase().matchAll(new RegExp(`(?=${stem})`, 'g'))].map(({ index }) => [index, index + stem.length])).filter(([start, end]) => !spans.some(([from, to]) => from <= start && end <= to));
  };
  const cases = [word => word, word => word[0].toUpperCase() + word.slice(1), word => word.toUpperCase()], pieces = [...STEMS, 'author', 'authors', 'tokenizer', 'cryp', 'secre', 'ession', 'list'];
  const paths = pieces.flatMap(a => pieces.flatMap(b => cases.flatMap(one => cases.flatMap(two => ['', '-', '/'].map(gap => `src/${one(a)}${gap}${two(b)}.js`)))));
  const plain = new RegExp(STEMS.join('|'), 'i'), dropped = paths.filter(path => plain.test(path) && !flagged(path));
  assert.ok(dropped.length > 100, String(dropped.length));
  assert.deepEqual(dropped.filter(path => outside(path).length), []);
  assert.deepEqual(paths.filter(path => flagged(path) && !outside(path).length), [], 'a path whose stems all lie inside excepted words is left out');
});

test('exceptWord narrows the contains of its own match alone: a glob beside it and a contains without it match as before', t => {
  const f = live(t), required = (match, path) => { f.project({ schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['architect'], match }], rules: [], adrs: [] }); return flagPaths(loadReview({ instance: f.root }), [path]).required.includes('architect'); };
  const paths = ['src/pay.js', 'src/payload.js', 'src/PayLoad.js', 'src/repay.js', 'src/payload/pay.js', 'src/billing/payload.js'];
  assert.deepEqual(paths.map(path => required({ contains: ['pay'] }, path)), [true, true, true, true, true, true]);
  assert.deepEqual(paths.map(path => required({ contains: ['pay'], exceptWord: ['payload'] }, path)), [true, false, true, true, true, false]);
  assert.deepEqual(paths.map(path => required({ contains: ['pay'], exceptWord: ['payload'], glob: ['src/billing/**'] }, path)), [true, false, true, true, true, true]);
  assert.equal(required({ contains: ['src/pay'], exceptWord: ['payload'] }, 'src/pay.js'), true, 'a contains that spans two words still matches');
});

test('an exceptWord without contains, or an entry that is not one plain lower-case word, is refused, and the refusal names the fix', t => {
  const f = live(t), load = match => { f.project({ schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['security'], match }], rules: [], adrs: [] }); return loadReview({ instance: f.root }); };
  for (const match of [{ exceptWord: ['author'] }, { glob: ['src/**'], exceptWord: ['author'] }])
    assert.throws(() => load(match), /trigger billing: exceptWord narrows contains only; add contains to the same match, or remove exceptWord/, JSON.stringify(match));
  for (const exceptWord of [[], 'author', null]) assert.throws(() => load({ contains: ['auth'], exceptWord }), /trigger billing: exceptWord must be a non-empty list of words; list at least one, or remove exceptWord/, JSON.stringify(exceptWord));
  for (const bad of ['Author', 'co-author', 'an author', 'src/author', '*author*', '', 'caf\u00e9', 'author\n', 5, null])
    assert.throws(() => load({ contains: ['auth'], exceptWord: ['authors', bad] }), error => error.message.includes(`trigger billing: exceptWord ${JSON.stringify(bad)} is not one plain lower-case word; write each word alone, in a-z and 0-9 only, such as author`), JSON.stringify(bad));
});

test('an exceptWord word over the length limit is refused with the limit', t => {
  const f = live(t), load = word => { f.project({ schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['architect'], match: { contains: ['pay'], exceptWord: [word] } }], rules: [], adrs: [] }); return loadReview({ instance: f.root }); };
  assert.doesNotThrow(() => load('a'.repeat(200)));
  assert.throws(() => load('a'.repeat(201)), /trigger billing: an exceptWord word holds 201 characters; shorten it to at most 200/);
});

test('a rule text over the length limit is refused with the rule and the length it has', t => {
  const f = live(t), load = text => { f.project({ schemaVersion: 1, triggers: [], rules: [{ id: 'layers', reviewer: 'architect', text }], adrs: [] }); return loadReview({ instance: f.root }); };
  assert.doesNotThrow(() => load('a'.repeat(500)));
  assert.throws(() => load('a'.repeat(501)), /one line of text of at most 500 characters \(rule 1: 501 given\)/);
  assert.throws(() => load(' padded'), /one line of text of at most 500 characters\. /);
  const several = n => { f.project({ schemaVersion: 1, triggers: [], rules: Array.from({ length: n }, (_, i) => ({ id: `rule-${i}`, reviewer: 'architect', text: 'a'.repeat(501 + i) })), adrs: [] }); return () => loadReview({ instance: f.root }); };
  assert.throws(several(5), /\(rule 1: 501 given, .*rule 5: 505 given\)/); assert.throws(several(6), /\(rule 1: 501 given, .*rule 5: 505 given; \.\.\.\)/);
});

test('an exceptWord entry gained is logged as a narrowing, and one lost as withdrawn', () => {
  const list = match => ({ reviewers: ['security'], triggers: [{ id: 'kit.sensitive-word', reviewers: ['security'], match }], rules: [], adrs: [] }), seal = body => ({ ...body, digest: digest(body) });
  const changes = (from, to) => { const { previous, added, removed } = triggerChanges(seal(from), to); assert.ok(previous); return { added, removed }; }, of = word => `trigger kit.sensitive-word exceptWord:${word}`;
  const wide = list({ contains: ['auth'] }), one = list({ contains: ['auth'], exceptWord: ['author'] }), two = list({ contains: ['auth'], exceptWord: ['author', 'authors'] });
  assert.deepEqual(changes(wide, one), { added: [], removed: [of('author')] });
  assert.deepEqual(changes(one, two), { added: [], removed: [of('authors')] });
  assert.deepEqual(changes(two, one), { added: [`${of('authors')} withdrawn`], removed: [] });
  assert.deepEqual(changes(two, two), { added: [], removed: [] });
  assert.equal(triggerChanges(seal(list({ contains: ['auth'], exceptWord: 'author' })), one).previous, null, 'a kept list whose exceptWord is no list is of the wrong shape');
});

test('the first batch after the kit narrowed kit.sensitive-word logs the excepted words for the owner\'s spot review; a list frozen before still matches every substring', async t => {
  const f = live(t), first = await f.before(batchOf(ticket('US-01', ['src/a.js']))); await archive(f, first);
  const path = join(f.root, 'batches', first.runId, 'batch.json'), record = JSON.parse(readFileSync(path, 'utf8'));
  const earlier = sealed({ ...record.review, triggers: record.review.triggers.map(trigger => trigger.id === 'kit.sensitive-word' ? { ...trigger, match: { contains: STEMS } } : trigger) });
  assert.deepEqual(flagPaths(earlier, ['docs/authors.md']).required, ['security', 'code']);
  writeFileSync(path, JSON.stringify(sealed({ ...record, review: earlier })));
  const second = await f.before(again(1)); assert.equal(second.errors, undefined, JSON.stringify(second.errors));
  assert.deepEqual([second.triggerChanges.added, second.triggerChanges.removed], [[], EXCEPTED.map(word => `trigger kit.sensitive-word exceptWord:${word}`)]);
  assert.match(f.read('pm-decisions.md'), /REVIEW TRIGGERS REMOVED OR NARROWED \(owner spot review\): trigger kit\.sensitive-word exceptWord:author, trigger kit\.sensitive-word exceptWord:authors, .*\(21 in all\)\./);
});

// B8 of a real instance's first day of Router/Worker batches: the kit triggers knew only JavaScript tooling.
test('the kit triggers cover PHP, .NET, Python, Go and Rust manifests and analyzer and test configuration, at the root and nested', t => {
  const f = live(t), review = loadReview({ instance: f.root }), flagged = path => flagPaths(review, [path]).because.map(entry => entry.trigger);
  const both = names => names.flatMap(name => [name, `svc/api/${name}`]);
  for (const path of both(['composer.json', 'Directory.Packages.props', 'packages.config', 'NuGet.config', 'nuget.config', 'global.json', 'App.sln', 'App.slnx']))
    assert.ok(flagged(path).includes('kit.dependency-manifest'), path);
  for (const path of both(['phpstan.neon', 'phpstan.neon.dist', 'phpstan-baseline.neon', 'pint.json', '.php-cs-fixer.php', '.php-cs-fixer.dist.php', 'psalm.xml', 'psalm.xml.dist', 'phpunit.xml', 'phpunit.xml.dist',
    '.editorconfig', 'Directory.Build.props', 'Directory.Build.targets', '.globalconfig', 'App.ruleset', 'stylecop.json', 'App.runsettings',
    'ruff.toml', '.ruff.toml', '.flake8', 'pytest.ini', 'setup.cfg', 'mypy.ini', '.mypy.ini', 'tox.ini', '.pylintrc',
    '.golangci.yml', '.golangci.yaml', '.golangci.toml', '.golangci.json', 'rustfmt.toml', '.rustfmt.toml', 'clippy.toml', '.clippy.toml']))
    assert.ok(flagged(path).includes('kit.lint-test-config'), path);
  for (const path of ['src/composer.php', 'src/Directory.cs', 'src/setup.py', 'docs/ruff.md']) assert.ok(!flagged(path).includes('kit.lint-test-config') && !flagged(path).includes('kit.dependency-manifest'), path);
});

test('a declared-sensitive ticket is reviewed on what was authored, not on the files the team names as generated; a trigger still flags those', t => {
  const f = live(t);
  writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [], rules: [], adrs: [], generated: ['**/*.g.js', 'src/l10n/**'] }));
  // What the reviewers other than the code reviewer read: that one reads every changed file, generated or not.
  const review = loadReview({ instance: f.root }), flagged = (paths, declared) => [...new Set(flagPaths(review, paths, declared).because.filter(entry => entry.reviewer !== 'code').map(entry => entry.path))];
  assert.deepEqual(review.generated, ['**/*.g.js', 'src/l10n/**']);
  assert.deepEqual(flagged(['src/a.js', 'src/a.g.js', 'src/l10n/en.js'], ['riskFlag:payments']), ['src/a.js']);
  assert.deepEqual(flagged(['src/a.g.js'], ['riskFlag:payments']), ['src/a.g.js'], 'generated files alone are still reviewed');
  assert.deepEqual(flagged(['src/session.g.js'], []), ['src/session.g.js'], 'a trigger is not narrowed by generated');
  for (const generated of [['/abs/**'], ['a', 'a'], 'x'])
    assert.throws(() => { writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [], rules: [], adrs: [], generated })); loadReview({ instance: f.root }); }, /generated must list relative glob patterns, each once/);
});

test('adding a generated pattern goes to the owner\'s spot review, as a removed trigger does', () => {
  const base = { reviewers: ['security'], triggers: [], rules: [], adrs: [] }, seal = body => ({ ...body, digest: digest(body) });
  const changes = triggerChanges(seal(base), { ...base, generated: ['**/*.g.js'] });
  assert.deepEqual([changes.added, changes.removed], [[], ['generated **/*.g.js']]);
  assert.deepEqual(triggerChanges(seal({ ...base, generated: ['**/*.g.js'] }), base).added, ['generated **/*.g.js withdrawn']);
});

test('the kit\'s list names who takes the periodic review: a stranger, a repeated name or an empty list is refused, a project cannot set it, and a name it loses is reported as a removal', t => {
  const f = live(t), kitFile = join(f.kit, 'config/router-worker/review.json'), kitList = JSON.parse(readFileSync(kitFile, 'utf8')), write = periodic => writeFileSync(kitFile, JSON.stringify({ ...kitList, periodic }));
  const load = () => loadReview({ instance: f.root, kit: f.kit });
  const was = load(); assert.deepEqual(was.periodic, ['security', 'architect']);
  for (const periodic of [['coach'], ['security', 'security'], [], 'security']) { write(periodic); assert.throws(load, /kit\/config\/router-worker\/review\.json is not valid: periodic must name, once each/, JSON.stringify(periodic)); }
  write(['security']);
  const { added, removed } = triggerChanges(was, load());
  assert.deepEqual([added, removed], [[], ['periodic architect']]);
  write(kitList.periodic);
  const project = { schemaVersion: 1, triggers: [], rules: [], adrs: [], periodic: ['security'] };
  writeFileSync(join(f.root, PROJECT), JSON.stringify(project));
  assert.throws(load, /profiles\/review\.json is not valid: it must hold exactly schemaVersion 1, triggers, rules and adrs, and optionally generated/);
});
