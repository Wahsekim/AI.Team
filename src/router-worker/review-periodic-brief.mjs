import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { git, gitRun } from './lease.mjs';
import { ARCHIVE, plain } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { contentOf } from './product-state.mjs';
import { linksOf, readingOf } from './read-coverage.mjs';
import { need, readJSON } from './review-periodic-records.mjs';
import { fenced, lines, REPORT, OPEN_RULE, toOpen, bounded, cutContext, overCap, keptText, DIFF_CAP } from './review-brief.mjs';

// The text of the brief of a review between batches, and what Git gives for it; `kind` is an entry of KINDS in review-periodic.mjs.
export const heading = (kind, reviewer, id, attempt) => `# ${kind.title}: ${reviewer}, ${kind.unit} ${id}, attempt ${attempt}`;

// One ticket as the brief shows it.
function ticketSection(kind, product, item) {
  const outside = kind.name === 'outside';
  return [`### ${item.id}: ${plain(item.title)}`,
    ...(item.runs.length ? [`Committed as ${item.shas.join(', ')} (run ${item.runs.join(', ')})`, `Goal: ${plain(item.goal)}`, 'Acceptance:', lines(item.acceptance.map(plain))]
      : [`Committed as ${item.shas.join(', ')}, outside the kit: no ticket states its goal or acceptance; judge the change by the rules`]),
    ...(outside ? [`Review: required (${item.because.length ? item.because.map(entry => `${entry.trigger ?? `declared ${plain(entry.declared)}`} on ${plain(entry.path)}`).join(', ') : 'no archived batch has frozen the review list yet, so every commit goes to each reviewer asked'})`] : []),
    `Files to open with your Read tool, every one, as they stand now, and to report in filesRead. ${OPEN_RULE}:`, toOpen(product, item, 'deleted since'),
    ...(outside ? [`Changed paths of the commit: ${item.changedPaths.join(', ')}`] : [])].join('\n');
}

export function render({ kind, reviewer, id, attempt, interval, tickets, diff, product, rules, adrs, protocol, reading, retryReason, part }) {
  const outside = kind.name === 'outside', ticketText = tickets.map(item => ticketSection(kind, product, item)).join('\n\n');
  return bounded([heading(kind, reviewer, id, attempt),
    outside ? `You review as ${reviewer} commits made on the product outside the kit's batches: no ticket froze them and no batch review read them. Each commit's diff is below, after the commits; this brief holds no verification output. The diff shows what a commit changed; the rules are judged on the files as they stand now, so open every file listed. You write nothing in the product and run no shell command. Follow the protocol.`
      : `You review as ${reviewer} what the team committed since your last periodic review (one every ${interval} committed tickets), less what a triggered review of yours passed. ${part ? `The review is over one call's room and made in parts: you read part ${part.number} of ${part.of}${part.of > 1 ? ', and each other part is read apart' : ', which is all of it'}. ` : ''}This brief holds no diff and no verification output: open the files. You write nothing in the product and run no shell command. Follow the protocol.`,
    ...(retryReason ? ['## Why you are dispatched again', `Your earlier attempt was refused by the kit: ${retryReason}. This attempt is the last one.`] : []),
    '## Protocol', protocol.trim(), "## Your wrapper's reading list", reading, outside ? '## Commits made outside the kit' : '## Committed tickets', ticketText, ...(outside ? ['## Diff of each commit, against its first parent', diff] : []),
    '## Rules to check, for each ticket: pass, fail or not-checked, with file and line', lines(rules.map(rule => `${rule.id}: ${rule.text}`)),
    '## ADRs to check the change against', adrs.length ? lines(adrs) : 'None listed.',
    '## Report', 'Return your report as JSON in this shape; return it as the last fenced json block of your final message.',
    fenced(JSON.stringify(REPORT(reviewer, '<the briefDigest below>'), null, 2), 'json')]);
}

// A merge is diffed against its first parent on its own paths (--cc) only: the commits it merges are read apart.
export function patchesOf(product, commits) {
  const failed = sha => `The diff of the commit ${sha.slice(0, 8)} could not be made, so no brief was; run the command again`;
  const patch = ({ sha, parents }, renames, paths) => {
    const run = gitRun(product, ['--literal-pathspecs', 'diff-tree', '--root', '--no-commit-id', '-r', '-p', '--no-color', '--no-ext-diff', '--no-textconv', renames, ...parents.slice(0, 1), sha, ...(paths.length ? ['--', ...paths] : [])]);
    need(run.status === 0 && !run.error, failed(sha));
    return cutContext(run.stdout);
  };
  const read = commits.map(commit => { const listed = git(product, 'rev-list', '--parents', '-n', '1', commit.sha); need(listed, failed(commit.sha)); return { ...commit, parents: listed.trim().split(' ').slice(1) }; });
  const whole = read.map(commit => commit.parents.length > 1 ? `${commit.id}, a merge: shown against its first parent, on the paths it leaves unlike every parent\n${fenced(patch(commit, '-M', commit.paths), 'diff')}`
    : `${commit.id}\n${fenced(patch(commit, '-M', []), 'diff')}`).join('\n\n');
  return whole.length <= DIFF_CAP ? whole : overCap({ whole, files: read.flatMap(commit => commit.paths.map(path => ({ path: `${commit.id} ${path}`, diff: patch(commit, '--no-renames', [path]) }))) }, []);
}

export function filesOf(product, sha) {
  const names = git(product, 'diff-tree', '--root', '--cc', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', sha);
  need(names !== null, `Git could not list the files of ${sha}; no outcome was recorded. Run the command again`);
  return names.split('\0').filter(Boolean);
}

// What the batch that committed a ticket froze of it; a commit made outside the kit has its subject only.
function statedOf(instance, product, { ticket: id, sha, runId }) {
  const frozen = runId ? readJSON(join(instance, ARCHIVE, runId, 'batch.json')) : null, ticket = intact(frozen, 'batch-open') ? frozen.tickets.find(item => item.id === id) : null;
  const title = runId ? ticket?.title ?? '(the batch record cannot be read)' : (git(product, 'log', '-1', '--format=%s', sha) ?? '').trim().slice(0, 200) || '(no subject)';
  return { title, goal: ticket?.goal ?? '', acceptance: ticket?.acceptance ?? [] };
}
// One entry per ticket id; a ticket committed in two batches is read once, with both commits.
export function ticketsOf({ instance, product, reviewer, scope, changedOf, triggers = [] }) {
  const byTicket = new Map();
  for (const entry of scope) {
    const changedPaths = changedOf(entry.sha);
    need(changedPaths.length, `The commit ${entry.sha.slice(0, 8)} of ticket ${plain(entry.ticket)} cannot be read in the product repository`);
    const unsafe = changedPaths.filter(path => plain(path) !== path);
    need(!unsafe.length, `${entry.runId ? 'Ticket' : 'Commit'} ${plain(entry.ticket)} changed ${unsafe.slice(0, 5).map(path => JSON.stringify(path)).join(', ')}, a path holding a control character; it cannot be put in a brief`);
    const item = byTicket.get(entry.ticket) ?? { id: entry.ticket, ...statedOf(instance, product, entry), runs: [], shas: [], changedPaths: [] };
    byTicket.set(entry.ticket, { ...item, runs: entry.runId ? [...item.runs, entry.runId] : item.runs, shas: [...item.shas, entry.sha], changedPaths: [...new Set([...item.changedPaths, ...changedPaths])] });
  }
  return [...byTicket.values()].map(item => ({ ...item, because: triggers.filter(entry => item.shas.includes(entry.sha)).flatMap(entry => entry.because.filter(cause => cause.reviewer === reviewer)) }));
}
// The ticket with its paths as they stand now: what the reviewer opens and what the judging compares.
export const pinned = (product, item, readCoverage) => ({ ...item, flaggedFiles: readCoverage ? item.changedPaths : [], content: contentOf(product, item.changedPaths), links: linksOf(product, item.changedPaths) });
// What the planner measures a review by, of which `asked` is what render takes for one brief: the files each ticket has to open,
// the bytes of that brief as it is written, and those of the brief of a part, the first dispatch of a plan.
export function materialOf(asked) {
  const bytesOf = given => { const body = given.kind.render(given); return Buffer.byteLength(keptText(body, digest(body))); };
  return { tickets: asked.tickets.map(item => ({ id: item.id, files: item.flaggedFiles.map(path => readingOf(asked.product, item, path)) })), briefBytes: bytesOf(asked),
    partBytes: (tickets, part) => bytesOf({ ...asked, attempt: asked.attempt + part.number - 1, retryReason: null, part, tickets: asked.tickets.filter(item => tickets.some(ticket => ticket.id === item.id)) }) };
}
// The tickets of a sealed part, whose paths the plan holds: a commit no branch reaches any more keeps its own.
export const sealedTickets = (instance, product, part) => part.scope.map(({ ticket, runs, shas, changedPaths }) => pinned(product, { id: ticket, ...statedOf(instance, product, { ticket, sha: shas[0], runId: runs[0] ?? null }), runs, shas, changedPaths, because: [] }, true));
