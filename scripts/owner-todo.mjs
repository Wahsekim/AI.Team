#!/usr/bin/env node
// Keeps the owner to-do list of one instance: steps only the owner can run, which the dashboard shows.
// Usage:
//   node <kit>/scripts/owner-todo.mjs add --instance <root> < todo.json     record one to-do, print its number
//   node <kit>/scripts/owner-todo.mjs done <number> --instance <root>      close it once the owner has done it
//     a decision: add --quote "<the owner's words>" and --accept and/or --answer <number>=<answer> (repeatable)
//     from the helper session: add --from-helper, which refuses a to-do whose steps name an expected output
//   node <kit>/scripts/owner-todo.mjs list --instance <root>               the open to-dos
//   node <kit>/scripts/owner-todo.mjs note <escalation id> --text "<text>" --instance <root>   a note under an open escalation's to-do; the next one replaces it, "" removes it
// A to-do holds commands, never a password, token or key value: the owner types those at the prompt.
// Record and fields: docs/dashboard.md, "Owner to-do".
import { readFileSync, existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { setNote } from '../src/dashboard/escalation-notes.mjs'
import { checkItem } from '../src/dashboard/todo.mjs'
import { loadRecord, updateRecord, addTodo, closeTodo, namesOutput, openItems, keepOutOfGit, waitingNote } from '../src/dashboard/todo-store.mjs'

const USAGE = 'usage: node scripts/owner-todo.mjs add --instance <root> < todo.json | done <number> [--quote <text> --accept --answer <number>=<answer>] [--from-helper] --instance <root> | list --instance <root> | note <escalation id> --text <text> --instance <root>'

function die(message) {
  console.error(`owner-todo: ${message}`)
  process.exit(2)
}

// done's own options: --quote <text>, --accept, --answer <n>=<answer> (repeatable), --from-helper; note's: --text <text>. Returns the rest.
function closeOptions(args) {
  const close = { quote: undefined, accept: false, answers: [] }, rest = []
  let fromHelper = false, text
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--accept') close.accept = true
    else if (args[i] === '--from-helper') fromHelper = true
    else if (args[i] === '--quote' || args[i] === '--answer' || args[i] === '--text') {
      if (args[i + 1] === undefined) die(`${args[i]} needs a value\n${USAGE}`)
      if (args[i] === '--quote') close.quote = args[++i]
      else if (args[i] === '--text') text = args[++i]
      else close.answers.push(args[++i])
    } else rest.push(args[i])
  }
  return { close, fromHelper, text, rest }
}

function parse(argv) {
  const [mode, ...rest] = argv
  if (!['add', 'done', 'list', 'note'].includes(mode)) die(USAGE)
  const at = rest.indexOf('--instance')
  if (at < 0 || rest[at + 1] === undefined) die(`--instance is required\n${USAGE}`)
  const root = resolve(rest[at + 1]), { close, fromHelper, text, rest: others } = closeOptions(rest.filter((_, i) => i !== at && i !== at + 1))
  if (!existsSync(root) || !statSync(root).isDirectory()) die(`instance root not found: ${root}`)
  const closing = close.quote !== undefined || close.accept || close.answers.length > 0
  if (others.length !== (['done', 'note'].includes(mode) ? 1 : 0) || ((closing || fromHelper) && mode !== 'done') || (text !== undefined) !== (mode === 'note')) die(USAGE)
  return { mode, root, id: mode === 'done' ? Number(others[0]) : null, asked: others[0], close: closing ? close : null, fromHelper, text }
}

const recorded = (next, item) => item.kind === 'decision'
  ? `Owner to-do ${next} recorded: ${item.title}. Tell the owner to send, as a message of its own in this session, "todo ${next}: accept", "todo ${next}: 1=yes 2=no" for each item, or "todo ${next}: accept 2=no" for the items that differ; in a Router/Worker team the owner-todo hook then closes it and says so. When no hook line says it closed, run: owner-todo.mjs done ${next} --quote "<the owner's words>" --accept and/or --answer <number>=<answer> --instance <root>`
  : `Owner to-do ${next} recorded: ${item.title}. Tell the owner to send "todo ${next}: done" as a message of its own in this session; in a Router/Worker team the owner-todo hook then closes it and says so. When no hook line says it closed, run: owner-todo.mjs done ${next} --instance <root>`

const { mode, root, id, asked, close, fromHelper, text } = parse(process.argv.slice(2))

try {
  if (mode === 'list') {
    const items = openItems(loadRecord(root))
    console.log(items.length ? items.map(item => `${item.id}  ${item.kind}  ${item.title}`).join('\n') : 'No open owner to-do.')
  } else if (mode === 'note') {
    const noted = setNote(root, asked, text, new Date().toISOString())
    console.log(text.trim() ? `The to-do of ${noted} shows this note.` : `The to-do of ${noted} shows no note.`)
  } else if (mode === 'add') {
    let item
    try { item = checkItem(JSON.parse(readFileSync(0, 'utf8'))) } catch (error) { throw new Error(`the to-do on stdin is not valid: ${error.message}`) }
    console.log(updateRecord(root, record => {
      const { record: next, id: number, added } = addTodo(record, item, new Date().toISOString())
      return { record: next, said: added ? [recorded(number, item), ...keepOutOfGit(root)].join('\n') : `Owner to-do ${number} is open for the same source: nothing was recorded.` }
    }))
  } else {
    console.log(updateRecord(root, record => {
      if (!record.items.some(item => item.id === id)) throw new Error(`no to-do ${asked}; open ones: ${openItems(record).map(item => item.id).join(', ') || 'none'}`)
      const { record: next, found, again, waiting } = closeTodo(record, id, close, new Date().toISOString())
      if (next === record) return { record, said: `Owner to-do ${id} was already closed at ${found.doneAt}.` }
      if (fromHelper && namesOutput(found)) throw new Error(`to-do ${id} not closed: a step names an expected output, which the PM checks first; leave it open and name it in the hand-back`)
      return { record: next, said: [`Owner to-do ${id} closed: ${found.title}`, ...(again ? [waitingNote(waiting, again)] : [])].join('\n') }
    }))
  }
} catch (error) {
  die(error.message)
}
