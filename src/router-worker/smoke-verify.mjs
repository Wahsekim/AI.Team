import { readFileSync, readdirSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { gitRun } from './lease.mjs';
import { ARCHIVE, RUN_ID } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { launchedAs, checkerCalled } from './run-args.mjs';
import { headingOf, briefFileOf, finalOf, projectsOf } from './review-judge.mjs';
import { linksOf } from './ticket-files.mjs';
import { archivedBatches, SMOKE_ID } from './smoke-plan.mjs';
import { SMOKE_DIR, VERSION, COMMIT } from './smoke-evidence.mjs';
import { monitoringOf, MEANING } from './monitoring.mjs';
import { RULE_FILES, lackingRules } from './worker-rules.mjs';
import { routedSetting } from './external-setting.mjs';
import { NO_USAGE, USAGE_COUNTS, UNAVAILABLE, launchesOf } from './external-call-shapes.mjs';

// Judges an archived smoke batch from its records and the reviewers' transcripts, and writes smoke/<run id>.json. The
// evidence it returns is built only from values whose shape is checked here, so it can go into the public kit.
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const readText = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const entriesOf = text => text.split('\n').filter(Boolean).flatMap(line => { try { const entry = JSON.parse(line); return entry && typeof entry === 'object' ? [entry] : []; } catch { return []; } });
const textOf = content => typeof content === 'string' ? content : Array.isArray(content) ? content.filter(block => block?.type === 'text').map(block => block.text).join('\n') : '';
const REVIEWER = /^[a-z]{1,20}$/, CARRIAGE = ['file-read', 'inline', 'unknown'], SOURCE = ['SubagentHandback', 'text', 'none'];
const count = value => Number.isSafeInteger(value) ? value : null;
// A recorded stream still begins with the bytes it was judged from.
const heldIntact = ({ file, bytes, digest: judged }) => { try { return bytesDigest(readFileSync(file).subarray(0, bytes)) === judged; } catch { return false; } };
const versionsOf = text => [...new Set(entriesOf(text).map(entry => entry.version).filter(version => typeof version === 'string' && VERSION.test(version)))];

// How a reviewer's transcript carried its brief and returned its report, and the runtime version it records.
export function observe(text, { heading, briefFile }) {
  const entries = entriesOf(text), prompt = textOf(entries.find(entry => entry.type === 'user')?.message?.content);
  const ok = new Set(entries.filter(entry => entry.type === 'user' && Array.isArray(entry.message?.content)).flatMap(entry => entry.message.content.filter(block => block?.type === 'tool_result' && block.is_error !== true).map(block => block.tool_use_id)));
  const assistant = entries.filter(entry => entry.type === 'assistant' && Array.isArray(entry.message?.content)), blocks = assistant.flatMap(entry => entry.message.content);
  const readBrief = blocks.some(block => block?.type === 'tool_use' && block.name === 'Read' && block.input?.file_path === briefFile && ok.has(block.id));
  const lastId = assistant.at(-1)?.message.id, final = assistant.filter(entry => lastId !== undefined && entry.message.id === lastId).flatMap(entry => entry.message.content);
  const versions = versionsOf(text);
  return { briefCarriage: readBrief ? 'file-read' : prompt.split('\n').includes(heading) ? 'inline' : 'unknown',
    reportSource: final.some(block => block?.type === 'tool_use' && block.name === 'SubagentHandback') ? 'SubagentHandback' : final.some(block => block?.type === 'text' && block.text?.trim()) ? 'text' : 'none', versions };
}

// ADR 0012 decisions 17 to 23 for a review the external reviewer answered: the current claim of its brief, external with a
// sealed manifest; its first call answered; the streams its verdict was judged from intact; that call's usage recorded.
function externalProblem(external, reviewer, final, streamIntact) {
  const claim = external?.claims?.[`${reviewer}-${final.briefAttempt}`]?.at(-1), result = external?.calls?.[`${reviewer}-${final.briefAttempt}-first`]?.result;
  if (claim?.route !== 'external') return 'the current claim of its brief is not external';
  if (!claim.manifest) return 'its external claim has no sealed manifest';
  if (result?.outcome !== 'answered') return `its first call was not answered (${result?.outcome ?? 'no result'})`;
  if (!streamIntact) return 'the stream its verdict was judged from changed or cannot be read';
  const second = secondProblem(external, reviewer, final);
  if (second) return second;
  const usage = result.usage, counts = USAGE_COUNTS.map(name => usage?.[name]);
  if (usage?.unit !== NO_USAGE.unit || !counts.every(value => count(value) !== null || value === UNAVAILABLE) || counts.every(value => value === UNAVAILABLE)) return 'its first call recorded no usage';
  return null;
}
// A second answer is judged from the stream, judged length and digest its recorded second call names.
function secondProblem(external, reviewer, final) {
  const transcript = final.answerTranscript, result = external?.calls?.[`${reviewer}-${final.briefAttempt}-second`]?.result;
  if (final.finalizes === 'second-answer') {
    if (!transcript) return 'its second answer names no stream';
    if (result?.outcome !== 'answered' || transcript.file !== result.files?.stream || transcript.bytes !== result.streamed?.bytes || transcript.digest !== result.streamed?.digest) return 'the stream of its second answer is not the one its recorded second call names';
  }
  return transcript && !heldIntact(transcript) ? 'the stream of its second answer changed or cannot be read' : null;
}
// Each brief of `reviewer` whose current claim is not external, as a reason.
const fallbacksOf = (external, reviewer) => Object.entries(external?.claims ?? {}).filter(([key]) => key.startsWith(`${reviewer}-`)).map(([, list]) => list.at(-1))
  .filter(claim => claim?.route !== 'external').map(claim => `${claim?.reason?.code ?? 'no reason'} (${claim?.reason?.row ?? 'no row'})`);
// A reviewer's external usage over its calls, in the provider's unit; a sum is unavailable when any part is.
function externalTokens(external, reviewer) {
  const usages = Object.entries(external?.calls ?? {}).filter(([key]) => key.startsWith(`${reviewer}-`)).flatMap(([, call]) => launchesOf(call)).map(call => call?.result?.usage);
  const sum = name => usages.every(usage => count(usage?.[name]) !== null) ? usages.reduce((total, usage) => total + usage[name], 0) : UNAVAILABLE;
  return { unit: NO_USAGE.unit, input: sum('input'), output: sum('output') };
}
// How the latest brief of `reviewer` names the ticket (an elective review binds like a required one), and why its accepted
// verdict `final` does not answer that brief.
function briefedAs(kept, runId, reviewer, ticketId, final) {
  const brief = Array.isArray(kept?.entries) ? kept.entries.at(-1) : null;
  if (!intact(brief, 'review-brief') || brief.runId !== runId || brief.reviewer !== reviewer) return null;
  const named = brief.tickets.find(item => item.id === ticketId);
  if (!named) return null;
  const stale = !final || (final.briefAttempt === brief.attempt && final.briefDigest === brief.briefDigest) ? null
    : `its accepted verdict answers brief ${final.briefAttempt} ${final.briefAttempt === brief.attempt ? 'with another digest' : `and the latest is brief ${brief.attempt}`}`;
  return { how: named.elective ? 'elective' : 'required', stale };
}
// The runtime versions the engine's settled worker and checker transcripts record, where Claude Code keeps an engine run's
// agents: <projects>/<project>/<session>/subagents/workflows/<run>/agent-<id>.jsonl.
const dirsIn = dir => { try { return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(dir, entry.name)); } catch { return []; } };
function workerVersions(settlement, projectsRoot) {
  const ids = (settlement?.calls ?? []).filter(call => ['exec', 'check'].includes(call.duty) && /^[A-Za-z0-9_-]+$/.test(call.agentId ?? '')).map(call => call.agentId);
  if (!ids.length) return [];
  const runs = dirsIn(projectsRoot).flatMap(dirsIn).flatMap(session => dirsIn(join(session, 'subagents', 'workflows')));
  return ids.flatMap(id => runs.map(run => readText(join(run, `agent-${id}.jsonl`))).filter(text => text !== null).flatMap(versionsOf));
}

// A smoke batch holds exactly one ticket, a SMOKE-<n> one.
export const isSmoke = record => Array.isArray(record?.tickets) && record.tickets.length === 1 && SMOKE_ID.test(record.tickets[0]?.id ?? '');
function smokeArchive(instance, runId) {
  if (runId !== undefined) return RUN_ID.test(runId) ? { id: runId, record: readJSON(join(instance, ARCHIVE, runId, 'batch.json')) } : null;
  return archivedBatches(instance).filter(({ record }) => isSmoke(record)).at(-1) ?? null;
}
const refuse = reason => ({ errors: [{ code: 'SMOKE_REFUSED', reason }] });

export function verifySmoke({ instance, runId, projectsRoot = projectsOf() }) {
  const found = smokeArchive(instance, runId);
  if (!found?.record) return refuse(runId === undefined ? 'No archived batch has a SMOKE- ticket; plan and run one with rw-smoke.mjs plan --instance <instance-root>' : 'No archived batch of that run id');
  if (!intact(found.record, 'batch-open') || found.record.runId !== found.id || !RUN_ID.test(found.record.runId)) return refuse(`The batch record of ${found.id} is not intact or names another run; nothing was written. Run a new smoke with rw-smoke.mjs plan --instance <instance-root>`);
  if (!isSmoke(found.record)) return refuse(`Batch ${found.id} is not a smoke: a smoke holds exactly one SMOKE-<n> ticket, and it holds ${(found.record.tickets ?? []).length} (${(found.record.tickets ?? []).map(entry => entry?.id).join(', ')}). Plan one with rw-smoke.mjs plan --instance <instance-root>`);
  const folder = join(instance, ARCHIVE, found.id), at = name => readJSON(join(folder, name));
  const batch = found.record, after = at('after.json'), result = at('return.json'), commit = at('commit.json'), settlement = at('settlement.json'), kept = at('reviews.json');
  const [ticket] = batch.tickets, closed = after?.tickets?.find(entry => entry.id === ticket.id) ?? {}, outcome = (Array.isArray(result?.results) ? result.results : []).find(entry => entry?.ticket === ticket.id) ?? {}, product = batch.productRoot;
  const checks = [], check = (name, pass, reason) => checks.push({ name, pass: Boolean(pass), reason });
  // The kit the batch ran on, sealed by before: verifying after an upgrade must not credit the new kit.
  const kitCommit = batch.kit?.commit;
  check('kit-commit', COMMIT.test(kitCommit ?? ''), COMMIT.test(kitCommit ?? '') ? `the batch opened on kit ${kitCommit.slice(0, 7)}`
    : batch.kit === undefined ? 'the batch record seals no kit commit: an earlier kit opened it; run a new smoke' : 'the kit was not pinned when the batch opened (kit.lock, or a versioned kit/); pin it and run a new smoke');

  const script = (() => { try { return readFileSync(join(folder, 'launch.js')); } catch { return null; } })();
  check('launch-script', script && batch.launch && bytesDigest(script) === batch.launch.digest && launchedAs(script, batch.args, batch.runRecord?.engineDigest),
    script ? 'the archived launch script is the pinned engine with the frozen arguments' : 'no launch script was archived with the batch');
  check('after-accepted', intact(batch, 'batch-open') && intact(after, 'batch-closed') && after.batchDigest === batch.digest && result && digest(result) === after.returnDigest && after.account?.status === 'accounted',
    `after ${after?.stage ?? 'missing'}, return ${result && digest(result) === after?.returnDigest ? 'kept intact' : 'missing or changed'}, account ${after?.account?.status ?? 'none'}`);
  // The rules each duty was given, once per batch in the frozen arguments, judged by the digests before recorded: the team's files now may differ.
  const rules = batch.workerRules ?? {}, carried = { exec: batch.args?.workerRules?.exec, check: batch.args?.workerRules?.check, guard: batch.args?.guardRules };
  const recorded = Object.keys(RULE_FILES).every(name => rules[name] && [RULE_FILES[name], `kit/${RULE_FILES[name]}`].includes(rules[name].path));
  const lacking = recorded ? Object.entries(carried).flatMap(([duty, section]) => lackingRules(section, duty, rules).map(name => `${duty}: ${rules[name]?.path ?? name}`)) : [];
  check('worker-rules', recorded && !lacking.length, !recorded ? 'the batch record names no rules files: an earlier kit opened it; run a new smoke' : lacking.length ? `the frozen rules lack ${lacking.join(', ')}` : 'the frozen arguments hold each duty\'s rules files, in order, as before read them');
  const monitoring = monitoringOf(instance, batch.runId).status;
  check('monitoring-attested', monitoring !== 'missing', `${monitoring}: ${MEANING[monitoring]}${monitoring === 'missing' ? '; run reconcile-run.mjs on the return with --monitoring' : ''}`);
  check('ticket-passed', closed.status === 'passed', `${ticket.id ?? 'the ticket'} ${closed.status ?? 'not closed'}`);
  check('checker-dispatched', checkerCalled(outcome) === true, `verifierDispatched ${String(outcome.verifierDispatched)}`);
  check('guardian-verdict', result?.guardian?.verdict === 'clean', `the Guardian returned ${result?.guardian?.verdict ?? 'no verdict'}`);
  const verification = after?.verification ?? {};
  check('verification-settled', verification.ran === true && verification.failed === false && Array.isArray(verification.changed) && !verification.changed.length && commit?.verification?.committedTree === 'verified',
    `after ran the commands: ${verification.ran === true}, failed: ${verification.failed}, changed: ${verification.changed?.length ?? 'unknown'}; committed tree ${commit?.verification?.committedTree ?? 'none'}`);
  // The note's link, read from the commit: the document check judged a note that has one.
  const sha = commit?.commits?.[0]?.sha, note = (closed.changedPaths ?? []).find(path => /\.md$/i.test(path));
  const shown = sha && note ? gitRun(product, ['show', `${sha}:${note}`]) : null, links = shown?.status === 0 ? linksOf(shown.stdout).filter(link => !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(link)) : [];
  const resolves = links.filter(link => gitRun(product, ['cat-file', '-e', `${sha}:${join(note, '..', link.replace(/[?#].*$/, ''))}`]).status === 0);
  const filesFailed = (after?.findings ?? []).some(finding => finding.code === 'TICKET_FILES_FAILED');
  check('document-check', note && !filesFailed && resolves.length > 0, !note ? 'the ticket changed no Markdown file' : filesFailed ? 'after found TICKET_FILES_FAILED' : resolves.length ? `the committed note links to ${resolves.length} path(s) the commit holds` : 'the committed note holds no relative link that resolves');
  const reviewers = Array.isArray(batch.review?.reviewers) ? batch.review.reviewers : [];
  const verdicts = Array.isArray(kept?.entries) && kept.runId === batch.runId ? kept.entries.filter(entry => intact(entry, 'review-verdict') && entry.runId === batch.runId) : [];
  const acceptedOf = reviewer => { const final = finalOf(verdicts, reviewer); return final?.outcome === 'accepted' ? final : null; };
  const briefed = reviewers.map(name => [name, briefedAs(at(`review-${name}.json`), batch.runId, name, ticket.id, acceptedOf(name))]);
  check('reviewers-required', briefed.length > 0 && briefed.every(([, brief]) => brief && !brief.stale), briefed.map(([name, brief]) => `${name} ${brief ? `${brief.how}${brief.stale ? `, but ${brief.stale}` : ''}` : 'not briefed'}`).join(', ') || 'the batch names no reviewer');
  const observations = {}, archived = at('external.json'), external = archived?.runId === batch.runId ? archived : null, routed = routedSetting(batch.externalReviewer)?.roles ?? [], answeredOutside = new Set();
  for (const reviewer of reviewers) {
    const final = acceptedOf(reviewer);
    check(`review-${reviewer}`, final?.tickets?.find(entry => entry.id === ticket.id)?.verdict === 'passed', final ? `accepted, ticket ${final.tickets.find(entry => entry.id === ticket.id)?.verdict ?? 'not judged'}` : `no accepted verdict (${verdicts.filter(entry => entry.reviewer === reviewer).map(entry => entry.outcome).join(', ') || 'none'})`);
    const text = final?.transcript?.file ? readText(final.transcript.file) : null, intactText = text !== null && bytesDigest(final.transcript.bytes ? Buffer.from(text).subarray(0, final.transcript.bytes) : text) === final.transcript.digest;
    check(`transcript-${reviewer}`, intactText, !final ? 'no accepted verdict names a transcript' : text === null ? `${final.transcript.file} cannot be read` : intactText ? 'the transcript the verdict was judged from is intact' : 'the transcript changed since it was judged');
    // The provider is named on the verdict a finalization finalizes.
    const provider = final ? verdicts.find(entry => entry.reviewer === reviewer && entry.attempt === final.attempt && !entry.finalizes)?.provider : undefined;
    if (provider) {
      answeredOutside.add(reviewer);
      const problem = externalProblem(external, reviewer, final, intactText);
      check(`external-${reviewer}`, !problem, problem ?? `answered by ${provider} under an external claim with a sealed manifest; stream intact; usage recorded`);
    }
    if (routed.includes(reviewer)) {
      const back = fallbacksOf(external, reviewer), claimed = Object.keys(external?.claims ?? {}).some(key => key.startsWith(`${reviewer}-`));
      const finalClaimed = final && external?.claims?.[`${reviewer}-${final.briefAttempt}`]?.length > 0;
      check(`routed-${reviewer}`, claimed && !back.length && provider && finalClaimed, !claimed ? 'no brief of it was claimed' : back.length ? `fell back to the internal reviewer: ${back.join(', ')}`
        : !provider ? 'its final verdict names no provider' : !finalClaimed ? `its final verdict's brief ${final.briefAttempt} has no claim` : 'every brief went to the external reviewer');
    }
    if (intactText && provider) observations[reviewer] = { transcript: final.transcript.file, provider, cliVersion: external?.calls?.[`${reviewer}-${final.briefAttempt}-first`]?.executable?.version };
    else if (intactText) observations[reviewer] = { transcript: final.transcript.file, ...observe(text, { heading: headingOf(reviewer, batch.runId, final.briefAttempt), briefFile: briefFileOf(instance, batch.runId, reviewer, final.briefAttempt) }) };
  }
  const none = list => Array.isArray(list) && !list.length, chained = commit?.runId === batch.runId && commit.batchDigest === batch.digest && after && commit.afterDigest === after.digest;
  check('one-commit', intact(commit, 'batch-committed') && chained && commit.commits?.length === 1 && commit.commits[0].ticket === ticket.id && none(commit.held) && none(commit.left) && none(commit.escalations)
    && COMMIT.test(sha ?? '') && gitRun(product, ['cat-file', '-e', `${sha}^{commit}`]).status === 0,
    `${commit?.commits?.length ?? 'no'} commit(s)${sha ? `, ${sha.slice(0, 8)}` : ''}; ${commit ? `chained to the batch and after: ${Boolean(chained)}; held ${commit.held?.length ?? '?'}, left ${commit.left?.length ?? '?'}, escalations ${commit.escalations?.length ?? '?'}` : 'no commit record'}`);
  check('settled-metered', intact(settlement, 'batch-settled') && settlement.runId === batch.runId && Array.isArray(settlement.findings) && !settlement.findings.length,
    settlement?.stage === 'batch-not-metered' ? 'marked not metered' : settlement ? `settled ${settlement.status}, findings: ${(settlement.findings ?? []).map(finding => finding.code).join(', ') || 'none'}` : 'not settled');

  const perDuty = Object.fromEntries(['exec', 'check', 'guard'].map(duty => [duty, (settlement?.calls ?? []).filter(call => call.duty === duty).reduce((total, call) => total + (count(call.tokens) ?? 0), 0)]));
  const reviewerTokens = Object.fromEntries(reviewers.filter(name => REVIEWER.test(name) && !answeredOutside.has(name)).map(name => [name, (settlement?.reviews ?? []).filter(entry => entry.reviewer === name).reduce((total, entry) => total + (count(entry.spentTokens) ?? 0), 0)]));
  // With every reviewer external, no reviewer transcript names the Claude Code the batch ran on.
  const allOutside = reviewers.length > 0 && reviewers.every(name => answeredOutside.has(name));
  const versions = [...new Set([...Object.values(observations).flatMap(entry => entry.versions ?? []), ...(allOutside ? workerVersions(settlement, projectsRoot) : [])])].sort();
  const seconds = Math.round((Date.parse(settlement?.settledAt) - Date.parse(batch.openedAt)) / 1000), passed = checks.every(entry => entry.pass);
  const evidence = { schemaVersion: 1, kitCommit: COMMIT.test(kitCommit ?? '') ? kitCommit : 'unknown', engineDigest: /^sha256:[a-f0-9]{64}$/.test(batch.runRecord?.engineDigest ?? '') ? batch.runRecord.engineDigest : 'unknown',
    runtimeVersion: versions.length === 1 ? versions[0] : 'unknown', date: /^\d{4}-\d{2}-\d{2}/.test(settlement?.settledAt ?? '') ? settlement.settledAt.slice(0, 10) : new Date().toISOString().slice(0, 10), passed,
    checks: checks.map(({ name, pass }) => ({ name: name.replace(/[^a-z-]/g, '?'), pass })),
    observations: Object.fromEntries(Object.entries(observations).filter(([name]) => REVIEWER.test(name)).map(([name, entry]) => [name, entry.provider
      ? { provider: REVIEWER.test(entry.provider) ? entry.provider : 'unknown', cliVersion: VERSION.test(entry.cliVersion ?? '') ? entry.cliVersion : 'unknown' }
      : { briefCarriage: CARRIAGE.includes(entry.briefCarriage) ? entry.briefCarriage : 'unknown', reportSource: SOURCE.includes(entry.reportSource) ? entry.reportSource : 'none' }])),
    tokens: { perDuty, reviewers: reviewerTokens, ...(answeredOutside.size ? { external: Object.fromEntries([...answeredOutside].filter(name => REVIEWER.test(name)).map(name => [name, externalTokens(external, name)])) } : {}), mainSession: count(settlement?.mainSessionTokens) }, wallClockSeconds: Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : null };
  const sizes = { files: Object.fromEntries(Object.keys(RULE_FILES).map(name => [name, count(rules[name]?.bytes)])),
    sections: Object.fromEntries(Object.entries(carried).map(([duty, section]) => [duty, typeof section === 'string' ? Buffer.byteLength(section) : null])) };
  const record = { schemaVersion: 1, runId: batch.runId, verifiedAt: new Date().toISOString(), passed, checks, observations, runtimeVersions: versions, workerRules: sizes, evidence };
  const dir = join(instance, SMOKE_DIR), file = join(dir, `${batch.runId}.json`);
  mkdirSync(dir, { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(record, null, 2) + '\n'); renameSync(`${file}.tmp`, file);
  return { record, file, evidence };
}
