#!/usr/bin/env node
// Registers the owner-todo hook (scripts/hooks/owner-todo-answer.mjs) in the .claude/settings.json of a live
// Router/Worker team that went live before the switch registered it. Only what is missing is added; every other
// setting is kept. pin-kit.sh runs it; a team in another mode is left alone.
//
// Usage: node kit/scripts/install-todo-hook.mjs [--check] ROOT
//   --check  writes nothing; exit 1 and one line when the hook is missing.
import { readFileSync, writeFileSync, renameSync, lstatSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { settingsGap, hookGap } from '../src/router-worker/write-boundary.mjs'
import { hasTodoHook, withTodoHook } from '../src/router-worker/todo-hook.mjs'

const SETTINGS = '.claude/settings.json'
const HOOK = fileURLToPath(new URL('./hooks/owner-todo-answer.mjs', import.meta.url))

const liveRouterWorker = root => {
  try { const mode = JSON.parse(readFileSync(join(root, 'profiles/team-mode.json'), 'utf8')); return mode?.mode === 'router-worker' && mode.status === 'live' } catch { return false }
}

function install(root, check) {
  if (!liveRouterWorker(root)) return { code: 0, line: 'SKIP - owner-todo hook: the team is not a live Router/Worker team' }
  const gap = settingsGap(root) ?? hookGap(HOOK)
  if (gap) return { code: 1, line: `FAIL - owner-todo hook: ${gap}; fix it by hand, then run this again` }
  const path = join(root, SETTINGS), settings = lstatSync(path, { throwIfNoEntry: false }) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  if (hasTodoHook(settings, HOOK)) return { code: 0, line: `SKIP - ${SETTINGS}: the owner-todo hook is registered` }
  if (check) return { code: 1, line: `MISSING - ${SETTINGS}: hooks.UserPromptSubmit owner-todo-answer.mjs` }
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.todo-hook-tmp.${process.pid}`
  writeFileSync(tmp, JSON.stringify(withTodoHook(settings, HOOK), null, 2) + '\n')
  renameSync(tmp, path)
  return { code: 0, line: `DONE - ${SETTINGS}: registered the owner-todo hook; it runs from the next session` }
}

const args = process.argv.slice(2), check = args[0] === '--check', rest = check ? args.slice(1) : args
if (rest.length !== 1 || rest[0].startsWith('-')) {
  console.log('FAIL - args: usage: install-todo-hook.mjs [--check] ROOT')
  process.exitCode = 1
} else {
  const { code, line } = install(rest[0], check)
  console.log(line)
  process.exitCode = code
}
