// The fields the dashboard reads of each record the kit writes, with their types. Pure.
// A check throws an error whose message says what is missing or wrong, and where: "no title in ticket 2".

const scalar = (said, fits) => (value, name, where) => {
  if (value === undefined) throw new Error(`no ${name}${where}`)
  if (!fits(value)) throw new Error(`${name}${where} is not ${said}`)
}
const text = scalar('text', value => typeof value === 'string')
const number = scalar('a number', Number.isFinite)
const time = scalar('a time', value => typeof value === 'string' && !Number.isNaN(Date.parse(value)))
const maybe = check => (value, name, where) => { if (value !== undefined && value !== null) check(value, name, where) }
const nullable = check => (value, name, where) => { if (value !== null) check(value, name, where) }
const list = (item, check) => (value, name, where) => {
  scalar('a list', Array.isArray)(value, name, where)
  value.forEach((entry, i) => check(entry, `${item} ${i + 1}`, where))
}
const isRecord = scalar('a record', value => value !== null && typeof value === 'object' && !Array.isArray(value))
const fieldsOf = (fields, value, where) => { for (const [key, check] of Object.entries(fields)) check(value[key], key, where) }
const record = fields => (value, name, where) => { isRecord(value, name, where); fieldsOf(fields, value, ` in ${name}${where}`) }

const texts = item => list(item, text)
const method = (value, name, where) => { if (value !== 'none') record({ id: text })(value, name, where) }
const methods = (value, name, where) => { isRecord(value, name, where); for (const [duty, choice] of Object.entries(value)) method(choice, duty, ` in ${name}${where}`) }
const flag = scalar('true or false', value => typeof value === 'boolean')
const commitId = scalar('a commit id', value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value))
const event = (value, name, where) => record({ type: text, assignmentId: text, ...(value?.type === 'close' ? { outcome: text } : {}) })(value, name, where)
const committed = list('commit', record({ ticket: text, sha: commitId }))
const committedTree = (value, name, where) => record({ committedTree: text, exception: maybe(text), ...(value?.committedTree === 'not-verified' ? { reason: text } : {}) })(value, name, where)
const staffed = maybe(record({ model: maybe(text), effort: maybe(text) }))

// `maybe` marks what the kit writes only sometimes, or did not write yet when batches were already archived.
const SETTLED = {
  runId: text, settledAt: time, reviewCost: maybe(number), reviews: list('review', record({ reviewer: text, attempt: number, spentTokens: nullable(number) })), mainSessionTokens: nullable(number), run: record({ totalTokens: number }),
  tickets: list('ticket', record({ ticket: text, spentTokens: number, authorizedTokens: number })), calls: list('call', record({ ticket: nullable(text), duty: text, agentId: text, tokens: number })),
  ticketRecords: list('ticket record', record({ ticketId: text, journal: record({ events: list('event', event) }) })),
}
const SHAPES = {
  'team-mode.json': {
    mode: text, status: maybe(text),
    spec: maybe(record({ project: maybe(record({ name: maybe(text), slug: maybe(text) })) })), staffing: maybe(record({ exec: staffed, check: staffed })),
  },
  'batch.json': {
    runId: text, openedAt: time, branch: text,
    tickets: list('ticket', record({ id: text, title: text, goal: text, acceptance: texts('item'), methods: maybe(methods) })),
    args: record({ rounds: number, maxAttemptsPerTicket: number, plan: list('entry', record({ ticket: text, agentType: text, verifierAgentType: text, brief: text, checkOnly: maybe(flag) })) }),
    limits: record({ attemptsPerTicket: number }), ceiling: maybe(record({ outputTokens: number, stopLine: number })),
  },
  'return.json': {
    itersRun: number, haltReason: text, haltRequiresAcknowledgement: flag, budgetStatus: record({ loopSpent: number }), guardian: isRecord,
    results: list('result', record({
      iter: number, ticket: text, attempts: number, workerStatus: text, verificationStatus: text, workerTokens: number, verifierTokens: number,
      needsFixRetest: flag, priorAttempts: list('attempt', isRecord), skippedBecauseOf: maybe(texts('ticket')),
    })),
    fixRetestQueue: list('entry', record({ ticket: text })),
  },
  'after.json': {
    closedAt: time, returnDigest: maybe(text), holdAll: flag, next: texts('next'), account: record({ blockers: texts('blocker') }),
    tickets: list('ticket', record({
      id: text, status: text, changedPaths: texts('path'), review: maybe(record({ required: texts('reviewer') })),
      waitsOn: maybe(texts('ticket')), skippedBecauseOf: maybe(texts('ticket')), ticketFiles: maybe(text),
    })),
    commits: list('commit', record({ ticket: text })), findings: list('finding', record({ code: text })),
    checkRuns: maybe(record({ commands: list('command', record({ command: text, seen: number, needed: number })) })),
    verification: maybe(record({ reason: maybe(text), commands: list('command', record({ command: text, exit: nullable(number), again: maybe(record({ exit: nullable(number) })) })) })),
  },
  'reviews.json': { entries: list('entry', record({ reviewer: text, outcome: text, attempt: number, briefAttempt: number, provisional: maybe(flag), tickets: list('ticket', record({ id: text, verdict: text })) })) },
  'commit.json': { commits: committed, committedAt: time, verification: maybe(committedTree) },
  'commits.json': { commits: committed },
  'abandoned.json': { archivedAt: time, next: text, commitsMade: maybe(texts('commit')) },
  'delivery.jsonl': { state: text, ref: maybe(text) },
}
const shapeOf = (name, value) => name !== 'settlement.json' ? SHAPES[name] : value.stage === 'batch-not-metered' ? { runId: text, reason: text } : SETTLED

// A close that has only claimed the batch wrote no close record yet (batch-close.mjs).
const claimed = (name, value) => name === 'after.json' && value?.stage === 'batch-closing'

// The parsed value of the record `name`, or an error when it lacks what the dashboard reads of it.
export function checkedRecord(name, value) {
  if (claimed(name, value)) return value
  isRecord(value, 'it', '')
  fieldsOf({ digest: maybe(text), ...shapeOf(name, value) }, value, '')
  return value
}
