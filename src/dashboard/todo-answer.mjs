// A message that holds nothing but closing lines closes owner to-dos with no model involved: "todo <n>: done", or for a
// decision "todo <n>: accept", "todo <n>: 1=yes 2=no" or "todo <n>: accept 2=no". Any other message only reminds the PM of the open
// numbers. Contract: docs/dashboard.md, "The owner-todo hook".
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { TODO_FILE } from './todo.mjs'
import { loadRecord, updateRecord, closeTodo, openItems, supersededSaid, waitingNote } from './todo-store.mjs'

const TODO = /^todo\s+(\d+)\s*:\s*(.*)$/i
// More typed text than this is not a closing message; the bound also keeps the patterns below fast on any input.
const MAX_TYPED = 4000
// Pasted text arrives between these lines: it is what the owner pasted, not what the owner typed.
const PASTE_OPENS = /^<pasted_content id="[^"]*">\r?$/, PASTE_CLOSES = /^<\/pasted_content id="[^"]*">\r?$/

// The text outside the pastes. A paste may hold marker lines itself, so everything from the first opening line to
// the last closing line counts as pasted.
function typedOf(prompt) {
  const lines = prompt.split('\n'), first = lines.findIndex(line => PASTE_OPENS.test(line)), last = lines.findLastIndex(line => PASTE_CLOSES.test(line))
  return (first >= 0 && last > first ? [...lines.slice(0, first), ...lines.slice(last + 1)] : lines).join('\n').trim()
}

// "accept 1=no 2=bulk writes, then audit" -> { accept, answers }. "accept" comes first and takes the recommendation
// for the items not named: after an answer it would be part of that answer.
function answersOf(body) {
  const [, accept, rest] = /^(accept\b[\s,]*)?(.*)$/i.exec(body.replace(/[\s,]+$/, ''))
  if (rest && !/^\d+=/.test(rest)) throw new Error('the line is todo <n>: done, or for a decision accept, <number>=<answer> per item, or accept and then the items that differ')
  return { accept: Boolean(accept), answers: rest ? rest.split(/[\s,]+(?=\d+=)/) : [] }
}

function closingLine(line) {
  const todo = TODO.exec(line.trim())
  if (!todo) return null
  const id = Number(todo[1])
  if (/^done$/i.test(todo[2])) return { id, decision: false }
  try { return { id, decision: true, ...answersOf(todo[2]) } } catch (error) { return { id, error: error.message } }
}

// The closing lines of the typed text, in order: { id, decision: false }, { id, decision: true, accept, answers } or
// { id, error }. The hook also runs on a subagent's report and on another session's message, which may quote such a
// line: a message closes a to-do only when closing lines are all it holds.
export function ownerLines(typed) {
  if (typed.length > MAX_TYPED) return []
  const lines = typed.split(/\r?\n/).filter(line => line.trim()).map(closingLine)
  return lines.every(Boolean) ? lines : []
}

const outcome = ({ number, answer, from }) => `${number}=${answer} ${from === 'owner' ? 'owner' : 'recommended'}`

// One closing line against the record -> { record, said }; a refused line leaves the record as it is.
// `known`: the numbers the record held when the message came, so a line cannot close what an earlier line recorded.
function apply(record, known, line, quote, now) {
  const not = why => ({ record, said: `to-do ${line.id} not closed: ${why}` })
  if (line.error) return not(line.error)
  const found = known.has(line.id) && record.items.find(item => item.id === line.id)
  if (!found) return not(`no to-do ${line.id}; open ones: ${openItems(record).filter(item => known.has(item.id)).map(item => item.id).join(', ') || 'none'}`)
  if (found.supersededBy) return not(supersededSaid(record, found))
  if (found.doneAt) return not('it was already closed')
  if (line.decision !== (found.kind === 'decision'))
    return not(line.decision ? `it is not a decision; send todo ${line.id}: done` : `it is a decision; send todo ${line.id}: accept, or todo ${line.id}: 1=yes 2=no`)
  // The owner's word does not replace the check of a result the to-do names.
  if (found.steps?.some(step => step.expect)) return not(`a step names an expected output; check it, then run owner-todo.mjs done ${line.id}`)
  try {
    const { record: next, closed, again, waiting } = closeTodo(record, line.id, line.decision ? { quote, accept: line.accept, answers: line.answers } : null, now)
    const outcomes = closed.outcomes ? `: ${closed.outcomes.map(outcome).join(', ')}` : ''
    return { record: next, said: `to-do ${line.id} closed${outcomes}${again ? `; ${waitingNote(waiting, again)}` : ''}` }
  } catch (error) { return not(error.message) }
}

function closeLines(root, lines, quote) {
  const now = new Date().toISOString()
  const said = updateRecord(root, before => {
    const known = new Set(before.items.map(item => item.id))
    return lines.reduce((acc, line) => {
      const step = apply(acc.record, known, line, quote, now)
      return { record: step.record, said: [...acc.said, step.said] }
    }, { record: before, said: [] })
  })
  return `Owner to-do hook: ${said.join('; ')}.`
}

function reminder(root) {
  const open = openItems(loadRecord(root))
  if (!open.length) return null
  const decision = open.some(item => item.kind === 'decision') ? ' (decision: --quote "<owner\'s words>" --accept|--answer <n>=<a>)' : ''
  return `Open owner to-dos: ${open.map(item => `${item.id} ${item.kind}`).join(', ')}. If this message completes or answers one, run: owner-todo.mjs done <n>${decision}`
}

// The one line for the model's context, or null for silence. Never throws.
export function answerPrompt(root, prompt) {
  if (!existsSync(join(root, TODO_FILE))) return null
  const typed = typedOf(prompt), lines = ownerLines(typed)
  try {
    return lines.length ? closeLines(root, lines, typed) : reminder(root)
  } catch (error) {
    // What follows the colon may quote the record or a path's detail: the headline is enough to act on.
    return `owner-todo hook: ${error.message.split(': ')[0]}${lines.length ? '; nothing was closed' : ''}`
  }
}
