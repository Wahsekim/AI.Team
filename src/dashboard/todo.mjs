// The owner to-do record: steps only the owner can run (a service to start, a login, a password to enter).
// The PM writes it through scripts/owner-todo.mjs and the dashboard reads it. Contract: docs/dashboard.md.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { available, derived, unavailable } from './model.mjs'

export const TODO_FILE = 'owner-todo.json'
export const KINDS = ['environment', 'security', 'password', 'other']
// What a to-do can hold back: a step of one ticket, or a step of the whole batch.
export const TICKET_STEPS = ['exec', 'check'], BATCH_STEPS = ['review', 'commit', 'delivery']

const text = value => typeof value === 'string' && value.trim() !== ''
const only = (object, keys, where) => {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(`${where} must be an object`)
  const extra = Object.keys(object).filter(key => !keys.includes(key))
  if (extra.length) throw new Error(`${where} has an unknown key: ${extra.join(', ')} (allowed: ${keys.join(', ')})`)
}

function block(entry, where) {
  only(entry, ['ticket', 'step', 'note'], where)
  if (text(entry.note) && entry.ticket === undefined && entry.step === undefined) return { note: entry.note.trim() }
  if (text(entry.ticket) && TICKET_STEPS.includes(entry.step) && entry.note === undefined) return { ticket: entry.ticket.trim(), step: entry.step }
  if (entry.ticket === undefined && BATCH_STEPS.includes(entry.step) && entry.note === undefined) return { step: entry.step }
  throw new Error(`${where} must be one of {"ticket","step": ${TICKET_STEPS.join('|')}}, {"step": ${BATCH_STEPS.join('|')}} or {"note"}`)
}

function step(entry, where) {
  only(entry, ['text', 'command', 'expect'], where)
  if (!text(entry.text)) throw new Error(`${where}.text must say what the owner does`)
  for (const key of ['command', 'expect']) if (entry[key] !== undefined && !text(entry[key])) throw new Error(`${where}.${key} must be text when given`)
  if (entry.expect !== undefined && entry.command === undefined) throw new Error(`${where}.expect needs a command`)
  return { text: entry.text.trim(), ...(entry.command && { command: entry.command.trim() }), ...(entry.expect && { expect: entry.expect.trim() }) }
}

// What the PM gives for one to-do -> the stored fields. Throws with the field that is wrong.
export function checkItem(input) {
  only(input, ['kind', 'title', 'why', 'blocks', 'steps', 'message'], 'the to-do')
  if (!KINDS.includes(input.kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`)
  for (const key of ['title', 'why']) if (!text(input[key])) throw new Error(`${key} must be text`)
  if (input.message !== undefined && !text(input.message)) throw new Error('message must be text when given')
  for (const key of ['blocks', 'steps']) if (!Array.isArray(input[key]) || !input[key].length) throw new Error(`${key} must be a list with at least one entry`)
  return {
    kind: input.kind, title: input.title.trim(), why: input.why.trim(),
    blocks: input.blocks.map((entry, i) => block(entry, `blocks[${i}]`)),
    steps: input.steps.map((entry, i) => step(entry, `steps[${i}]`)),
    ...(input.message && { message: input.message.trim() }),
  }
}

const isTime = value => typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value

export function readRecord(inst) {
  const path = join(inst, TODO_FILE)
  if (!existsSync(path)) return { schemaVersion: 1, items: [] }
  const record = JSON.parse(readFileSync(path, 'utf8'))
  if (record?.schemaVersion !== 1) throw new Error(`schemaVersion must be 1, found ${JSON.stringify(record?.schemaVersion)}`)
  if (!Array.isArray(record?.items)) throw new Error('no items list')
  const twice = record.items.map(item => item?.id).find((id, i, ids) => ids.indexOf(id) !== i)
  if (twice !== undefined) throw new Error(`two to-dos have the number ${twice}`)
  return {
    schemaVersion: 1,
    items: record.items.map((item, i) => {
      const { id, askedAt, doneAt = null, ...rest } = item ?? {}
      try {
        if (!Number.isInteger(id) || id < 1) throw new Error('id must be a whole number, 1 or more')
        if (!isTime(askedAt) || (doneAt !== null && !isTime(doneAt))) throw new Error('askedAt and doneAt must be ISO times, as the script writes them')
        return { id, ...checkItem(rest), askedAt, doneAt }
      } catch (error) { throw new Error(`items[${i}]: ${error.message}`) }
    }),
  }
}

// Open to-dos, oldest first. A record the script did not write is shown as unavailable with what is wrong in it.
export function readTodos(inst) {
  if (!existsSync(join(inst, TODO_FILE))) return derived([], `no ${TODO_FILE}: the PM recorded no owner to-do`)
  try {
    return available(readRecord(inst).items.filter(item => !item.doneAt).sort((a, b) => a.id - b.id), `${TODO_FILE} items[] without doneAt`)
  } catch (error) {
    return unavailable(`${TODO_FILE} is not readable: ${error.message}`, TODO_FILE)
  }
}
