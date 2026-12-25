// How the page groups and orders the open to-dos. Contract: docs/dashboard.md, "Owner to-do".
const ENVIRONMENT_KINDS = ['environment', 'security', 'password']

// An earlier kit wrote its "Nothing waits: ..." notes without the flag.
const waits = block => block.waits !== false && !block.note?.startsWith('Nothing waits:')
export const waitingBlocks = todo => todo.blocks.filter(waits)
export const holdsWork = todo => waitingBlocks(todo).length > 0
// What the page names as blocked: the first entry that waits, or the note that says nothing does.
export const firstBlock = todo => waitingBlocks(todo)[0] ?? todo.blocks[0]

// What the kit raised is Kit before its kind is read: a change of the team's limits has kind security.
export function areaOf(todo) {
  if (todo.area) return todo.area
  if (todo.source || todo.kind === 'escalation') return 'kit'
  return ENVIRONMENT_KINDS.includes(todo.kind) ? 'environment' : 'project'
}

// In either direction a to-do without a time comes last; equal times keep the order given.
const byTime = direction => (a, b) => {
  if (!a.askedAt || !b.askedAt) return Number(!a.askedAt) - Number(!b.askedAt)
  return direction * (Date.parse(a.askedAt) - Date.parse(b.askedAt))
}
const oldestFirst = byTime(1)

export const newestFirst = todos => [...todos].sort(byTime(-1))

// `now`: the numbers of the to-dos that hold a step of the shown batch.
export function priorityFirst(todos, now) {
  const rank = todo => (now.has(todo.id) ? 0 : holdsWork(todo) ? 1 : 2)
  return [...todos].sort((a, b) => rank(a) - rank(b) || oldestFirst(a, b))
}
