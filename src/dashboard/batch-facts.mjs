// What the page may say of a batch, derived from its records in one place. Pure.
// `rec` maps a record's name to { data, problem? }: data is null when the record is absent or cannot be read, and only the second has a problem.
// An absent record is evidence that its step was not reached. One that cannot be read is evidence of nothing, so each fact that needs it is unknown.

import { hasValue, timeOf } from './model.mjs'

const madeIn = list => (list?.commits ?? []).filter(commit => /^[a-f0-9]{40}$/.test(commit.sha ?? ''))

// { list, made, problems, phase, end, next }. `problems` gives, per fact, why it is not known; undefined when the records say it, or are absent:
//   archive  whether the batch was archived without its final commit record
//   outcome  what became of the batch after its close, so whether a ticket with no commit still waits for one
//   commits  how many commits were made
//   after, ret, reviews  what the close, the engine's return and the reviewers said, or that there is none yet
// `end` is when the batch ended, { at, from } or { problem }, and `next` what its last record says to do next, { lines, from } or { problem };
// both are {} when no record gives one. Neither falls back to another record while the one that decides it cannot be read.
export function factsOf(rec) {
  const [batch, after, ret, reviews, commit, progress, abandoned] = ['batch', 'after', 'return', 'reviews', 'commit', 'commits', 'abandoned'].map(name => rec[`${name}.json`])
  const list = progress.data ?? commit.data, made = madeIn(list), noneMade = abandoned.data?.commitsMade?.length === 0
  const outcome = abandoned.data ? undefined : abandoned.problem ?? (commit.data ? undefined : commit.problem ?? progress.problem)
  const closed = after.problem ?? (after.data ? undefined : outcome)
  const problems = {
    archive: abandoned.problem, outcome,
    commits: made.length || noneMade ? undefined : outcome ?? (list ? undefined : progress.problem ?? commit.problem),
    after: closed, ret: ret.problem ?? (ret.data ? undefined : closed), reviews: reviews.problem,
  }
  return { list, made, problems, phase: phaseOf({ batch, after, ret, commit, progress, abandoned, made }), end: endOf(after, abandoned, problems), next: nextOf(after, abandoned, problems) }
}

function endAt(value, from) {
  const at = timeOf(value, from)
  return hasValue(at) ? { at: at.value, from } : { problem: at.reason }
}
function endOf(after, abandoned, problems) {
  if (after.problem) return { problem: after.problem }
  if (after.data?.closedAt !== undefined) return endAt(after.data.closedAt, 'after.json closedAt')
  if (abandoned.data?.archivedAt) return endAt(abandoned.data.archivedAt, 'abandoned.json archivedAt')
  return { problem: problems.after ?? problems.outcome }
}

function nextOf(after, abandoned, problems) {
  if (abandoned.data) return { lines: [abandoned.data.next], from: 'abandoned.json next' }
  if (problems.outcome ?? problems.after) return { problem: problems.outcome ?? problems.after }
  return after.data ? { lines: after.data.next ?? [], from: 'after.json next[]' } : {}
}

// The last step a record proves; unknown when a later one is there but cannot be read.
function phaseOf({ batch, after, ret, commit, progress, abandoned, made }) {
  const steps = [['archived', abandoned.data, abandoned.problem], ['committed', commit.data || made.length, commit.problem ?? progress.problem], ['closed', after.data, after.problem], ['returned', ret.data, ret.problem], ['open', !batch.problem, batch.problem]]
  const [phase, proven] = steps.find(([, reached, problem]) => reached || problem)
  return proven ? phase : 'unknown'
}

// The kit runs its commands before the commit; only a verified commit record says they hold for the committed tree.
export function kitRunOf(status, unread) {
  if (status.tree?.state === 'not-verified') return 'ranBeforeCommit'
  if (status.tree?.state === 'verified') return 'ranOnCommitted'
  return !unread.length && ['open', 'nothing-committed'].includes(status.tree?.state) ? 'ran' : 'ranUnknown'
}
