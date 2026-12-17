import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathDiffs } from './review-brief.mjs';
import { EXTERNAL_REPORT } from './external-report.mjs';

// ADR 0012 decisions 14, 20 and 21: the input externalPayload checks and renders, from what reviewBrief made in memory.
// Text is read here that the internal brief only names: each ADR, each held patch, and each path's own diff.
// `made`: reviewBrief's `made`; `snapshot`: makeSnapshot's; `setting`: the effective setting; `scratch`: the disclosure check's folder.
export function payloadInput(made, { instance, snapshot, setting, scratch }) {
  const { batch, reviewer, attempt, briefDigest, tickets, paths, content, rules, adrs, verification, env, earlier } = made;
  return { reviewer, runId: batch.runId, attempt, productHead: batch.productHead, productRoot: batch.productRoot, teamRoot: instance,
    tickets: tickets.map(({ resume, ...ticket }) => resume ? { ...ticket, resume: { patch: readFileSync(join(instance, resume.patch), 'utf8') } } : ticket),
    diffs: pathDiffs(batch.productRoot, batch.productHead, paths), content,
    rules: rules.map(({ id, text }) => ({ id, text })), adrs: adrs.map(path => ({ path, text: readFileSync(join(instance, path), 'utf8') })),
    verification, env,
    // The brief's own quote of the reviewer's findings, each marked as the reviewer's, as the payload's evidence check requires.
    earlierFindings: earlier.map(finding => ({ ...finding, reviewer })),
    report: EXTERNAL_REPORT(reviewer, briefDigest), snapshot, maxPromptBytes: setting.maxPromptBytes, scanner: null, scratch };
}
