import { readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { readingOf } from './read-coverage.mjs';
import { reading } from './kit-error.mjs';
import { fenced, cutContext, cappedDiff, DIFF_CAP } from './review-brief.mjs';
import { eligible, whyOutside, withCauses } from './external-snapshot.mjs';

// ADR 0012 decisions 20 and 21: which paths an external review requires, what evidence of each the prompt carries, and
// when the review must stay internal because a required path cannot be given.
export const CODES = Object.freeze({
  REQUIRED_EXCLUDED: 'REQUIRED_EXCLUDED', REQUIRED_UNDELIVERABLE: 'REQUIRED_UNDELIVERABLE', CONTENT_CHANGED: 'CONTENT_CHANGED',
  FOREIGN_FINDINGS: 'FOREIGN_FINDINGS', UNCERTAIN: 'UNCERTAIN', DISCLOSURE_FINDING: 'DISCLOSURE_FINDING', DISCLOSURE_ERROR: 'DISCLOSURE_ERROR',
  PAYLOAD_OVER_LIMIT: 'PAYLOAD_OVER_LIMIT', EXPOSURE: 'EXPOSURE',
});
// One reason per code, its details joined, in the order the codes first arose.
export const reasonsOf = found => [...found.reduce((by, [code, detail]) => by.set(code, [...(by.get(code) ?? []), detail]), new Map())]
  .map(([code, details]) => ({ code, detail: details.join('; ') }));

const addedLines = diff => diff.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++ ')).length;

// A path's own diff names that path alone in its headers, or nothing when it is empty.
const ownDiff = item => { const names = patchPaths(item.diff); return names !== null && (item.diff.trim() === '' ? !names.length : names.length === 1 && names[0] === item.path); };

// The diff section from each eligible path's own diff; over the cap, the paths whose added lines it leaves out; `foreign`, the
// eligible paths whose diff names another path or a header the kit cannot parse.
export function diffSection(diffs, isEligible, resumed) {
  const eligibleDiffs = diffs.filter(item => isEligible(item.path)), foreign = eligibleDiffs.filter(item => !ownDiff(item)).map(item => item.path);
  if (foreign.length) return { foreign };
  const shown = eligibleDiffs.map(item => ({ path: item.path, diff: cutContext(item.diff) }));
  const whole = shown.map(item => item.diff).join('');
  if (fenced(whole, 'diff').length <= DIFF_CAP) return { text: [whole ? fenced(whole, 'diff') : 'No change of an eligible path.', ...resumed].join('\n\n'), omitted: [] };
  const { text, wholePaths } = cappedDiff({ whole, files: shown }, resumed);
  return { text, omitted: shown.filter(item => !wholePaths.includes(item.path) && addedLines(item.diff) > 0).map(item => item.path) };
}

// The paths a patch's file headers name, or null when a header is one the kit does not parse (quoted, or with a space).
export function patchPaths(patch) {
  const paths = new Set();
  let header = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const names = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
      if (!names) return null;
      paths.add(names[1]); paths.add(names[2]); header = true;
    } else if (line.startsWith('@@')) header = false;
    else if (header && /^(?:---|\+\+\+) /.test(line) && line.slice(4) !== '/dev/null') {
      const name = /^[ab]\/(\S+)$/.exec(line.slice(4));
      if (!name) return null;
      paths.add(name[1]);
    } else if (header && /^(?:rename|copy) (?:from|to) /.test(line)) {
      const name = /^(?:rename|copy) (?:from|to) (\S+)$/.exec(line);
      if (!name) return null;
      paths.add(name[1]);
    }
  }
  return [...paths];
}

// A link's content is its raw target, what readlink gives, not the file it points to; null when it is no longer a link.
export const linkDigest = (product, path) => { try { return bytesDigest(readlinkSync(join(product, path), { encoding: 'buffer' })); } catch { return null; } };

const DESCRIBED = { binary: 'a binary file: named, not shown', link: target => `a symbolic link to ${target}: named, its target is its content`, deleted: 'deleted by the ticket: nothing to show' };

// One required product path: its manifest entry and the prompt's evidence of it, or the reason it cannot be given.
function productEvidence({ snapshot, content, omitted, productRoot, mask }, path, reason) {
  const outside = whyOutside(snapshot, path);
  if (outside) return { refusal: [CODES.REQUIRED_EXCLUDED, `${mask(path)} is required but outside the snapshot: ${outside}`] };
  if (!Object.hasOwn(content, path)) return { refusal: [CODES.CONTENT_CHANGED, `${mask(path)} has no frozen content digest`] };
  const frozen = content[path], held = snapshot.files.find(item => item.path === path), changed = [CODES.CONTENT_CHANGED, `${mask(path)} changed since it was frozen`];
  const entry = (kind, evidence) => ({ path, source: 'product', reason, kind, frozenDigest: frozen, evidence });
  if (held?.link) {
    const target = frozen === null ? linkDigest(productRoot, path) : null;
    return target ? { entry: { ...entry('link', 'named'), frozenDigest: target }, named: `${path}: ${DESCRIBED.link(held.link)}` } : { refusal: changed };
  }
  if (!held) return frozen === null ? { entry: entry('deleted', 'named'), named: `${path}: ${DESCRIBED.deleted}` } : { refusal: changed };
  if (held.digest !== frozen) return { refusal: changed };
  const read = make => reading(`${path} cannot be read from the snapshot`, make), { kind } = read(() => readingOf(snapshot.dir, { content, links: {} }, path));
  if (kind === 'media' || kind === 'misnamed') return { refusal: [CODES.REQUIRED_UNDELIVERABLE, `${mask(path)} is required and cannot be given whole (${kind === 'media' ? 'an image, a PDF or a notebook' : 'named as media'})`] };
  if (kind === 'binary') return { entry: entry(kind, 'named'), named: `${path}: ${DESCRIBED.binary}` };
  if (kind === 'large' && !omitted.includes(path)) return { entry: entry(kind, 'diff'), named: `${path}: over 256 KB, judged from its diff above, which holds all its added lines` };
  // Text that is not valid UTF-8 would reach the prompt altered, so it is named like a binary file (decision 21: byte-exact).
  const bytes = read(() => readFileSync(join(snapshot.dir, path)));
  if (!Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) return { entry: entry('binary', 'named'), named: `${path}: ${DESCRIBED.binary}` };
  return { entry: entry(kind, 'whole'), whole: path };
}

// Every required path of the review, its manifest entry and its evidence; `refusals` when any cannot be given, each path
// written by `mask`.
export function evidenceOf(input, omitted, mask) {
  const { snapshot, content, tickets, adrs, earlierFindings = [], reviewer, productRoot } = input;
  const refusals = [], entries = [], whole = [], named = [], patches = [];
  const product = new Map();
  for (const [path, reason] of [...tickets.flatMap(ticket => ticket.flaggedFiles.map(item => [item, 'flagged'])), ...omitted.map(item => [item, 'diff-omits-added-lines'])])
    if (!product.has(path)) product.set(path, reason);
  for (const [path, reason] of product) {
    const found = productEvidence({ snapshot, content, omitted, productRoot, mask }, path, reason);
    if (found.refusal) { refusals.push(found.refusal); continue; }
    entries.push(found.entry);
    if (found.whole) whole.push(found.whole); else named.push(found.named);
  }
  for (const ticket of tickets.filter(item => item.resume?.patch !== undefined)) {
    const { patch, paths: frozen } = ticket.resume, path = `held/${ticket.id}.patch`, names = patchPaths(patch);
    if (!Array.isArray(frozen) || !frozen.length) { refusals.push([CODES.REQUIRED_UNDELIVERABLE, `${mask(path)} has no paths frozen with it`]); continue; }
    if (names === null) { refusals.push([CODES.UNCERTAIN, `${mask(path)} has a file header the kit cannot parse`]); continue; }
    // The paths Git applied when the batch froze the resume, besides the headers parsed: a traditional patch has no Git header.
    const outside = [...new Set([...frozen, ...names])].filter(name => !eligible(snapshot, name));
    if (outside.length) { refusals.push([CODES.REQUIRED_EXCLUDED, `${mask(path)} changes paths outside the snapshot: ${withCauses(snapshot, outside, mask)}`]); continue; }
    entries.push({ path, source: 'held-patch', reason: 'held-patch', kind: 'text', frozenDigest: bytesDigest(Buffer.from(patch)), evidence: 'whole' });
    patches.push({ path, text: patch });
  }
  for (const adr of adrs) entries.push({ path: adr.path, source: 'team', reason: 'adr', kind: 'text', frozenDigest: bytesDigest(Buffer.from(adr.text)), evidence: 'whole' });
  const foreign = earlierFindings.filter(finding => finding?.reviewer !== reviewer);
  if (foreign.length) refusals.push([CODES.FOREIGN_FINDINGS, `${foreign.length} earlier finding(s) are not ${reviewer}'s`]);
  const quoted = earlierFindings.filter(finding => typeof finding?.file === 'string' && !eligible(snapshot, finding.file));
  if (quoted.length) refusals.push([CODES.REQUIRED_EXCLUDED, `an earlier finding names paths outside the snapshot: ${withCauses(snapshot, quoted.map(finding => finding.file), mask)}`]);
  return { refusals, entries, whole, named, patches };
}
