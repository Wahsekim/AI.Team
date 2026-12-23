// One batch the page cannot show never takes the page down: it is named with its error, and the rest is drawn without it.
import { unavailable } from './model.mjs'

// `report` gets what the page has no room for, the error with its stack.
export function contain(report, folder, build, instead) {
  try { return build() } catch (error) {
    report?.(folder, error)
    return instead(`${folder} cannot be shown: ${error.message}`)
  }
}

// The list of batches with the reason added to the entry of the one that cannot be shown.
export const withProblem = (history, folder, problem) => history.map(entry => (entry.folder === folder ? { ...entry, unread: [...entry.unread, problem] } : entry))

export const unshownBatch = ({ runId, folder, unread }, problem) => ({
  runId, folder, phase: 'unknown', openedAt: null, halt: null, tickets: null, passed: null, commits: null, tokens: unavailable(null), status: { problem }, unread,
})
