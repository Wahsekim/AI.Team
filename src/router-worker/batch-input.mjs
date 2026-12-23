import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { teamFile } from './roots.mjs';
import { loadMethods, methodCatalog, MethodError } from './methods.mjs';
import { RULE_FILES, MAX_RULE_BYTES, markerLine } from './worker-rules.mjs';
import { need } from './refusals.mjs';
import { INPUT_ESTIMATE } from './batch-form.mjs';

// What before freezes for the workers: the input of each ticket, its methods and the worker rules.

const STOP = ['Owner stop', 'Required scope or permission change', 'Missing verification environment'];
const ref = (id, value) => ({ id, digest: digest(value) });

// The kit's methods a batch can inject, by duty: each id of the verified catalog under each duty it allows in this mode.
function methodChoices(bundle) {
  const choices = {};
  for (const method of methodCatalog(bundle).methods.filter(method => method.allowedModes.includes('router-worker')))
    for (const duty of method.allowedDuties) choices[duty] = [...(choices[duty] ?? []), method.id];
  return choices;
}
const selected = (ticket, duty) => ticket.methods[duty] && ticket.methods[duty] !== 'none' ? [ticket.methods[duty]] : [];
// The exact commands the exec worker may run for them. Git does not create the folder a file is moved into, and an
// earlier git rm of a folder's last file removes the folder: each move makes its folder at the moment it runs.
const gitCommandsOf = ticket => [
  ...(ticket.moves ?? []).map(({ from, to }) => { const folder = to.split('/').slice(0, -1).join('/'), mv = `git --literal-pathspecs mv -- "${from}" "${to}"`; return folder ? `mkdir -p -- "${folder}" && ${mv}` : mv; }),
  ...(ticket.deletes ?? []).map(path => `git --literal-pathspecs rm -q -- "${path}"`)];

// The compiler input of one ticket, built from what the PM wrote and what the team's mode profile holds.
function inputOf(ticket, { batch, profile, wrappers, product, productRoot, searchScript, limits, allPaths, gitCommands, resumedPaths, ranBefore, pkg, bundle, choices, rules }) {
  const staffing = profile.staffing, tools = staffing.exec.tools, repoId = profile.spec.project.slug;
  const amounts = Object.fromEntries(INPUT_ESTIMATE.map(key => [key, ticket.estimate[key]]));
  const policy = { schemaVersion: 2, mode: 'router-worker', approvalRef: ref('mode-switch', profile.confirmedProposal ?? profile.specDigest), stackRef: ref('team-spec', profile.spec),
    runtimeRef: ref('count-engine', 'run-n-rounds'), rosterRef: ref('worker-wrappers', wrappers),
    profiles: Object.fromEntries(['exec', 'check', 'guard'].map(duty => [duty, { wrapper: wrappers[duty], permissionRef: ref(`${duty}-staffing`, staffing[duty]) }])),
    allowedWritePaths: allPaths, allowedTools: tools, sensitivePaths: batch.sensitivePaths, verificationCommands: batch.verificationCommands,
    maxBriefChars: 20000, budgetUnit: 'input+cache_creation', maxTicketBudget: limits.authorizationPerTicket, securityReview: 'standing-batch', productRoot, searchScript,
    methodAllowlist: Object.fromEntries(['exec', 'check', 'guard'].map(duty => [duty, choices[duty] ?? []])), workerRules: rules };
  return { schemaVersion: 2,
    ticket: { id: ticket.id, title: ticket.title, goal: ticket.goal, acceptance: ticket.acceptance, acceptanceRef: ref('acceptance', ticket.acceptance), isCodeShipping: true, deliveryRequired: false, riskFlags: ticket.riskFlags ?? [], ...(ticket.readFirst ? { readFirst: ticket.readFirst } : {}) },
    mandate: { ticketId: ticket.id, repoId, approvalRef: ref('batch-ticket', ticket), policyDigest: digest(policy), allowedWritePaths: ticket.paths, allowedTools: tools,
      budgetTokens: limits.authorizationPerTicket, stopConditions: STOP, ...(gitCommands.length ? { gitCommands } : {}), ...(resumedPaths ? { resumedPaths } : {}), ...(ranBefore ? { ranBefore } : {}), ...(ticket.verificationCommands ? { verificationCommands: ticket.verificationCommands } : {}),
      ...(ticket.setupCommands ? { setupCommands: ticket.setupCommands } : {}),
      ...(pkg ? { package: { name: pkg.name, dir: pkg.dir, interfaces: pkg.interfaces, ...(pkg.conventions ? { conventions: pkg.conventions } : {}) } } : {}) },
    proposal: { assignmentId: `${ticket.id}.exec.1`, checkAssignmentId: `${ticket.id}.check.1`, duty: 'exec', attempt: 1, sessionRef: null, continuationOf: null, methodIds: selected(ticket, 'exec'),
      selectionReason: 'Planned by the PM from the backlog', checkMethodIds: selected(ticket, 'check'), checkSelectionReason: selected(ticket, 'check').length ? 'Method selected by the PM in the batch file' : 'Planned by the PM from the backlog', expectedPaths: ticket.expectedPaths ?? ticket.paths.filter(path => !path.endsWith('/**')), requestedTools: tools,
      estimate: { ref: ref('pm-estimate', amounts), ...amounts } },
    catalog: methodCatalog(bundle), policy,
    baseline: { repoId, commit: product.head, candidateRef: ref('product-head', product.head) } };
}

// The rules files the workers follow, each found as a worker reads it (the team root first, then kit/), for the engine's
// arguments: a worker that skips its wrapper's reading list still has them. A batch whose workers would have none does not open.
// WORKER_RULES_MISSING: no file of the team's or the kit's own is at the path. WORKER_RULES_INVALID: the file's text cannot be frozen.
function workerRules(instance) {
  const kit = realpathSync(join(instance, 'kit'));
  return Object.fromEntries(Object.entries(RULE_FILES).map(([name, file]) => {
    // A link or a folder in the team root would let the kit's copy stand in for the team's file unnoticed.
    const own = lstatSync(join(instance, file), { throwIfNoEntry: false });
    need(!own || own.isFile(), `${file} in the team root is ${own?.isSymbolicLink() ? 'a symbolic link' : 'not a regular file'}; the workers of a batch get their rules from it, and a link is not followed. Nothing was started. Replace it with the file itself`, 'WORKER_RULES_MISSING');
    const at = teamFile(instance, file);
    need(at, `${file} is found neither in the team root nor under kit/ (a link is not followed); the workers of a batch get their rules from it, and a kit seed (.template.md) is not a stand-in. Nothing was started. Restore it from the team's history`, 'WORKER_RULES_MISSING');
    // lstat judges the last name of the path only: through a linked folder above it, a file outside the team would be frozen as the team's.
    const real = realpathSync(join(instance, at));
    need(real === join(at === file ? instance : kit, file), `${at} in the team root is reached through a symbolic link (it is ${real}); the workers of a batch get their rules from the team's own file or the kit's, and a link is not followed. Nothing was started. Replace the linked folder with the folder itself`, 'WORKER_RULES_MISSING');
    const bytes = readFileSync(join(instance, at));
    let text; try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { text = null; }
    need(text !== null && !text.includes('\0') && text.trim() && bytes.length <= MAX_RULE_BYTES, `${at} is empty, not UTF-8 text, or longer than ${MAX_RULE_BYTES} bytes (it holds ${bytes.length}); the workers of a batch get their rules from it whole. Nothing was started. Write the rules in it, within that size`, 'WORKER_RULES_INVALID');
    const marked = markerLine(text);
    need(!marked, `${at} line ${marked?.line} begins with "${marked?.mark}", as the lines do that mark where a worker's rules begin and end in its prompt; a worker could take the text after it for something other than this file. Nothing was started. Reword that line`, 'WORKER_RULES_INVALID');
    return [name, { path: at, digest: bytesDigest(bytes), text }];
  }));
}
function verifiedMethods() {
  try { return loadMethods(); } catch (error) { if (error instanceof MethodError) need(false, `The kit's method catalog cannot be verified (${error.message}); nothing was started. Restore the kit's pinned config/router-worker/catalog.json and agents/skill-packs/ files`); throw error; }
}

export { methodChoices, gitCommandsOf, inputOf, workerRules, verifiedMethods };
