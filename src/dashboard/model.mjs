// The dashboard snapshot: the only contract between collect.mjs (reads the
// instance) and render.mjs (writes HTML). Every value a reader could mistake
// for data is a Field, so "no source" is a state the renderer must show and
// can never be a sample value or a zero.
//
// Field<T> = { state, value: T | null, source: string | null, reason: string | null }
//   available       read as is from a record (source names the file and key)
//   derived         computed from records (source names the method)
//   counting        the record that settles it is not written yet
//   stale           sampled too long ago (quota only)
//   not-applicable  the field has no meaning here (e.g. a model for a kit step)
//   unavailable     no source exists today; reason says why
//
// Snapshot {
//   schemaVersion: 1, collectedAt: ISO, timezone: IANA name
//   project:  { name: Field<string>, slug: Field<string>, mode: Field<'router-worker'|'no Router/Worker team installed'> }
//   quota:    Field<{ accountId, sampledAt, windows: [{ key: '5h'|'7d', usedPercentage, resetsAt }] }>
//   milestone: Field<never>
//   history: [{ runId, folder, phase, openedAt, halt, haltProblem, tickets, passed, commits, tokens: Field<number>, status, unread }]   every batch, oldest first;
//     status is batchStatus (router-worker/batch-status.mjs) of the run, or { problem }; unread: why each record that cannot be read was left out;
//     haltProblem: why it is not known whether the engine stopped before its count;
//     openedAt, tickets, passed, commits are null when the record that holds them cannot be read, or the batch cannot be shown (contain.mjs)
//   instanceTokens: Field<number>        settled input+cache_creation over every batch, one per runId
//   firstScreen: FirstScreen          five figures over the archived business runs (first-screen.mjs)
//   reviewYield: { rows: YieldRow[], inParts: ReviewInParts[], problems: path[], concerns?: { runId, ticket, reviewer, finding }[] }   what each reviewer costs (review-yield.mjs); problems: records left out;
//                                          concerns: the AMBER concerns passed and not decided (amber-concerns.mjs)
//   attended: Field<{ afterBatch: boolean, entries: [{ number, title, ticket, status }] }>   lifecycle entries after the last BATCH block
//   todos:    Field<Todo[]>             open owner to-dos, oldest first (todo.mjs); with leftOut: string[] when items could not be read, why for each
//   escalations: Field<Todo[]>          open escalations as owner to-dos, oldest first (escalated.mjs)
//   batch:    Field<Batch>
//   sources:  [{ name, path, found }]     completeness, instance-relative paths
// }
// ReviewCall { reviewer, kind: 'batch'|'periodic'|'outside'|'scan', external: boolean, outcome,
//   tokens: number | null (not measured), findings: ('upheld'|'cleared'|'pending'|'not-recorded')[] (blocking ones), low: number }
// YieldRow {                             one per reviewer, kind and external
//   reviewer, kind, external
//   calls, notObtained, unmeasured: number
//   tokens: number | null               input+cache_creation of the measured calls; an external row, the provider's input+output
//   raised, low, pending: number        pending: no final answer recorded
//   upheld: number | null               null: the records do not say what became of the findings
//   perUpheld: number | null            null without tokens or an upheld finding
// }
// ReviewInParts { id, reviewer, parts, left, calls, failed, unmeasured: number, tokens: number | null }   the total of one periodic review made in parts;
//                                        left: parts with no outcome; failed: calls with no accepted report
// Batch {
//   runId, folder, phase: BATCH_PHASES, branch: Field<string>
//   openedAt, closedAt, archivedAt: Field<ISO>
//   delivery: Field<string>              the last state deliver recorded, with its ref
//   roundCurrent, roundCeiling, ticketTotal, acceptedCount: Field<number>
//   roundIsLowerBound: boolean           open batch with retries (worker runs can exceed rounds), or whose log cannot tell checkers apart
//   tokens: Field<number> (input+cache_creation, settled or running); outputTokens: Field<number> (engine meter, or the whole output the settlement judged)
//   outputIsLowerBound: boolean          the settlement could not read every agent's output whole
//   outputCeiling: Field<{ ceiling, stopLine }>   engine output meter limits
//   mainSession: Field<number>           the whole PM session, not this batch alone
//   unattributed: { guardian, reviews: Field<number> }
//   runElapsedMs, waitingMs: Field<number>
//   runSince, waitingSince: Field<ISO>   from when each still counts; no value once it has ended
//   halt: Field<{ reason, requiresAck }>; blockers: Field<string[]>; next: Field<string[]>
//   verification: Field<[{ command, exit, timedOut }]>   the kit's own run on the tree it commits
//   checkRuns: Field<[{ command, needed, seen }]>         checker runs the hook logged, whole batch
//   searches: Field<number>              approved searches of the batch's workers; unavailable where the log did not record them
//   guardian: Field<{ verdict, findings: string[] | null (not known) }>
//   activeTicketId: string | null, activeKind: 'running'|'last-executed'|null
//   kitRun: 'ranOnCommitted'|'ranBeforeCommit'|'ran'|'ranUnknown'   which tree the kit's own run is known to hold for
//   problems: { archive, outcome, commits, after, ret, reviews: string | undefined }   why each fact is not known (batch-facts.mjs)
//   latestProblem: string | undefined    why it is not known that no later batch ran
//   tickets: Ticket[], artifacts: Artifact[]
// }
// Ticket {
//   id, title, goal: Field<string>, acceptance: string[]
//   status: TicketStatus, pmPending: boolean, archivedWithoutCommit: boolean
//   attempt, attemptCeiling: Field<number>
//   tokens, authorizedTokens, outputTokens: Field<number>
//   rework: 'none'|'suggested'|'redispatched'
//   review: { estimate: Field<{ exec, check, rework }>, methods: Field<[{ duty, id | 'none' }]> | null (a batch of this kit), checkerCommands: Field<[{ command, exit }]>,
//             reviewers: Field<[{ name, verdict }]>, commits: sha[], commitProblem: string | undefined, allRuns: Field<{ tokens, runs }> }
//   nodes: [Node exec, Node check, Node commit], focusNode: 0|1|2
// }
// Node {
//   key: 'exec'|'check'|'commit', state: NodeState
//   wrapper, model: Field<string>, attempt: Field<number>
//   activity, detail: Field<string>, failures: string[], unproven: string[], files: Field<string[]>
//   event: { text, at: Field<ISO>, atKind: 'first-tool-call'|'record' }, elapsedMs: Field<number>
//   runningSince: Field<ISO>             from when a running step counts; no value for any other step
//   tokens, outputTokens: Field<number>, split: Field<{ input, output, cacheCreate, cacheRead, model }>
//   searches: Field<number>              approved searches of the step's calls; unavailable where the log did not record them
//   artifacts: Artifact[]
// }
// Artifact { name, path (instance-relative), href (file URL) | null, version: string | null, available }
// Todo {
//   id, kind: 'environment'|'security'|'password'|'other'|'decision', title, why, message?: string, askedAt: ISO, doneAt: null
//   a decision: decisions: [{ title, now, change, recommend: 'yes'|'no'|'wait'|'change', reason, source?, ifRejected?, files?, options? }], steps optional
//   an escalation: id 'E<its place among the escalations in the file>', kind 'escalation', askedAt: ISO | null, no doneAt; the owner lifts it, no PM command closes it;
//     note?: string, the PM's own words on it (escalation-notes.mjs)
//   blocks: [{ ticket, step: 'exec'|'check' } | { step: 'review'|'commit'|'delivery' } | { note }]   the first is what waits now
//   area?: 'project'|'environment'|'kit'   absent on most; the page then derives it (todo-view.mjs)
//   steps: [{ text, command?: string, expect?: string }]   absent on a decision given none
// }

export const FIELD_STATES = ['available', 'derived', 'counting', 'stale', 'not-applicable', 'unavailable']

export const BATCH_PHASES = ['open', 'returned', 'closed', 'committed', 'archived', 'unknown']

export const TICKET_STATUSES = ['committed', 'accepted', 'checking', 'running', 'ran', 'failed', 'unproven', 'blocked', 'held', 'skipped', 'queued', 'unrecorded', 'unreadable']

// tone drives colour; the label always carries the state in text as well.
export const NODE_STATES = {
  done: { tone: 'green', symbol: '✓' },
  running: { tone: 'blue', symbol: null },
  failed: { tone: 'red', symbol: '×' },
  unproven: { tone: 'red', symbol: '?' },
  blocked: { tone: 'red', symbol: '×' },
  stopped: { tone: 'grey', symbol: null },
  archived: { tone: 'grey', symbol: null },
  waiting: { tone: 'grey', symbol: null },
  returned: { tone: 'grey', symbol: null },
  pending: { tone: 'grey', symbol: null },
  skipped: { tone: 'grey', symbol: null },
  notRun: { tone: 'grey', symbol: null },
  unreadable: { tone: 'grey', symbol: null },
}

const make = (state, value, source, reason) => ({ state, value, source, reason })

// A field its record does not hold, or a sum over one, is no value.
const recorded = (state, value, source) => (value === undefined || Number.isNaN(value) ? make('unavailable', null, source, `not recorded: ${source}`) : make(state, value, source, null))
export const available = (value, source) => recorded('available', value, source)
export const derived = (value, source) => recorded('derived', value, source)
export const isTime = value => typeof value === 'string' && !Number.isNaN(Date.parse(value))
// A time read from a file. Formatting one that is no time throws, so it is unavailable, and `source` names its file.
export const timeOf = (value, source) => (value === undefined || isTime(value) ? available(value, source) : unavailable(`${source} is not a time`, source))
export const counting = (source, reason) => make('counting', null, source, reason)
export const stale = (value, source, reason) => make('stale', value, source, reason)
export const notApplicable = reason => make('not-applicable', null, null, reason)
export const unavailable = (reason, source = null) => make('unavailable', null, source, reason)

// A transcript figure of a batch that is no longer open but not settled either.
export const UNSETTLED = '(not settled yet, approx.)'

export const hasValue = field => field.value !== null && field.value !== undefined

// How many entries the lists of `sources` hold. While a list or an item of it cannot be read that is a lower bound, never "nothing": 2+ or ?.
export function openCount(sources) {
  const n = sources.reduce((sum, source) => sum + (source.value?.length ?? 0), 0), partial = sources.some(source => !source.value || source.leftOut?.length)
  return { empty: !n && !partial, label: partial && !n ? '?' : `${new Intl.NumberFormat('en-US').format(n)}${partial ? '+' : ''}` }
}

const MAX_REASONS = 5
export const listedReasons = reasons => (reasons.length > MAX_REASONS ? [...reasons.slice(0, MAX_REASONS), `and ${reasons.length - MAX_REASONS} more`] : reasons)
