// What a worker, a checker or the Guardian returned, as the page can state it. Pure.
// The engine keeps a malformed report as the agent gave it, so any part may be of any type.
const UNKNOWN = 'unknown'
const said = value => (Array.isArray(value) ? value.map(said).join(',') : value === undefined || typeof value === 'object' ? '' : String(value))
const saidOr = value => said(value) || UNKNOWN
const listed = (value, item) => (value === undefined || value === null ? undefined : (Array.isArray(value) ? value : [value]).map(item))

export const verdictSaid = guardian => saidOr(guardian.verdict)
export const workerSaid = worker => worker && { outcome: said(worker.outcome), notes: said(worker.notes), filesTouched: listed(worker.filesTouched, said) }
export const verifierSaid = verifier => verifier && {
  summary: said(verifier.summary), failures: listed(verifier.failures, saidOr), clauses: verifier.clauses,
  commandsRun: listed(verifier.commandsRun, run => ({ command: saidOr(run?.command), exitCode: Number.isFinite(run?.exitCode) ? run.exitCode : saidOr(run?.exitCode) })),
}
