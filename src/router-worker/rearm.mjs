import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { readLease, acquireLease, releaseLease } from './lease.mjs';
import { boundaryGap } from './write-boundary.mjs';
import { byPerson, AT_TERMINAL, JOURNAL, standTeam, workerWrappers } from './switch.mjs';
import { BATCH_FILE, AFTER_FILE } from './batch.mjs';

// A live Router/Worker team whose write boundary does not hold (the file is missing or was changed, or its hook is no longer
// registered) gets the closed boundary of a standing team again, as the switch wrote it (ADR 0010, decision 12). It arms a
// control, so it is confirmed like a switch. A team installed directly has no specialist team to switch to and back.
const LEDGER = 'pm-decisions.md', MODE_FILE = 'profiles/team-mode.json';
export const REARM_COMMAND = 'node kit/scripts/team-mode.mjs boundary --instance <instance-root>';

class Refusal extends Error {}
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const refuse = error => ({ errors: [{ code: 'BOUNDARY_REFUSED', field: 'boundary', reason: error instanceof Refusal ? error.message : `The write boundary could not be rebuilt: ${/^E[A-Z]+$/.test(error?.code ?? '') ? error.code : error?.message}` }] });

function proposal({ teamRoot, instanceRoot }) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  need(!existsSync(join(instance, JOURNAL)), 'A switch was interrupted; roll it back first with: team-mode.mjs switch recover --instance <instance-root>');
  const profile = readJSON(join(instance, MODE_FILE)), productRoot = profile?.spec?.project?.productRoot;
  need(profile?.mode === 'router-worker' && profile.status === 'live' && typeof productRoot === 'string', 'The team is not live in Router/Worker mode');
  need(!existsSync(join(instance, BATCH_FILE)) && !existsSync(join(instance, AFTER_FILE)), 'A batch is open; abort it first with: rw-batch.mjs abort --instance <instance-root>');
  need(readLease({ productRoot }).status === 'free', 'A batch holds the lock on the product repository, or its state cannot be read; close the batch first');
  let wrappers; try { wrappers = workerWrappers(instance); } catch (error) { need(false, error.message); }
  const found = boundaryGap({ teamRoot: instance, productRoot, wrappers });
  need(found, 'The write boundary of this team holds; there is nothing to rebuild');
  const body = { schemaVersion: 1, stage: 'boundary-proposed', productRoot, wrappers, found,
    effect: 'the closed write boundary of a standing team is written again and its hooks are registered; the three workers may write nothing until a batch opens' };
  return { instance, kit: resolve(teamRoot), productRoot, body: { ...body, digest: digest(body) } };
}
export function proposeRearm(options) { try { return proposal(options).body; } catch (error) { return refuse(error); } }

export function rearmBoundary({ confirm, atTerminal, ...options }) {
  let lock = null, productRoot;
  try {
    const { instance, kit, body, ...planned } = proposal(options); productRoot = planned.productRoot;
    need(confirm === body.digest, 'The code does not confirm this proposal; nothing was changed');
    need(byPerson(atTerminal), `The write boundary is rebuilt only when the owner types the code of the proposal at an interactive terminal, with: ${REARM_COMMAND}; nothing was changed`);
    // No batch and no switch can start while the boundary is written.
    lock = acquireLease({ teamRoot: instance, productRoot, command: true });
    if (lock.errors) { lock = null; need(false, 'The lock on the product repository could not be taken; a batch may have started'); }
    standTeam(instance, kit, productRoot);
    const at = new Date().toISOString();
    appendFileSync(join(instance, LEDGER), `${at.slice(0, 10)} WRITE BOUNDARY REBUILT: ${body.found}; proposal ${body.digest} was confirmed ${AT_TERMINAL}.\n`);
    const record = { schemaVersion: 1, stage: 'boundary-rebuilt', found: body.found, rebuiltAt: at };
    return { ...record, digest: digest(record) };
  } catch (error) { return refuse(error); } finally { if (lock) releaseLease({ productRoot, lease: lock.lease.digest }); }
}
