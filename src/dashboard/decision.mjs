// The decisions of a `decision` to-do, and the outcomes the owner gave when it was closed. Contract: docs/dashboard.md.
export const ANSWERS = ['yes', 'no', 'wait', 'change']
export const FROM = ['recommendation', 'owner']

export const text = value => typeof value === 'string' && value.trim() !== ''
export const only = (object, keys, where) => {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(`${where} must be an object`)
  const extra = Object.keys(object).filter(key => !keys.includes(key))
  if (extra.length) throw new Error(`${where} has an unknown key: ${extra.join(', ')} (allowed: ${keys.join(', ')})`)
}
const texts = (list, least) => Array.isArray(list) && list.length >= least && list.every(text)

function decision(entry, where) {
  only(entry, ['title', 'now', 'change', 'recommend', 'reason', 'source', 'ifRejected', 'files', 'options'], where)
  for (const key of ['title', 'now', 'change']) if (!text(entry[key])) throw new Error(`${where}.${key} must be text`)
  if (!ANSWERS.includes(entry.recommend)) throw new Error(`${where}.recommend must be one of ${ANSWERS.join(', ')}`)
  if (!text(entry.reason)) throw new Error(`${where}.reason must be text`)
  for (const key of ['source', 'ifRejected']) if (entry[key] !== undefined && !text(entry[key])) throw new Error(`${where}.${key} must be text when given`)
  if (entry.files !== undefined && !texts(entry.files, 1)) throw new Error(`${where}.files must be a list of paths, at least one`)
  if (entry.options !== undefined && !texts(entry.options, 2)) throw new Error(`${where}.options must be a list of at least two choices`)
  const trim = key => entry[key] !== undefined && { [key]: typeof entry[key] === 'string' ? entry[key].trim() : entry[key].map(value => value.trim()) }
  return {
    title: entry.title.trim(), now: entry.now.trim(), change: entry.change.trim(), recommend: entry.recommend, reason: entry.reason.trim(),
    ...trim('source'), ...trim('ifRejected'), ...trim('files'), ...trim('options'),
  }
}

export function checkDecisions(list) {
  if (!Array.isArray(list) || !list.length) throw new Error('decisions must be a list with at least one item')
  return list.map((entry, i) => decision(entry, `decisions[${i}]`))
}

// An item with options takes free text; any other item one of ANSWERS.
const fits = (item, answer) => ANSWERS.includes(answer) || (item.options !== undefined && text(answer))

export function checkOutcomes(outcomes, decisions) {
  const numbers = decisions.map((_, i) => i + 1)
  if (!Array.isArray(outcomes) || outcomes.length !== numbers.length || outcomes.some((outcome, i) => outcome?.number !== numbers[i]))
    throw new Error(`outcomes must give items 1 to ${decisions.length} in order`)
  return outcomes.map((outcome, i) => {
    only(outcome, ['number', 'answer', 'from'], `outcomes[${i}]`)
    if (!fits(decisions[i], outcome.answer)) throw new Error(`outcomes[${i}].answer must be ${ANSWERS.slice(0, -1).join(', ')} or change${decisions[i].options ? ', or free text' : ''}`)
    if (!FROM.includes(outcome.from)) throw new Error(`outcomes[${i}].from must be ${FROM.join(' or ')}`)
    return { number: outcome.number, answer: outcome.answer, from: outcome.from }
  })
}

// `--answer` values -> Map number -> answer. A value may hold several items, "1=yes,2=bulk writes, then audit":
// it splits only at a comma followed by <number>=, so free text keeps its own commas.
export function parseAnswers(values) {
  const answers = new Map()
  for (const part of values.flatMap(value => value.split(/,(?=\s*\d+=)/))) {
    const found = /^\s*(\d+)=(.*)$/s.exec(part)
    if (!found || !found[2].trim()) throw new Error(`--answer takes <number>=<answer>, found "${part}"`)
    const number = Number(found[1])
    if (answers.has(number)) throw new Error(`item ${number} is answered twice`)
    const answer = found[2].trim()
    // The page shows the answers capitalised: "Yes" is yes, also on an item that takes free text.
    answers.set(number, ANSWERS.includes(answer.toLowerCase()) ? answer.toLowerCase() : answer)
  }
  return answers
}

// The outcome of every item: the owner's answer where given, else the recommendation when `accept`.
export function resolveOutcomes(decisions, answers, accept) {
  for (const [number, answer] of answers) {
    if (number < 1 || number > decisions.length) throw new Error(`there is no item ${number}; this decision has ${decisions.length}`)
    if (!fits(decisions[number - 1], answer)) throw new Error(`item ${number} takes ${ANSWERS.slice(0, -1).join(', ')} or change${decisions[number - 1].options ? ', or free text' : ''}, found "${answer}"`)
  }
  const missing = decisions.map((_, i) => i + 1).filter(number => !answers.has(number) && !accept)
  if (missing.length) throw new Error(`no outcome for item${missing.length > 1 ? 's' : ''} ${missing.join(', ')}: give --accept or --answer <number>=<answer>`)
  return decisions.map((item, i) => (answers.has(i + 1)
    ? { number: i + 1, answer: answers.get(i + 1), from: 'owner' }
    : { number: i + 1, answer: item.recommend, from: 'recommendation' }))
}
