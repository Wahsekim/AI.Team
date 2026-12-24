// plan-check hints at a file the goal or the acceptance deletes or moves and no field declares (batch-reference.md, "Plan checks").
// Synthetic tickets only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { runPlanChecks } from '../src/router-worker/plan-checks.mjs';
import { live, ticket, batchOf } from './fixtures/router-worker/review.mjs';

const RULE = 'undeclared-delete', A = 'src/old/list.js', B = 'src/old/sort.js', C = 'src/app.js';
const product = mkdtempSync(join(tmpdir(), 'rw-undeclared-'));
test.after(() => rmSync(product, { recursive: true, force: true }));
for (const path of [A, B, C, 'lib/old/list.js', 'docs/plan.md']) { mkdirSync(dirname(join(product, path)), { recursive: true }); writeFileSync(join(product, path), '// x\n'); }

const drafted = (goal, extra = {}) => ({ id: 'T-01', goal, acceptance: ['The list keeps its order.'], paths: [A, B, C, 'src/new.js'], ...extra });
const checked = (tickets, config = {}, root = product) => runPlanChecks(tickets, { schemaVersion: 1, ...config }, root)[RULE];
const DELETE = (...paths) => `says that ${paths.join(', ')} is deleted, and no "deletes" entry declares it. A worker cannot delete a file: it can only empty it, and the ticket then fails its check. Write "deletes": [${paths.map(path => `"${path}"`).join(', ')}] in the ticket`;
const MOVE = (...paths) => `says that ${paths.join(', ')} is moved or renamed, and no "moves" entry declares it. A worker cannot move a file: it can only empty it, and the ticket then fails its check. Write "moves": [${paths.map(path => `{"from": "${path}", "to": "<new path>"}`).join(', ')}] in the ticket`;
const said = result => (result?.findings ?? []).map(finding => finding.text);

const WARNS = [
  ['Delete src/old/list.js and src/old/sort.js.', [DELETE(A, B)]],
  ['The files src/old/list.js and src/old/sort.js are deleted.', [DELETE(A, B)]],
  ['Both files (`src/old/list.js`, `src/old/sort.js`) are removed.', [DELETE(A, B)]],
  ['Remove the unused module list.js.', [DELETE(A)]],
  ['Move the sorter into src/new.js, then delete sort.js.', [DELETE(B)]],
  ['Delete these files:\n- src/old/list.js\n- src/old/sort.js', [DELETE(A, B)]],
  ['Files to delete: src/old/list.js, src/old/sort.js.', [DELETE(A, B)]],
  ['This ticket removes src/old/list.js from the repository.', [DELETE(A)]],
  ['The list is simpler by removing src/old/list.js.', [DELETE(A)]],
  ['src/old/list.js must be deleted, and src/app.js imports src/new.js.', [DELETE(A)]],
  ['When src/new.js holds the sorter, delete src/old/sort.js.', [DELETE(B)]],
  ['Delete src/old/list.js and remove the import from src/app.js.', [DELETE(A)]],
  ['Delete src/old/list.js; do not change src/app.js.', [DELETE(A)]],
  ['Rename src/old/list.js to src/list.js.', [MOVE(A)]],
  ['Move src/old/list.js and src/old/sort.js to src/lib/.', [MOVE(A, B)]],
  ['src/old/sort.js is moved to the lib folder.', [MOVE(B)]],
  ['Move src/old/sort.js to src/sort.js and delete src/old/list.js.', [DELETE(A), MOVE(B)]],
  ['src/old/list.js has been renamed to src/list.js.', [MOVE(A)]],
  ['Supprimer src/old/list.js et src/old/sort.js.', [DELETE(A, B)]],
  ['Le fichier src/old/list.js est supprimé du dépôt.', [DELETE(A)]],
  ['Renommer src/old/list.js en src/list.js.', [MOVE(A)]],
  ['Les fichiers list.js et sort.js sont déplacés vers src/lib/.', [MOVE(A, B)]],
];
for (const [text, expected] of WARNS) test(`${RULE} warns: ${text}`, () => {
  assert.deepEqual(said(checked([drafted(text)])), expected, 'in the goal');
  assert.deepEqual(said(checked([drafted('Tidy the list.', { acceptance: ['The list keeps its order.', text] })])), expected, 'in an acceptance clause');
});

const QUIET = [
  `Show this message: \u201c${'Read this. '.repeat(40)}Delete src/old/list.js. Then go on.\u201d`,
  'Move src/old/list.js to Node.js streams.',
  'Move src/old/list.js to async/await.',
  'Move src/old/list.js to CI/CD.',
  'Remove src/old/list.js from the project manifest.',
  'Move src/old/list.js to docs/ in a later ticket.',
  'Remove the import from src/old/list.js.',
  'Remove the unused helper in src/old/list.js and src/old/sort.js.',
  'Remove src/old/list.js from the exports of src/app.js.',
  'Remove the src/old/list.js import.',
  "Delete src/old/list.js's header.",
  'Do not delete src/old/list.js.',
  "Don't remove or rename src/old/list.js.",
  'src/old/list.js is not removed.',
  'Neither src/old/list.js nor src/old/sort.js is deleted.',
  'Simplify src/app.js without deleting src/old/list.js.',
  'The import in src/old/list.js is removed.',
  'The sorter of src/old/sort.js is moved to src/new.js.',
  'Move the sorter from src/old/sort.js to src/new.js.',
  'Move src/old/list.js to the new API.',
  'Move src/old/list.js to the top of the import order.',
  'Show an error when src/old/list.js is deleted.',
  'src/old/list.js is deleted in a later ticket.',
  'Removing src/old/list.js is out of scope.',
  'The button in src/app.js reads "Delete list.js now".',
  'src/app.js runs `git rm src/old/list.js` on demand.',
  'Remove dead code from src/old/list.js and src/old/sort.js.',
  'The cleanup job deletes src/old/list.js after a day.',
  'Add a test that fails when list.js is moved to src/lib/.',
  'Delete src/gone.js and docs/plan.md.',
  'Sort the rows in src/old/list.js and delete expired rows.',
  "Supprimer l'import de src/old/list.js.",
  'Ne pas supprimer src/old/list.js.',
  "src/old/list.js n'est pas supprimé.",
  'Retirer src/old/list.js de la liste des modules.',
];
for (const text of QUIET) test(`${RULE} leaves alone: ${text}`, () => {
  assert.deepEqual(said(checked([drafted(text)])), [], 'in the goal');
  assert.deepEqual(said(checked([drafted('Tidy the list.', { acceptance: [text] })])), [], 'in an acceptance clause');
});

test(`${RULE} names only a path no deletes or moves entry covers`, () => {
  const goal = 'Delete src/old/list.js and src/old/sort.js.';
  assert.deepEqual(said(checked([drafted(goal, { deletes: [A] })])), [DELETE(B)]);
  assert.deepEqual(said(checked([drafted(goal, { deletes: [A], moves: [{ from: B, to: 'src/new.js' }] })])), []);
});

test(`${RULE} judges a file under a folder grant or in expectedPaths, and a file name only when one path of the ticket has it`, () => {
  assert.deepEqual(said(checked([drafted('Delete src/old/list.js.', { paths: ['src/**'], expectedPaths: [B] })])), [DELETE(A)]);
  assert.deepEqual(said(checked([drafted('Delete sort.js.', { paths: ['src/**'], expectedPaths: [B] })])), [DELETE(B)]);
  assert.deepEqual(said(checked([drafted('Delete list.js.', { paths: [A, 'lib/old/list.js'] })])), []);
  assert.deepEqual(said(checked([drafted('Delete src/new.js.')])), [], 'src/new.js is not in the product yet');
});

test(`${RULE} names each ticket once per field, is absent when no text deletes or moves a path, and can be turned off but never refuse`, () => {
  const goal = 'Delete src/old/list.js.', twice = drafted(goal, { acceptance: ['src/old/list.js is deleted.'] });
  assert.deepEqual(checked([twice, { ...drafted(goal), id: 'T-02' }]), { mode: 'hint', applied: true, findings: ['T-01', 'T-02'].map(id => ({ ticket: id, text: DELETE(A) })) });
  assert.equal(checked([drafted('Tidy the list.')]), undefined, 'the batch seals the record it sealed before the rule existed');
  assert.deepEqual(checked([twice], { rules: { [RULE]: 'off' } }), { mode: 'off', applied: false, findings: [] });
  assert.equal(checked([twice], {}, null).applied, false, 'with no product root the rule does not apply');
});

test(`${RULE} reads a draft that is not validated yet without throwing`, () => {
  assert.deepEqual(said(checked([drafted('Delete src/old/list.js.', { expectedPaths: 'src', deletes: 'src', moves: [null, 7, {}] })])), [DELETE(A)]);
  assert.deepEqual(said(checked([drafted('Delete src/old/list.js.', { expectedPaths: [7], deletes: [7], moves: {} })])), [DELETE(A)]);
});

test(`${RULE} reads the longest text of a brief in a bounded time, and no longer one`, () => {
  const parts = ['delete the ', 'src/old/list.js, ', 'src/old/list.js and the ', 'and ', 'remove src/old/list.js , ', 'if ', ', remove src/old/list.js, ', '\u201c', '\u00ab', '"', '`', '\n', '\n ', ' ', '- ', "l'", '(', 'a/', '1', '\u0301', '\u0344'];
  const fill = (part, size) => part.repeat(Math.floor(size / part.length)), texts = [...parts.map(part => fill(part, 3900)), fill('\u0344', 1950) + fill('\u0f73', 1950), fill('if ', 1900) + fill(', remove src/old/list.js, ', 2000)];
  for (const text of [...texts, ...parts.map(part => fill(part, 9950)), fill('\u0344', 9950) + fill('\u0f73', 9950)]) {
    const started = performance.now();
    checked([drafted(text, { acceptance: [text, text, text, text].map(item => `${item} src/old/list.js`) })]);
    assert.ok(performance.now() - started < 1500, `${JSON.stringify(text.slice(0, 30))}, ${text.length} characters: ${Math.round(performance.now() - started)} ms`);
  }
  const goal = 'Delete src/old/list.js.', tidy = 'It is tidy. '.repeat(300);
  assert.equal(said(checked([drafted(goal, { acceptance: [tidy, tidy, tidy] })])).length, 1);
  assert.deepEqual(said(checked([drafted(goal, { acceptance: Array(6).fill(tidy) })])), [], 'over a brief');
  assert.deepEqual(said(checked([drafted(`${goal} ${tidy}${tidy}`)])), [], 'over a goal');
});

test('CLI: plan-check passes a draft with an undeclared deletion and prints the hint, and before opens it with the same hint', async t => {
  const f = live(t), draft = join(f.base, 'draft.json'), batch = () => batchOf(ticket('T-01', ['src/app.js'], { goal: 'Delete src/app.js.' }));
  writeFileSync(draft, JSON.stringify(batch()));
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', draft, '--instance', f.root], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const found = JSON.parse(run.stdout).planChecks[RULE];
  assert.deepEqual(found, { mode: 'hint', applied: true, findings: [{ ticket: 'T-01', text: DELETE('src/app.js') }] });
  const record = await f.before(batch());
  assert.equal(record.errors, undefined, JSON.stringify(record.errors));
  assert.deepEqual(record.planChecks[RULE], found);
});
