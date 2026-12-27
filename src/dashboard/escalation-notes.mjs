// The PM's note on an open escalation, shown under the steps of its owner to-do. One line per call, the last one stands; an empty text removes it.
import { join } from 'node:path'
import { ACKNOWLEDGED, linesOf, numberedEscalations } from '../router-worker/escalations.mjs'
import { appendToLedger } from '../router-worker/ledger-append.mjs'

export const NOTES = 'reviews/escalation-notes.jsonl'
const MAX_NOTE = 500
const same = (a, b) => typeof a === 'string' && a.toLowerCase() === String(b).toLowerCase()
// An escalation the owner lifted can be raised again under its id: a note from before one more acknowledgement is about the block that ended.
const liftsIn = inst => { const lifts = linesOf(join(inst, ACKNOWLEDGED)).filter(ack => ack.atTerminal === true); return id => lifts.filter(ack => same(ack.id, id)).length }

export function setNote(inst, id, given, at) {
  const text = given.trim(), length = [...text].length, lifts = liftsIn(inst)(id)
  if (length > MAX_NOTE) throw new Error(`the note has ${length} characters; a note holds at most ${MAX_NOTE}`)
  if (/[\p{Cc}\u2028\u2029]/u.test(given)) throw new Error('a note is one paragraph of plain text: write it without line breaks, tabs or control characters')
  const open = numberedEscalations(inst).filter(item => item.open).map(item => String(item.entry.id)), found = open.find(other => same(other, id))
  if (!found) throw new Error(`no open escalation ${id}; open ones: ${open.join(', ') || 'none'}`)
  appendToLedger(join(inst, NOTES), JSON.stringify({ id: found, text, lifts, at }) + '\n')
  return found
}

export function notesOf(inst) {
  const notes = linesOf(join(inst, NOTES)), liftsOf = liftsIn(inst)
  return id => {
    const note = notes.findLast(line => same(line.id, id))
    return typeof note?.text === 'string' && note.lifts === liftsOf(id) ? note.text : ''
  }
}
