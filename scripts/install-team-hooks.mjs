#!/usr/bin/env node
// Registers the hooks a Router/Worker team gained after it went live, in the .claude/settings.json of a live
// Router/Worker team: the owner-todo hook (scripts/hooks/owner-todo-answer.mjs), the command-exit hook
// (scripts/hooks/rw-command-exit.mjs) and the large-output hook (scripts/hooks/pm-large-output.mjs). Only what is
// missing is added; every other setting is kept. pin-kit.sh runs it; a team in another mode is left alone.
//
// Usage: node kit/scripts/install-team-hooks.mjs [--check] ROOT
//   --check  writes nothing; exit 1 and one line when a hook is missing.
import { readFileSync, writeFileSync, renameSync, lstatSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { settingsGap, hookGap } from '../src/router-worker/write-boundary.mjs'
import { hasTodoHook, withTodoHook } from '../src/router-worker/todo-hook.mjs'
import { hasExitHook, withExitHook } from '../src/router-worker/exit-hook.mjs'
import { hasPrintHook, withPrintHook } from '../src/router-worker/print-hook.mjs'

const SETTINGS = '.claude/settings.json'
const HOOKS = [
  { name: 'the owner-todo hook', where: 'hooks.UserPromptSubmit', path: fileURLToPath(new URL('./hooks/owner-todo-answer.mjs', import.meta.url)), has: hasTodoHook, add: withTodoHook },
  { name: 'the command-exit hook', where: 'hooks.PostToolUse, hooks.PostToolUseFailure', path: fileURLToPath(new URL('./hooks/rw-command-exit.mjs', import.meta.url)), has: hasExitHook, add: withExitHook },
  { name: 'the large-output hook', where: 'hooks.PostToolUse', path: fileURLToPath(new URL('./hooks/pm-large-output.mjs', import.meta.url)), has: hasPrintHook, add: withPrintHook },
]

const liveRouterWorker = root => {
  try { const mode = JSON.parse(readFileSync(join(root, 'profiles/team-mode.json'), 'utf8')); return mode?.mode === 'router-worker' && mode.status === 'live' } catch { return false }
}

function install(root, check) {
  if (!liveRouterWorker(root)) return { code: 0, line: 'SKIP - team hooks: the team is not a live Router/Worker team' }
  const gap = settingsGap(root) ?? HOOKS.map(hook => hookGap(hook.path)).find(Boolean)
  if (gap) return { code: 1, line: `FAIL - team hooks: ${gap}; fix it by hand, then run this again` }
  const path = join(root, SETTINGS), settings = lstatSync(path, { throwIfNoEntry: false }) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  const missing = HOOKS.filter(hook => !hook.has(settings, hook.path))
  if (!missing.length) return { code: 0, line: `SKIP - ${SETTINGS}: the owner-todo, command-exit and large-output hooks are registered` }
  if (check) return { code: 1, line: `MISSING - ${SETTINGS}: ${missing.map(hook => `${hook.name} (${hook.where})`).join(', ')}` }
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.team-hooks-tmp.${process.pid}`
  writeFileSync(tmp, JSON.stringify(missing.reduce((next, hook) => hook.add(next, hook.path), settings), null, 2) + '\n')
  renameSync(tmp, path)
  return { code: 0, line: `DONE - ${SETTINGS}: registered ${missing.map(hook => hook.name).join(', ')}; ${missing.length > 1 ? 'they run' : 'it runs'} from the next session` }
}

const args = process.argv.slice(2), check = args[0] === '--check', rest = check ? args.slice(1) : args
if (rest.length !== 1 || rest[0].startsWith('-')) {
  console.log('FAIL - args: usage: install-team-hooks.mjs [--check] ROOT')
  process.exitCode = 1
} else {
  const { code, line } = install(rest[0], check)
  console.log(line)
  process.exitCode = code
}
