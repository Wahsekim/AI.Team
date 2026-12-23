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
const event = (value, name, where) => record({ assignmentId: maybe(text), ...(value?.type === 'close' ? { outcome: text } : {}) })(value, name, where)
const commits = { commits: list('commit', record({ ticket: text, sha: maybe(text) })) }
const staffed = maybe(record({ model: maybe(text), effort: maybe(text) }))

const SHAPES = {
  'team-mode.json': {
    mode: maybe(text), status: maybe(text),
    spec: maybe(record({ project: maybe(record({ name: maybe(text), slug: maybe(text) })) })), staffing: maybe(record({ exec: staffed, check: staffed })),
  },
  'batch.json': {
    runId: text, openedAt: time, branch: maybe(text),
    tickets: list('ticket', record({ id: text, title: text, goal: maybe(text), acceptance: maybe(texts('item')), methods: maybe(methods) })),
    args: maybe(record({ rounds: maybe(number), maxAttemptsPerTicket: maybe(number), plan: maybe(list('entry', record({ ticket: text, agentType: maybe(text), verifierAgentType: maybe(text), brief: maybe(text) }))) })),
    limits: maybe(record({ attemptsPerTicket: maybe(number) })), ceiling: maybe(record({ outputTokens: number, stopLine: number })),
  },
  'return.json': {
    itersRun: number, haltReason: text,
    results: list('result', record({
      ticket: text, attempts: number, workerStatus: text, verificationStatus: text, workerTokens: number, verifierTokens: number,
      worker: maybe(record({ outcome: maybe(text), notes: maybe(text), filesTouched: maybe(texts('file')) })),
      verifier: maybe(record({ summary: maybe(text), failures: maybe(texts('failure')), commandsRun: maybe(list('command', record({ command: text, exitCode: number }))) })),
      priorAttempts: maybe(list('attempt', isRecord)), skippedBecauseOf: maybe(texts('ticket')),
    })),
    fixRetestQueue: maybe(list('entry', isRecord)), budgetStatus: maybe(record({ loopSpent: number })), guardian: maybe(record({ verdict: text })),
  },
  'after.json': {
    closedAt: time, returnDigest: maybe(text),
    tickets: list('ticket', record({
      id: text, status: text, changedPaths: maybe(texts('path')), review: maybe(record({ required: maybe(texts('reviewer')) })),
      waitsOn: maybe(texts('ticket')), skippedBecauseOf: maybe(texts('ticket')),
    })),
    commits: maybe(list('commit', isRecord)), next: maybe(texts('next')), account: maybe(record({ blockers: maybe(texts('blocker')) })),
    findings: maybe(list('finding', record({ code: text }))), checkRuns: maybe(record({ commands: list('command', record({ command: text, seen: number, needed: number })) })),
    verification: maybe(record({ reason: maybe(text), commands: maybe(list('command', record({ command: text, exit: nullable(number), again: maybe(record({ exit: nullable(number) })) }))) })),
  },
  'reviews.json': { entries: list('entry', record({ reviewer: text, outcome: text, tickets: maybe(list('ticket', record({ id: text, verdict: text }))) })) },
  'commit.json': { ...commits, committedAt: maybe(time) },
  'commits.json': commits,
  'abandoned.json': { archivedAt: time, next: text, commitsMade: maybe(texts('commit')) },
  'settlement.json': {
    settledAt: maybe(time),
    tickets: maybe(list('ticket', record({ ticket: text, spentTokens: number, authorizedTokens: number }))), calls: maybe(list('call', record({ tokens: number }))),
    ticketRecords: maybe(list('ticket record', record({ journal: maybe(record({ events: maybe(list('event', event)) })) }))),
  },
}

// A close that has only claimed the batch wrote no close record yet (batch-close.mjs).
const claimed = (name, value) => name === 'after.json' && value?.stage === 'batch-closing'

// The parsed value of the record `name`, or an error when it lacks what the dashboard reads of it.
export function checkedRecord(name, value) {
  if (claimed(name, value)) return value
  isRecord(value, 'it', '')
  fieldsOf({ digest: maybe(text), ...SHAPES[name] }, value, '')
  return value
}
