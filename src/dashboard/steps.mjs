// The three steps a batch takes after its tickets ran: review, closing commit, delivery.
// Pure: each is read off the batch the collector already built (model.mjs), for the renderer.

import { hasValue } from './model.mjs'

const DELIVERY = { merged: 'done', pushed: 'running', 'pipeline-passed': 'running', 'pipeline-failed': 'failed', abandoned: 'stopped' }

// A reviewer's ticket verdict is passed, rejected or not-obtained; before it, "awaiting verdict", a refused attempt that can be retried
// or a provisional first answer.
const AWAITED = ['awaiting verdict', 'refused']

function review(batch) {
  const fields = batch.tickets.map(tk => tk.review.reviewers)
  const verdicts = fields.flatMap(f => f.value ?? [])
  const names = [...new Set(verdicts.map(v => v.name))]
  const state = fields.some(f => f.state === 'unavailable') && (batch.problems.after || batch.problems.reviews || hasValue(batch.closedAt)) ? 'unreadable'
    : fields.every(f => f.state === 'unavailable') ? 'pending'
    : !verdicts.length ? 'skipped'
    : verdicts.some(v => v.provisional || AWAITED.includes(v.verdict)) ? 'waiting'
    : verdicts.every(v => v.verdict === 'passed') ? 'done' : 'failed'
  return { key: 'review', state, label: null, who: names.join(', ') || null, count: null }
}

function commit(batch) {
  const states = batch.tickets.map(tk => tk.nodes[2].state), done = states.filter(s => s === 'done').length
  const unread = batch.problems.archive || states.includes('unreadable')
  const state = unread ? 'unreadable' : ['waiting', 'done', 'archived'].find(s => states.includes(s)) ?? 'pending'
  return { key: 'commit', state, label: null, who: null, count: done ? `${done} of ${states.length} tickets` : null }
}

// The node says the state deliver recorded, in its own word: "pushed" is not "Running".
function delivery(batch) {
  const recorded = batch.delivery.value?.split(' · ')[0] ?? null
  return { key: 'delivery', state: recorded ? DELIVERY[recorded] ?? 'running' : batch.problems.commits || batch.delivery.source ? 'unreadable' : 'pending', label: recorded, who: null, count: null }
}

export const batchSteps = batch => [review(batch), commit(batch), delivery(batch)]

// The step the page opens on: the active ticket's, or the batch step once every ticket is past its own.
export function focusStep(batch) {
  const at = Math.max(0, batch.tickets.findIndex(tk => tk.id === batch.activeTicketId)), tk = batch.tickets[at]
  if (!tk) return 'commit'
  return tk.focusNode < 2 ? `${at}.${tk.nodes[tk.focusNode].key}` : 'commit'
}
