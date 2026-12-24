import { readFileSync, openSync, fstatSync, statSync, closeSync, realpathSync, constants } from 'node:fs';
import { join, sep } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { contentOf } from './product-state.mjs';
import { EXTERNAL_REPORT } from './external-report.mjs';
import { linkDigest } from './external-evidence.mjs';
import { KitError } from './kit-error.mjs';

// ADR 0012 decisions 14, 20 and 21: the input externalPayload checks and renders, from what reviewBrief made in memory.
// Text is read here that the internal brief only names: each ADR and each held patch it names. Each path's own diff comes
// from the brief, made with `pathDiffs`.
// `made`: reviewBrief's `made`; `snapshot`: makeSnapshot's; `setting`: the effective setting; `scratch`: the disclosure check's folder.
export function payloadInput(made, { instance, snapshot, setting, scratch }) {
  const { batch, reviewer, attempt, briefDigest, tickets, diffs, content, rules, adrs, verification, env, earlier, batchChanged } = made;
  if (!diffs) throw new KitError('The brief was made without its per-path diffs: its evidence is not deliverable');
  const roots = rootsOf(instance);
  return { reviewer, runId: batch.runId, attempt, productHead: batch.productHead, productRoot: batch.productRoot, teamRoot: instance,
    tickets: tickets.map(({ resume, ...ticket }) => resume ? { ...ticket, resume: { patch: teamText(instance, roots.slice(0, 1), resume.patch), paths: resume.paths } } : ticket),
    diffs, content, batchChanged,
    rules: rules.map(({ id, text }) => ({ id, text })), adrs: adrs.map(path => ({ path, text: teamText(instance, roots, path) })),
    verification, env,
    // The brief's own quote of the reviewer's findings, each marked as the reviewer's, as the payload's evidence check requires.
    earlierFindings: earlier.map(finding => ({ ...finding, reviewer })),
    report: EXTERNAL_REPORT(reviewer, briefDigest), snapshot, maxPromptBytes: setting.maxPromptBytes, scanner: null, scratch };
}

// The digest each entry of a sealed manifest's `required` holds now, read as payloadInput read it (a link's raw target);
// null when it cannot be read.
export function requiredNow({ instance, product, batch }, required) {
  const roots = rootsOf(instance), text = (under, path) => { try { return bytesDigest(Buffer.from(teamText(instance, under, path), 'utf8')); } catch { return null; } };
  return required.map(({ source, path, kind }) => source === 'product' ? (kind === 'link' ? linkDigest(product, path) : contentOf(product, [path])[path])
    : source === 'held-patch' ? text(roots.slice(0, 1), batch.tickets.find(ticket => `held/${ticket.id}.patch` === path)?.resume?.patch) : text(roots, path));
}

// The real paths a team document may lie under: the instance root and the kit it pins at kit/, which may be a link to a checkout.
function rootsOf(instance) {
  const real = realpathSync.native(instance);
  try { return [real, realpathSync.native(join(instance, 'kit'))]; } catch { return [real]; }
}

// A listed document's text, from a regular file whose real path is under one of `roots`, read through the descriptor checked.
function teamText(instance, roots, path) {
  const file = join(instance, path), refused = () => new KitError(`${path} is not a regular file of the team or its kit: it is not deliverable`);
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { throw refused(); }
  try {
    const opened = fstatSync(fd), real = realpathSync.native(file), now = statSync(real);
    if (!opened.isFile() || !roots.some(root => real.startsWith(root + sep)) || now.ino !== opened.ino || now.dev !== opened.dev) throw refused();
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
