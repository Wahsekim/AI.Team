import { readFileSync, readdirSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { git, gitRun } from './lease.mjs';
import { ARCHIVE, RUN_ID, oneLine, plain, defaultBranches, settles } from './batch.mjs';
import { intact } from './batch-close.mjs';
import { archivedCommits } from './review-periodic.mjs';

// What happens to a batch's commits after settle: pushed, the pipeline's result, merged, or abandoned. The kit checks pushed and
// merged against the remote-tracking refs the PM fetched, read only; a pipeline's result is the PM's statement.
// Detail: batch-reference.md, "Delivery after settle".
export const DELIVERY_FILE = 'delivery.jsonl', STATES = ['pushed', 'pipeline-passed', 'pipeline-failed', 'merged', 'abandoned'], FINAL = ['merged', 'abandoned'];
export const DELIVER_COMMAND = 'rw-batch.mjs deliver --instance <instance-root> --run <run id> --state <pushed|pipeline-passed|pipeline-failed|merged|abandoned> [--ref <branch or merge request>] [--note "<text>"]';
const LEDGER = 'pm-decisions.md', MODE_FILE = 'profiles/team-mode.json', STATEMENT = "the PM's statement; the kit cannot see the pipeline or the forge";
const REMOTE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._/-]+$/;
class Refusal extends Error {}
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

// The sealed lines of a batch's delivery record, oldest first; a line that was changed is reported, never skipped.
export function deliveryOf(instance, runId) {
  let text; try { text = readFileSync(join(instance, ARCHIVE, runId, DELIVERY_FILE), 'utf8'); } catch { return { lines: [], last: null }; }
  const lines = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } });
  const broken = lines.some(line => !intact(line, 'batch-delivery') || line.runId !== runId);
  return { lines, last: lines.at(-1) ?? null, broken };
}
const said = line => line ? `${line.state}${line.ref ? ` on ${plain(line.ref)}` : ''} at ${line.recordedAt}` : 'none recorded';
const reachable = (product, shas, ref) => shas.every(sha => gitRun(product, ['merge-base', '--is-ancestor', sha, ref]).status === 0);

// The newest settled batch that committed is merged or abandoned before the next batch opens.
// Not for a batch settled before the kit recorded delivery, nor for a product with no remote to deliver to.
export function undelivered(instance, archived, productRoot) {
  if (!(git(productRoot, 'remote') ?? '').trim()) return null;
  const newest = archived.filter(({ id, record }) => intact(record, 'batch-open') && record.runId === id && settles(readJSON(join(instance, ARCHIVE, id, 'settlement.json')), id))
    .sort((a, b) => b.record.openedAt.localeCompare(a.record.openedAt))
    .map(({ id }) => ({ id, commits: archivedCommits(instance, id)?.commits ?? [] })).find(entry => entry.commits.length);
  if (!newest || !readJSON(join(instance, ARCHIVE, newest.id, 'settlement.json')).delivery) return null;
  const { last, broken } = deliveryOf(instance, newest.id);
  if (!broken && FINAL.includes(last?.state)) return null;
  return `Batch ${plain(newest.id)} committed ${newest.commits.length} commit(s) and has no final delivery state (${broken ? `${ARCHIVE}/${plain(newest.id)}/${DELIVERY_FILE} was changed` : `last: ${said(last)}`}): a batch's work is done once its commits are merged. Nothing was started. Get it through in attended work (push, pipeline, merge as merge_policy in profiles/project.md says) and record each step: rw-batch.mjs deliver --instance <instance-root> --run ${plain(newest.id)} --state merged [--ref <merge request>]; if it will not be delivered: rw-batch.mjs deliver --instance <instance-root> --run ${plain(newest.id)} --state abandoned --note "<why>"`;
}

// The remote-tracking branches that hold all of `shas`: the one named for pushed, a remote's default branch for merged.
function evidenceOf(product, state, ref, shas) {
  if (state === 'pushed') {
    need(ref, 'pushed is recorded with --ref <remote>/<branch>, the remote-tracking branch the commits were pushed to ("origin/work")');
    const name = `refs/remotes/${ref}`;
    need(REMOTE_BRANCH.test(ref) && !ref.includes('..') && git(product, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`), `${plain(ref)} is not a remote-tracking branch of the product ("origin/work"). The kit never fetches: push, then git fetch, then record it`);
    need(reachable(product, shas, name), `The batch's commits are not all on ${plain(ref)}: push them, then git fetch, then record it`);
    return { verified: true, remoteRef: name, tip: git(product, 'rev-parse', name).trim() };
  }
  if (state !== 'merged') return { verified: false, by: STATEMENT };
  const defaults = defaultBranches(product), refs = (git(product, 'for-each-ref', '--format=%(refname)', 'refs/remotes/') ?? '').split('\n')
    .filter(name => name && defaults.includes(name.split('/').slice(3).join('/')));
  const found = refs.find(name => reachable(product, shas, name));
  need(found, `The batch's commits are not all on the default branch of a remote (${refs.map(plain).join(', ') || 'none found'}). git fetch, then record it. A merge that squashed or rebased them leaves other commits there: record that batch abandoned, with a note naming the merge`);
  return { verified: true, remoteRef: found, tip: git(product, 'rev-parse', found).trim() };
}

export function recordDelivery({ teamRoot, instanceRoot, runId, state, ref, note }) {
  try {
    let instance;
    try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
    need(instance, 'An instance root is required');
    let folders; try { folders = readdirSync(join(instance, ARCHIVE)); } catch { folders = []; }
    need(typeof runId === 'string' && RUN_ID.test(runId) && folders.includes(runId), 'No archived batch of that id; a batch is delivered once commit has archived it');
    need(STATES.includes(state), `--state is one of ${STATES.join(', ')}`);
    need(ref === undefined || oneLine(ref), '--ref is one line of at most 200 characters');
    need(note === undefined || oneLine(note), '--note is one line of at most 200 characters');
    need(state !== 'abandoned' || note, 'abandoned is recorded with --note "<why the commits will not be delivered>"');
    const record = readJSON(join(instance, ARCHIVE, runId, 'batch.json')), product = readJSON(join(instance, MODE_FILE))?.spec?.project?.productRoot;
    need(intact(record, 'batch-open') && record.runId === runId, `The batch record of ${runId} is missing or was changed`);
    need(typeof product === 'string', 'The mode profile does not name the product repository');
    const shas = (archivedCommits(instance, runId)?.commits ?? []).map(commit => commit.sha);
    need(shas.length, `Batch ${runId} committed nothing; it needs no delivery`);
    const { last, broken } = deliveryOf(instance, runId);
    need(!broken, `${ARCHIVE}/${runId}/${DELIVERY_FILE} was changed; restore it from the team's history`);
    need(!FINAL.includes(last?.state), `Batch ${runId} already has its final delivery state (${last?.state})`);
    const evidence = evidenceOf(product, state, ref, shas);
    const body = { schemaVersion: 1, stage: 'batch-delivery', runId, state, ...(ref ? { ref } : {}), ...(note ? { note } : {}), commits: shas.length, evidence, recordedAt: new Date().toISOString() }, line = { ...body, digest: digest(body) };
    appendFileSync(join(instance, ARCHIVE, runId, DELIVERY_FILE), JSON.stringify(line) + '\n');
    appendFileSync(join(instance, LEDGER), `${body.recordedAt.slice(0, 10)} BATCH ${runId} DELIVERY ${state}${ref ? ` (${plain(ref)})` : ''}: ${evidence.verified ? `verified, its ${shas.length} commit(s) are on ${evidence.remoteRef} at ${evidence.tip.slice(0, 8)}` : STATEMENT}${note ? `; ${plain(note)}` : ''}.\n`);
    return line;
  } catch (error) {
    return { errors: [{ code: 'DELIVERY_REFUSED', field: 'delivery', reason: error instanceof Refusal ? error.message : `The delivery could not be recorded: ${error?.code ?? error?.message}` }] };
  }
}
