// The account's plan limits, as scripts/quota-statusline.mjs samples them from
// Claude Code's statusline JSON. The quota is account-wide: one file per instance.
//
// The file holds one of two shapes, told apart by `source`:
//   { source: 'wired' | 'declined', decided_at }   the owner's answer, before any sample
//   { sampled_at, windows, ... }                    a sample (`source: 'statusline'` when the script wrote it)
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { available, stale, unavailable, notApplicable } from './model.mjs'

export const QUOTA_FILE = '.claude/quota.json'
const STALE_MS = 5 * 60 * 1000
const WINDOWS = ['five_hour', 'seven_day']

const UNDECIDED = unavailable('not set up: run scripts/quota-statusline.mjs install to show the plan limits, or scripts/quota-statusline.mjs decline to remove this band (docs/dashboard.md, Quota)')
const DECIDED = {
  wired: unavailable('wired, no sample yet: waiting for the first reply of a Claude Code session started in the instance folder'),
  declined: notApplicable('the owner declined the plan limits (scripts/quota-statusline.mjs decline)'),
}

// `path` is --quota; without it the instance's own file, which the statusline script writes.
export function readQuota(inst, path, now) {
  const file = path ?? join(inst, QUOTA_FILE)
  if (!path && !existsSync(file)) return UNDECIDED
  let raw
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { return unavailable(`quota file unreadable: ${error.message}`) }
  if (Object.hasOwn(DECIDED, raw?.source)) return DECIDED[raw.source]
  const sampledAt = Date.parse(raw?.sampled_at)
  if (!Number.isFinite(sampledAt)) return unavailable('quota file has no valid sampled_at')
  const windows = WINDOWS.flatMap(key => {
    const w = raw.windows?.[key]
    if (!w || !Number.isFinite(w.used_percentage) || w.used_percentage < 0 || w.used_percentage > 100) return []
    const resets = typeof w.resets_at === 'number' ? new Date(w.resets_at * 1000).toISOString() : Number.isFinite(Date.parse(w.resets_at)) ? w.resets_at : null
    return [{ key, usedPercentage: w.used_percentage, resetsAt: resets }]
  })
  if (!windows.length) return unavailable('quota file has no valid window')
  const value = { accountId: raw.account_id ?? null, sampledAt: new Date(sampledAt).toISOString(), windows }
  const source = path ? 'quota file (--quota)' : QUOTA_FILE
  return now - sampledAt > STALE_MS ? stale(value, source, `sampled more than ${STALE_MS / 60000} min before collection`) : available(value, source)
}
