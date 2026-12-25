// The account's plan limits, as scripts/quota-statusline.mjs samples them from
// Claude Code's statusline JSON. The quota is account-wide: one file per instance.
//
// The file holds one of two shapes, told apart by `source`:
//   { source: 'wired' | 'declined', decided_at }   the owner's answer, before any sample
//   { sampled_at, windows, ... }                    a sample (`source: 'statusline'` when the script wrote it)
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { available, isTime, stale, unavailable, notApplicable } from './model.mjs'

export const QUOTA_FILE = '.claude/quota.json'
const STALE_MS = 5 * 60 * 1000
const WINDOWS = ['five_hour', 'seven_day']

export const QUOTA_SCRIPT = fileURLToPath(new URL('../../scripts/quota-statusline.mjs', import.meta.url))
export const shellQuote = text => `'${text.replaceAll("'", "'\\''")}'`
// Absolute paths, so the owner can paste either command into a terminal in any folder.
const answer = (verb, inst) => `node ${shellQuote(QUOTA_SCRIPT)} ${verb} --instance ${shellQuote(resolve(inst))}`
const undecided = inst => unavailable(`not set up: run ${answer('install', inst)} to show the plan limits, or ${answer('decline', inst)} to remove this band (docs/dashboard.md, Quota)`)
const DECIDED = {
  wired: unavailable('wired, no sample yet: waiting for the first reply of a Claude Code session started in the instance folder'),
  declined: notApplicable('the owner declined the plan limits (scripts/quota-statusline.mjs decline)'),
}

// Epoch seconds or an ISO string; null when the file gives none, undefined when what it gives is no time.
function resetOf(value) {
  if (value === undefined || value === null) return null
  const at = typeof value === 'number' ? new Date(value * 1000) : null
  if (at) return Number.isNaN(at.getTime()) ? undefined : at.toISOString()
  return isTime(value) ? value : undefined
}

// `path` is --quota; without it the instance's own file, which the statusline script writes.
export function readQuota(inst, path, now) {
  const file = path ?? join(inst, QUOTA_FILE)
  if (!path && !existsSync(file)) return undecided(inst)
  const unread = why => unavailable(`quota file unreadable: ${path ?? QUOTA_FILE}: ${why}`)
  let raw
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { return unread(error.message) }
  if (typeof raw?.source === 'string' && Object.hasOwn(DECIDED, raw.source)) return DECIDED[raw.source]
  if (!isTime(raw?.sampled_at)) return unread('sampled_at is not a time')
  const sampledAt = Date.parse(raw.sampled_at)
  const windows = WINDOWS.flatMap(key => {
    const w = raw.windows?.[key]
    if (!w || !Number.isFinite(w.used_percentage) || w.used_percentage < 0 || w.used_percentage > 100) return []
    return [{ key, usedPercentage: w.used_percentage, resetsAt: resetOf(w.resets_at) }]
  })
  if (!windows.length) return unread('no valid window')
  const untimed = windows.find(w => w.resetsAt === undefined)
  if (untimed) return unread(`resets_at of ${untimed.key} is not a time`)
  const value = { accountId: raw.account_id ?? null, sampledAt: new Date(sampledAt).toISOString(), windows }
  const source = path ? 'quota file (--quota)' : QUOTA_FILE
  return now - sampledAt > STALE_MS ? stale(value, source, `sampled more than ${STALE_MS / 60000} min before collection`) : available(value, source)
}
