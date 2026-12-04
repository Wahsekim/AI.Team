// Open escalations as owner to-dos. The kit already recorded that these tickets wait for the owner
// (router-worker/escalations.mjs), so they reach the page without the PM writing them down. Shape: Todo in model.mjs.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ESCALATIONS, ACKNOWLEDGED, numberedEscalations } from '../router-worker/escalations.mjs'
import { available, derived } from './model.mjs'

const REVIEW = {
  'second-rejection': { title: tk => `Review rejected ${tk} twice`, said: 'was rejected' },
  'review-not-obtained-again': { title: tk => `${tk} could not be reviewed twice`, said: 'could not be reviewed' },
  'repeated-adverse': { title: tk => `${tk} was rejected or could not be reviewed twice`, said: 'was rejected or could not be reviewed' },
}
const LIFT = 'The kit does not plan it again until you have read the escalation and lifted the block.'
const list = new Intl.ListFormat('en-GB', { type: 'conjunction' })
const text = value => typeof value === 'string' && value.trim() !== ''
// The id goes into a command the owner copies into a shell.
const word = id => (/^[\w.-]+$/.test(id) ? id : `'${id.replaceAll("'", "'\\''")}'`)

function todo({ number, entry }) {
  const tk = entry.ticket, runs = Array.isArray(entry.runIds) ? entry.runIds.map(String) : [], batches = runs.length ? ` in batches ${list.format(runs)}` : ''
  const spent = entry.kind === 'attempts-exhausted', review = REVIEW[entry.kind] ?? { title: () => `${tk} was escalated`, said: 'was escalated' }
  const ran = `${tk} ran ${runs.length} times without a commit`
  const found = (Array.isArray(entry.findings) ? entry.findings : []).filter(item => text(item?.finding)).map(item => `${item.runId} · ${item.reviewer} · ${item.outcome}: ${item.finding}`)
  return {
    id: `E${number}`, kind: 'escalation',
    title: spent ? ran : review.title(tk),
    why: `${spent ? ran : `${tk} ${review.said}`}${batches}. ${LIFT}`,
    blocks: [{ note: `${tk} in later batches` }, { note: spent ? 'Tickets that continue its work or depend on it' : 'Tickets that share its files or depend on it' }],
    steps: [
      { text: found.length ? 'Read what the reviewers found, below.' : `Read the line of ${entry.id} in pm-decisions.md.` },
      { text: 'Lift the block. Run this in the instance folder, in a terminal, and type the code it asks for.', command: `node kit/scripts/team-mode.mjs acknowledge ${word(entry.id)} --instance .` },
      { text: 'Tell the PM that the ticket may be planned again. This to-do leaves the page by itself.' },
    ],
    ...(found.length && { message: found.join('\n') }),
    askedAt: text(entry.at) && !Number.isNaN(Date.parse(entry.at)) ? entry.at : null,
  }
}

// Oldest first. A line without an id or a ticket cannot be lifted and is left out, as the kit itself skips it.
export function escalationTodos(inst) {
  if (!existsSync(join(inst, ESCALATIONS))) return derived([], `no ${ESCALATIONS}: no ticket was escalated`)
  return available(numberedEscalations(inst).filter(({ entry, open }) => open && text(entry?.id) && text(entry?.ticket)).map(todo), `${ESCALATIONS} less ${ACKNOWLEDGED}`)
}
