// Open escalations as owner to-dos. The kit already recorded that these tickets wait for the owner
// (router-worker/escalations.mjs), so they reach the page without the PM writing them down. Shape: Todo in model.mjs.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ESCALATIONS, ACKNOWLEDGED, numberedEscalations } from '../router-worker/escalations.mjs'
import { available, derived, isTime, unavailable } from './model.mjs'

const REVIEW = new Map([
  ['second-rejection', { title: tk => `Review rejected ${tk} again`, said: 'was rejected' }],
  ['third-rejection', { title: (tk, runs) => `Review rejected ${tk} in ${runs.length} batches`, said: 'was rejected' }],
  ['review-not-obtained-again', { title: tk => `${tk} could not be reviewed again`, said: 'could not be reviewed' }],
  ['repeated-adverse', { title: tk => `${tk} was rejected or could not be reviewed again`, said: 'was rejected or could not be reviewed' }],
])
// What a ticket used up; its escalation names no paths.
const SPENT = new Map([
  ['attempts-exhausted', ({ tk, runs }) => `${tk} ran ${runs.length} times without a commit`],
  ['tokens-exhausted', ({ tk, entry }) => `${tk} spent ${say(entry.spentTokens)} tokens without a commit`],
])
const LIFT = 'The kit does not plan it again until you have read the escalation and lifted the block.'
const list = new Intl.ListFormat('en-GB', { type: 'conjunction' })
const text = value => typeof value === 'string' && value.trim() !== ''
const named = value => text(value) || Number.isFinite(value)
// A line written by hand can hold anything: what is not a word or a number is shown as unknown.
const say = value => (named(value) ? String(value) : '?')
// The id goes into a command the owner copies into a shell.
const word = id => (/^[\w.-]+$/.test(id) ? id : `'${id.replaceAll("'", "'\\''")}'`)

function todo({ number, entry }) {
  const id = String(entry.id), tk = String(entry.ticket), runs = Array.isArray(entry.runIds) ? entry.runIds.filter(named).map(String) : [], batches = runs.length ? ` in batches ${list.format(runs)}` : ''
  const spent = SPENT.get(entry.kind)?.({ tk, runs, entry }), review = REVIEW.get(entry.kind) ?? { title: () => `${tk} was escalated`, said: 'was escalated' }
  const findings = Array.isArray(entry.findings) ? entry.findings.filter(item => item && typeof item === 'object') : [], found = findings.filter(item => text(item.finding))
  // A ticket that resumed saved work carries the findings of the ticket it resumed.
  const before = [...new Set(findings.filter(item => named(item.ticket)).map(item => String(item.ticket)).filter(other => other.toLowerCase() !== tk.toLowerCase()))]
  return {
    id: `E${number}`, kind: 'escalation',
    title: spent ?? review.title(tk, runs),
    why: `${spent ?? `${tk}${before.length ? ` (resuming the work of ${list.format(before)})` : ''} ${review.said}`}${batches}. ${LIFT}`,
    blocks: [{ note: `${tk} in later batches` }, { note: spent ? 'Tickets that continue its work or depend on it' : 'Tickets that share its files or depend on it' }],
    steps: [
      { text: found.length ? 'Read what the reviewers found, below.' : `Read the line of ${id} in pm-decisions.md.` },
      { text: 'Lift the block. Run this in the instance folder, in a terminal, and type the code it asks for.', command: `node kit/scripts/team-mode.mjs acknowledge ${word(id)} --instance .` },
      { text: 'Tell the PM that the ticket may be planned again. This to-do leaves the page by itself.' },
    ],
    ...(found.length && { message: found.map(item => `${say(item.runId)} · ${say(item.ticket)} · ${say(item.reviewer)} · ${say(item.outcome)}: ${item.finding}`).join('\n') }),
    askedAt: isTime(entry.at) ? entry.at : null,
  }
}

// Oldest first. The kit writes every escalation with an id and a ticket; a line without them is left out.
// The kit compares an escalation with its acknowledgement by a digest that some hand-written lines cannot have: the list is then unavailable.
export function escalationTodos(inst) {
  if (!existsSync(join(inst, ESCALATIONS))) return derived([], `no ${ESCALATIONS}: no ticket was escalated`)
  try {
    return available(numberedEscalations(inst).filter(({ entry, open }) => open && named(entry?.id) && named(entry?.ticket)).map(todo), `${ESCALATIONS} less ${ACKNOWLEDGED}`)
  } catch (error) {
    return unavailable(`${ESCALATIONS} is not readable: ${error.message}`, ESCALATIONS)
  }
}
