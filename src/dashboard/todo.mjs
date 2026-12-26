// The owner to-do record: steps only the owner can run (a service to start, a login, a password to enter).
// The PM writes it through scripts/owner-todo.mjs and the dashboard reads it. Contract: docs/dashboard.md.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { available, derived, unavailable } from './model.mjs'
import { text, only, checkDecisions, checkOutcomes } from './decision.mjs'

export const TODO_FILE = 'owner-todo.json'
export const KINDS = ['environment', 'security', 'password', 'other', 'decision']
export const AREAS = ['project', 'environment', 'kit']
// What a to-do can hold back: a step of one ticket, or a step of the whole batch.
export const TICKET_STEPS = ['exec', 'check'], BATCH_STEPS = ['review', 'commit', 'delivery']

function block(entry, where) {
  only(entry, ['ticket', 'step', 'note', 'waits'], where)
  const { waits } = entry
  if (text(entry.note) && entry.ticket === undefined && entry.step === undefined && (waits === undefined || waits === false)) return { note: entry.note.trim(), ...(waits === false ? { waits } : {}) }
  if (waits === undefined && text(entry.ticket) && TICKET_STEPS.includes(entry.step) && entry.note === undefined) return { ticket: entry.ticket.trim(), step: entry.step }
  if (waits === undefined && entry.ticket === undefined && BATCH_STEPS.includes(entry.step) && entry.note === undefined) return { step: entry.step }
  throw new Error(`${where} must be one of {"ticket","step": ${TICKET_STEPS.join('|')}}, {"step": ${BATCH_STEPS.join('|')}} or {"note"}, a note alone with "waits": false when nothing waits`)
}

function step(entry, where) {
  only(entry, ['text', 'command', 'expect'], where)
  if (!text(entry.text)) throw new Error(`${where}.text must say what the owner does`)
  for (const key of ['command', 'expect']) if (entry[key] !== undefined && !text(entry[key])) throw new Error(`${where}.${key} must be text when given`)
  if (entry.expect !== undefined && entry.command === undefined) throw new Error(`${where}.expect needs a command`)
  return { text: entry.text.trim(), ...(entry.command && { command: entry.command.trim() }), ...(entry.expect && { expect: entry.expect.trim() }) }
}

// The cause of a to-do the kit recorded itself: a second one of the same cause is not recorded while the first is open.
function source(entry) {
  only(entry, ['kind', 'id'], 'source')
  for (const key of ['kind', 'id']) if (!text(entry[key])) throw new Error(`source.${key} must be text`)
  return { kind: entry.kind.trim(), id: entry.id.trim() }
}

// What the PM gives for one to-do -> the stored fields. Throws with the field that is wrong.
export function checkItem(input) {
  only(input, ['kind', 'title', 'why', 'blocks', 'steps', 'message', 'decisions', 'source', 'area'], 'the to-do')
  if (!KINDS.includes(input.kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`)
  for (const key of ['title', 'why']) if (!text(input[key])) throw new Error(`${key} must be text`)
  if (input.message !== undefined && !text(input.message)) throw new Error('message must be text when given')
  if (input.area !== undefined && !AREAS.includes(input.area)) throw new Error(`area must be one of ${AREAS.join(', ')}`)
  const decides = input.kind === 'decision'
  if (!decides && input.decisions !== undefined) throw new Error('only a decision to-do has decisions')
  // A decision asks for an answer, not commands: its steps are optional.
  for (const key of decides && input.steps === undefined ? ['blocks'] : ['blocks', 'steps']) if (!Array.isArray(input[key]) || !input[key].length) throw new Error(`${key} must be a list with at least one entry`)
  const blocks = input.blocks.map((entry, i) => block(entry, `blocks[${i}]`))
  // The page reads the first entry as what waits now.
  if (blocks.length > 1 && blocks.some(entry => entry.waits === false)) throw new Error('a note with "waits": false must be the only entry of blocks: it says that nothing waits')
  return {
    kind: input.kind, title: input.title.trim(), why: input.why.trim(),
    blocks,
    ...(input.steps !== undefined && { steps: input.steps.map((entry, i) => step(entry, `steps[${i}]`)) }),
    ...(input.message && { message: input.message.trim() }),
    ...(decides && { decisions: checkDecisions(input.decisions) }),
    ...(input.source !== undefined && { source: source(input.source) }),
    ...(input.area !== undefined && { area: input.area }),
  }
}

// A closed decision keeps the owner's words and the outcome of each item; nothing else holds them.
// One the kit superseded has the numbers of the to-dos that took its place instead: the owner gave it no answer.
// One the kit withdrew has the reason: its question no longer stands.
function closing({ quote, outcomes, supersededBy, withdrawn, ...rest }, doneAt) {
  const item = checkItem(rest), given = quote !== undefined || outcomes !== undefined
  if (supersededBy !== undefined) {
    if (given || doneAt === null || !Array.isArray(supersededBy) || !supersededBy.length || !supersededBy.every(isNumber)) throw new Error('supersededBy must list to-do numbers, on a closed to-do with no quote and no outcomes')
    return { ...item, supersededBy }
  }
  if (withdrawn !== undefined) {
    if (given || doneAt === null || !text(withdrawn)) throw new Error('withdrawn must be text, on a closed to-do with no quote and no outcomes')
    return { ...item, withdrawn }
  }
  if (given && (item.kind !== 'decision' || doneAt === null)) throw new Error('only a closed decision has quote and outcomes')
  if (item.kind !== 'decision' || doneAt === null) return item
  if (!text(quote) || outcomes === undefined) throw new Error('a closed decision needs quote and outcomes')
  return { ...item, quote, outcomes: checkOutcomes(outcomes, item.decisions) }
}

const isNumber = value => Number.isInteger(value) && value >= 1
const isTime = value => typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value

function readItem(item, i) {
  const { id, askedAt, doneAt = null, ...rest } = item ?? {}
  try {
    if (!isNumber(id)) throw new Error('id must be a whole number, 1 or more')
    if (!isTime(askedAt) || (doneAt !== null && !isTime(doneAt))) throw new Error('askedAt and doneAt must be ISO times, as the script writes them')
    return { id, ...closing(rest, doneAt), askedAt, doneAt }
  } catch (error) { throw new Error(`items[${i}]: ${error.message}`) }
}

// The items as they stand in the file, not checked one by one.
function rawItems(inst) {
  const path = join(inst, TODO_FILE)
  if (!existsSync(path)) return []
  const record = JSON.parse(readFileSync(path, 'utf8'))
  if (record?.schemaVersion !== 1) throw new Error(`schemaVersion must be 1, found ${JSON.stringify(record?.schemaVersion)}`)
  if (!Array.isArray(record?.items)) throw new Error('no items list')
  return record.items
}

export function readRecord(inst) {
  const items = rawItems(inst), twice = items.map(item => item?.id).find((id, i, ids) => ids.indexOf(id) !== i)
  if (twice !== undefined) throw new Error(`two to-dos have the number ${twice}`)
  return { schemaVersion: 1, items: items.map(readItem) }
}

const MAX_REASON = 200
// A reason quotes the file: one line of bounded length, whatever the file holds.
function reasonLine(message) {
  const line = [...message.replace(/[\s\p{C}]+/gu, ' ').trim()]
  return line.length > MAX_REASON ? `${line.slice(0, MAX_REASON - 1).join('')}…` : line.join('')
}

// Open to-dos, oldest first, and in `leftOut` why each item that cannot be read is missing. For a page only: what writes the record takes readRecord, which refuses it whole.
export function readTodos(inst) {
  if (!existsSync(join(inst, TODO_FILE))) return derived([], `no ${TODO_FILE}: the PM recorded no owner to-do`)
  try {
    const items = [], leftOut = [], places = new Map()
    rawItems(inst).forEach((item, i) => {
      const id = item?.id, first = places.get(id)
      if (isNumber(id) && first === undefined) places.set(id, i)
      try {
        if (first !== undefined) throw new Error(`items[${i}]: the number ${id} is already that of items[${first}]`)
        items.push(readItem(item, i))
      } catch (error) { leftOut.push(reasonLine(`${TODO_FILE} ${error.message}`)) }
    })
    const open = available(items.filter(item => !item.doneAt).sort((a, b) => a.id - b.id), `${TODO_FILE} items[] without doneAt`)
    return leftOut.length ? { ...open, leftOut } : open
  } catch (error) {
    return unavailable(reasonLine(`${TODO_FILE} is not readable: ${error.message}`), TODO_FILE)
  }
}
