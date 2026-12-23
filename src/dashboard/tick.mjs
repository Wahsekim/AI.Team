// The text of a time, for the server (render.mjs) and for the page, which gets these same functions as source.
// So each uses only its arguments and the other one.

export function duration(ms, ticking = false) {
  const total = Math.round(ms / 1000), h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60
  if (h) return `${h} h ${m} min${ticking ? ` ${s} s` : ''}`
  return m ? `${m} min ${s} s` : `${s} s`
}

// kind 'up' counts from `at`, 'down' counts to it and then reads `passed`; `at` and `now` are epoch ms.
export function tickText(kind, at, now, passed) {
  if (kind === 'down') return at > now ? `in ${duration(at - now, true)}` : passed
  return duration(Math.max(0, now - at), true)
}

export const TICK_SCRIPT = `${duration}\n${tickText}\n`
