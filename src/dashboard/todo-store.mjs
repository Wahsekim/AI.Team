// Changes to the owner to-do record, shared by scripts/owner-todo.mjs and the owner-todo-answer hook. Contract: docs/dashboard.md.
import { join } from 'node:path'
import { TODO_FILE, readRecord } from './todo.mjs'
import { parseAnswers, resolveOutcomes } from './decision.mjs'
import { updateLocked } from '../record-file.mjs'

export const openItems = record => record.items.filter(item => !item.doneAt)
export const nextId = record => Math.max(0, ...record.items.map(entry => entry.id)) + 1

export function loadRecord(root) {
  try { return readRecord(root) } catch (error) { throw new Error(`${TODO_FILE} is not readable, fix or remove it: ${error.message}`) }
}

export const updateRecord = (root, change) =>
  updateLocked({ path: join(root, TODO_FILE), load: () => loadRecord(root), caller: 'owner-todo' }, change)

// A decision is closed with the owner's words and an outcome per item; the items that wait come back as a new to-do.
// `close`: null for any other kind, else { quote, accept, answers: ['<number>=<answer>', ...] }.
function decide(record, found, close, now) {
  if (found.kind !== 'decision') {
    if (close) throw new Error('only a decision to-do takes --quote, --accept or --answer')
    return { closed: { ...found, doneAt: now }, added: [], waiting: [] }
  }
  if (!close?.quote?.trim()) throw new Error(`a decision is closed with --quote "<the owner's words>", and --accept or --answer <number>=<answer>`)
  const outcomes = resolveOutcomes(found.decisions, parseAnswers(close.answers), close.accept)
  const waiting = outcomes.filter(outcome => outcome.answer === 'wait').map(outcome => outcome.number)
  const closed = { ...found, doneAt: now, quote: close.quote, outcomes }
  if (!waiting.length) return { closed, added: [], waiting }
  const again = { ...found, id: nextId(record), decisions: waiting.map(number => found.decisions[number - 1]), askedAt: now, doneAt: null }
  return { closed, added: [again], waiting }
}

// Closes to-do `id` -> { record, found, closed, again, waiting }; `found.doneAt` set means it was already closed and nothing changed.
export function closeTodo(record, id, close, now) {
  const found = record.items.find(item => item.id === id)
  if (!found) throw new Error(`no to-do ${id}; open ones: ${openItems(record).map(item => item.id).join(', ') || 'none'}`)
  if (found.doneAt) return { record, found }
  const { closed, added, waiting } = decide(record, found, close, now)
  return { record: { ...record, items: [...record.items.map(item => (item === found ? closed : item)), ...added] }, found, closed, again: added[0], waiting }
}

export const waitingNote = (waiting, again) => `item${waiting.length > 1 ? 's' : ''} ${waiting.join(', ')} wait${waiting.length > 1 ? '' : 's'}: recorded again as owner to-do ${again.id}`
