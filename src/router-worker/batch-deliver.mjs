import { readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { git, gitRun } from './lease.mjs';
import { ARCHIVE, RUN_ID, oneLine, plain, given } from './batch-files.mjs';
import { settles } from './batch-record.mjs';
import { intact } from './batch-record.mjs';
import { archivedCommits } from './review-periodic.mjs';
import { lockedIn } from './review-judge.mjs';

// What happens to a batch's commits after settle: pushed, the pipeline's result, merged, or abandoned. The kit checks pushed and
// merged against the remote-tracking refs the PM fetched, read only; a pipeline's result, and a merge the kit cannot match, is the PM's statement.
// Detail: batch-reference.md, "Delivery after settle".
export const DELIVERY_FILE = 'delivery.jsonl', STATES = ['pushed', 'pipeline-passed', 'pipeline-failed', 'merged', 'abandoned'], FINAL = ['merged', 'abandoned'];
export const DELIVER_COMMAND = 'rw-batch.mjs deliver --instance <instance-root> --run <run id> --state <pushed|pipeline-passed|pipeline-failed|merged|abandoned> [--ref <branch or merge request>] [--note "<text>"]';
const LEDGER = 'pm-decisions.md', MODE_FILE = 'profiles/team-mode.json', STATEMENT = "the PM's statement; the kit cannot see the pipeline or the forge";
// How far back on the target branch a squashed merge is looked for.
const SQUASH_SCAN = 500;
export const REMOTE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._/#-]+$/;
class Refusal extends Error {}
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

// The sealed lines of a batch's delivery record, oldest first; a line that was changed is reported, never skipped.
export function deliveryOf(instance, runId) {
  // No log is no delivery recorded; a log that cannot be read is not that.
  let text; try { text = readFileSync(join(instance, ARCHIVE, runId, DELIVERY_FILE), 'utf8'); } catch (error) { return { lines: [], last: null, ...(error?.code === 'ENOENT' ? {} : { broken: true }) }; }
  const lines = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } });
  // A line no digest can be taken of (a number JSON does not hold) is a changed line.
  const whole = line => { try { return intact(line, 'batch-delivery'); } catch { return false; } };
  const broken = lines.some(line => !whole(line) || line.runId !== runId);
  return { lines, last: lines.at(-1) ?? null, broken };
}
// The word --after takes for the record a caller read last.
export const afterOf = line => line ? line.digest.replace('sha256:', '').slice(0, 8) : 'none';
const said = line => line ? `${line.state}${line.ref ? ` on ${plain(line.ref)}` : ''} at ${line.recordedAt}` : 'none recorded';
const reachable = (product, shas, ref) => shas.every(sha => gitRun(product, ['merge-base', '--is-ancestor', sha, ref]).status === 0);
// The product's remotes, as settle records them for the batch; null when Git cannot say, which before reads as a remote.
export const remotesOf = product => { const out = typeof product === 'string' ? git(product, 'remote') : null; return out === null ? null : out.split('\n').filter(Boolean).sort(); };

// The newest settled batch that committed is merged or abandoned before the next batch opens. Not for a batch settled before the
// kit recorded delivery, nor for one whose product had no remote when it was settled: the settlement decides it, once.
export function undelivered(instance, archived) {
  const newest = archived.filter(({ id, record }) => intact(record, 'batch-open') && record.runId === id && settles(readJSON(join(instance, ARCHIVE, id, 'settlement.json')), id))
    .sort((a, b) => b.record.openedAt.localeCompare(a.record.openedAt))
    .map(({ id }) => ({ id, commits: archivedCommits(instance, id)?.commits ?? [] })).find(entry => entry.commits.length);
  const remotes = newest && readJSON(join(instance, ARCHIVE, newest.id, 'settlement.json')).delivery?.remotes;
  if (remotes === undefined || (Array.isArray(remotes) && !remotes.length)) return null;
  const { last, broken } = deliveryOf(instance, newest.id);
  if (!broken && FINAL.includes(last?.state)) return null;
  return `Batch ${plain(newest.id)} committed ${newest.commits.length} commit(s) and has no final delivery state (${broken ? `${ARCHIVE}/${plain(newest.id)}/${DELIVERY_FILE} was changed` : `last: ${said(last)}`}): a batch's work is done once its commits are merged. Nothing was started. Get it through in attended work (push, pipeline, merge as merge_policy in profiles/project.md says) and record each step: rw-batch.mjs deliver --instance <instance-root> --run ${plain(newest.id)} --state merged [--ref <merge request, or remote/branch when not the default>]; if it will not be delivered: rw-batch.mjs deliver --instance <instance-root> --run ${plain(newest.id)} --state abandoned --note "<why>"`;
}

// A patch-id per commit of `args` (a diff or a log -p), as [patch id, commit] pairs; null when Git fails, an older Git without --verbatim too.
// Verbatim keeps whitespace: "New York" and "NewYork" are different changes.
function patchIds(product, args) {
  // Bytes, not text: decoding would turn every byte that is not UTF-8 into the same replacement character.
  const diff = gitRun(product, [args[0], '--no-color', '--no-ext-diff', '--no-textconv', ...args.slice(1)], { encoding: 'buffer' });
  if (diff.status !== 0) return null;
  const ids = gitRun(product, ['patch-id', '--verbatim'], { input: diff.stdout });
  return ids.status === 0 ? ids.stdout.split('\n').filter(Boolean).map(line => line.split(' ')) : null;
}
// The product's config and attributes can name a merge driver that keeps one side and so proves nothing (merge=<driver>,
// merge.default, merge.text.driver). Merges run in a bare repository that borrows the product's objects and reads no config or
// attributes but Git's own; it is removed after.
const CLEAN = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1' };
function inCleanRoom(product, base, last, run) {
  const common = git(product, 'rev-parse', '--path-format=absolute', '--git-common-dir')?.trim();
  if (!common) return null;
  const room = mkdtempSync(join(tmpdir(), 'rw-deliver-'));
  try {
    if (gitRun(room, ['init', '-q', '--bare'], { env: CLEAN }).status !== 0) return null;
    writeFileSync(join(room, 'objects', 'info', 'alternates'), `${join(common, 'objects')}\n`);
    return run(merges(room, base, last));
  } finally { rmSync(room, { recursive: true, force: true }); }
}
// Whether commit `at` holds the batch's whole change (base to last) in place: merging the batch into `at` changes nothing.
// A same patch is not enough: it can sit in another section of a file whose lines repeat.
const merges = (room, base, last) => at => {
  const merged = gitRun(room, ['-c', 'core.attributesFile=/dev/null', 'merge-tree', '--write-tree', '--merge-base', base, at, last], { env: CLEAN });
  return merged.status === 0 && merged.stdout.split('\n')[0] === gitRun(room, ['rev-parse', `${at}^{tree}`], { env: CLEAN }).stdout.trim();
};
// How `ref` holds the batch, read only: its commits themselves; each commit there or as the same patch among the commits `ref`
// gained since the batch's base (a rebase merge, the scope of git cherry); or the batch's whole change as one commit among the last
// SQUASH_SCAN of the branch (a squash merge; a merge commit counts by its diff to its first parent). A patch match counts only once
// one of the matched commits holds the batch's change in place.
function heldBy(product, shas, ref) {
  if (reachable(product, shas, ref)) return { method: 'ancestry', matched: shas };
  const base = `${shas[0]}^`, last = shas.at(-1);
  if (!git(product, 'rev-parse', '--verify', '--quiet', `${base}^{commit}`)) return null;
  const own = new Map((patchIds(product, ['log', '-p', '--format=commit %H', `${base}..${last}`]) ?? []).map(([id, sha]) => [sha, id]));
  const landed = (patchIds(product, ['log', '-p', '--format=commit %H', `${base}..${ref}`]) ?? []).filter(([id]) => [...own.values()].includes(id));
  const cherries = shas.every(sha => landed.some(([id]) => id === own.get(sha))) ? landed.map(([, sha]) => sha) : [];
  const [batch] = patchIds(product, ['diff', base, last]) ?? [];
  const squashes = batch ? (patchIds(product, ['log', '-p', '--diff-merges=first-parent', '--format=commit %H', `--max-count=${SQUASH_SCAN}`, `${base}..${ref}`]) ?? []).filter(([id]) => id === batch[0]).map(([, sha]) => sha) : [];
  if (!cherries.length && !squashes.length) return null;
  return inCleanRoom(product, base, last, holds => {
    if (cherries.some(holds)) return { method: 'cherry', matched: shas };
    const squash = squashes.find(holds);
    return squash ? { method: 'squash-patch-id', matched: [squash] } : null;
  });
}
// A remote's own default: the branch of that remote its HEAD names. With no HEAD, or one that names no such branch (the forge renamed it), its main and master.
const defaultsOf = (product, remote) => { const own = `refs/remotes/${remote}/`, at = name => git(product, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`), head = git(product, 'symbolic-ref', '--quiet', `${own}HEAD`)?.trim();
  return head?.startsWith(own) && at(head) ? [head] : ['main', 'master'].map(name => own + name).filter(at); };
const remoteBranch = (product, ref) => {
  const name = `refs/remotes/${ref}`;
  need(REMOTE_BRANCH.test(ref) && !ref.includes('..') && git(product, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`), `${plain(ref)} is not a remote-tracking branch of the product ("origin/work"). The kit never fetches: push, then git fetch, then record it`);
  return name;
};

// pushed: the named remote-tracking branch holds every commit. merged: a remote's default branch, or the <remote>/<branch> --ref
// names, holds them by ancestry or as the same change; a merge the kit cannot match is the PM's statement, with --ref and --note.
function evidenceOf(product, state, ref, note, shas) {
  if (state === 'pushed') {
    need(ref, 'pushed is recorded with --ref <remote>/<branch>, the remote-tracking branch the commits were pushed to ("origin/work")');
    const name = remoteBranch(product, ref);
    need(reachable(product, shas, name), `The batch's commits are not all on ${plain(ref)}: push them, then git fetch, then record it`);
    return { verified: true, method: 'ancestry', remoteRef: name, tip: git(product, 'rev-parse', name).trim(), matched: shas };
  }
  if (state !== 'merged') return { verified: false, by: STATEMENT };
  const remotes = remotesOf(product) ?? [], named = ref && remotes.includes(ref.split('/')[0]) && ref.includes('/');
  const targets = named ? [remoteBranch(product, ref)] : remotes.flatMap(remote => defaultsOf(product, remote));
  for (const target of targets) {
    const held = heldBy(product, shas, target);
    if (held) return { verified: true, ...held, remoteRef: target, tip: git(product, 'rev-parse', target).trim() };
  }
  need(ref && note, `The batch's commits are not on ${targets.map(plain).join(', ') || 'a default branch of a remote (none found)'}: not by ancestry, not as the same patches, and not as one squashed commit among its last ${SQUASH_SCAN} (patches compared by git patch-id --verbatim, whitespace included; the matched commit must hold the whole change in the same place, merging the batch into it changing nothing). git fetch, then record it; a merge to another branch is named with --ref <remote>/<branch>. A merge the kit cannot match (conflicts resolved in the merge request, several batches squashed together) is recorded as your statement with --ref <merge request> --note "<what was merged where>"`);
  return { verified: false, by: `the PM's statement; the kit found the batch's commits on none of ${targets.join(', ') || 'the remotes\' default branches'}`, searched: targets };
}

export function recordDelivery({ teamRoot, instanceRoot, runId, state, ref, note, after }) {
  try {
    let instance;
    try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
    need(instance, 'An instance root is required');
    let folders; try { folders = readdirSync(join(instance, ARCHIVE)); } catch { folders = []; }
    need(typeof runId === 'string' && RUN_ID.test(runId) && folders.includes(runId), 'No archived batch of that id; a batch is delivered once commit has archived it');
    need(STATES.includes(state), `--state is one of ${STATES.join(', ')}`);
    need(ref === undefined || oneLine(ref), `--ref is one line of at most 200 characters${given(ref)}`);
    need(note === undefined || oneLine(note), `--note is one line of at most 200 characters${given(note)}`);
    need(after === undefined || /^([0-9a-f]{8}|none)$/.test(after), '--after is the first 8 characters of the digest of the last record, or none');
    const record = readJSON(join(instance, ARCHIVE, runId, 'batch.json')), product = readJSON(join(instance, MODE_FILE))?.spec?.project?.productRoot;
    need(intact(record, 'batch-open') && record.runId === runId, `The batch record of ${runId} is missing or was changed`);
    need(typeof product === 'string', 'The mode profile does not name the product repository');
    const shas = (archivedCommits(instance, runId)?.commits ?? []).map(commit => commit.sha);
    need(shas.length, `Batch ${runId} committed nothing; it needs no delivery. Record no state for it, abandoned included: once the batch is settled, the next batch does not wait for it`);
    need(state !== 'abandoned' || note, 'abandoned is recorded with --note "<why the commits will not be delivered>"');
    const mayFollow = evidence => {
      const { lines, last, broken } = deliveryOf(instance, runId);
      need(!broken, `${ARCHIVE}/${runId}/${DELIVERY_FILE} was changed; restore it from the team's history`);
      need(after === undefined || after === afterOf(last), `The delivery of ${runId} changed meanwhile (last: ${said(last)}), and nothing was recorded. Run the same finish again: it skips what is on record`);
      need(!FINAL.includes(last?.state), `Batch ${runId} already has its final delivery state (${last?.state})`);
      const again = evidence && after !== undefined && state === 'pushed' && last?.state === 'pipeline-failed' && evidence.tip === lines.findLast(line => line.state === 'pushed')?.evidence.tip;
      need(!again, `${plain(ref)} holds the commit whose pipeline failed (${evidence?.tip?.slice(0, 8)}), so it is no new push, and nothing was recorded. Push the fix, then git fetch, then finish again`);
    };
    mayFollow();
    // Git may take long, and other commands wait while the lock is held, so the evidence is gathered before it.
    const evidence = evidenceOf(product, state, ref, note, shas);
    const body = { schemaVersion: 1, stage: 'batch-delivery', runId, state, ...(ref ? { ref } : {}), ...(note ? { note } : {}), commits: shas.length, evidence, recordedAt: new Date().toISOString() }, line = { ...body, digest: digest(body) };
    lockedIn(instance, () => {
      mayFollow(evidence);
      appendToLedger(join(instance, ARCHIVE, runId, DELIVERY_FILE), JSON.stringify(line) + '\n');
      appendToLedger(join(instance, LEDGER), `${body.recordedAt.slice(0, 10)} BATCH ${runId} DELIVERY ${state}${ref ? ` (${plain(ref)})` : ''}: ${evidence.verified ? `verified (${evidence.method}), its ${shas.length} commit(s) are on ${evidence.remoteRef} at ${evidence.tip.slice(0, 8)}` : evidence.by}${note ? `; ${plain(note)}` : ''}.\n`);
    }, join(ARCHIVE, runId, DELIVERY_FILE));
    return line;
  } catch (error) {
    return { errors: [{ code: 'DELIVERY_REFUSED', field: 'delivery', reason: error instanceof Refusal ? error.message : `The delivery could not be recorded: ${error?.code ?? error?.message}` }] };
  }
}
