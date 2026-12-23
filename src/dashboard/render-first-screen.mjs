// The first screen (first-screen.mjs) -> HTML: one tile per figure. Draws only; every word comes from strings.mjs.
import { STRINGS } from './strings.mjs'
import { esc } from './escape.mjs'
import { icon } from './icons.mjs'
import { reviewYieldBlock } from './render-review-yield.mjs'

const S = STRINGS.first
const int = n => new Intl.NumberFormat('en-US').format(n)
const decimal = n => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n)
const percent = n => `${Math.round(n * 100)}%`
const FORMAT = { tokens: int, firstPass: percent, systemShare: percent, todos: decimal }

const value = text => `<strong class="figure-value num">${text}</strong>`
const unknownValue = reason => `<strong class="figure-value na" title="${esc(reason)}">${S.unknown}</strong><span class="na-reason">${esc(reason)}</span>`
const trendSpan = trend => (trend ? `<span class="figure-trend" data-trend="${trend}">${S.trend[trend]}</span>` : '')

const wasSide = (side, format) => (side.value === null ? `<span title="${esc(side.reason)}">${S.was} ${S.unknown.toLowerCase()}</span>` : `${S.was} ${format(side.value)}`)

function was(fig, format) {
  const before = fig.baseline ? wasSide(fig.baseline, format) : S.noBaseline
  return `<span class="muted"><span class="figure-was">${before}${fig.trend ? ' · ' : ''}</span>${trendSpan(fig.trend)}</span>`
}

const DETAIL = {
  tokens: side => {
    const part = (entry, label, format) => (entry.value === null ? `<span title="${esc(entry.reason)}">${label} ${S.unknown.toLowerCase()}</span>` : `${format(entry.value)} ${label}`)
    return `${S.perTicket}: ${[part(side.scale.calls, S.calls, decimal), part(side.scale.output, S.output, int), part(side.scale.cacheRead, S.cacheRead, int)].join(' · ')}`
  },
  firstPass: side => (side.reasons.length ? `${S.notFirst}: ${side.reasons.map(entry => `${esc(entry.reason)} (${int(entry.tickets)})`).join(', ')}` : ''),
  systemShare: side => S.ofFindings(int(side.system), int(side.total)),
  todos: side => S.raised(int(side.raised), int(side.runs)),
}

function plainTile(fig) {
  const format = FORMAT[fig.id], side = fig.current
  const main = side.value === null ? unknownValue(side.reason) : value(format(side.value))
  const detail = [side.value === null ? '' : DETAIL[fig.id](side), fig.pending ? S.pending(int(fig.pending)) : ''].filter(Boolean).join(' · ')
  return `${main}${was(fig, format)}${detail ? `<span class="figure-detail muted">${detail}</span>` : ''}`
}

// Two counts, each against its own baseline; the trend weighs both per business run.
function exceptionsTile(fig) {
  const count = (key, label) => {
    const covered = period => (period[key].value !== null && period[key].of < period.runs ? ` ${S.ofKnown(int(period[key].of), int(period.runs))}` : '')
    const side = fig.current[key], before = fig.baseline ? ` <span class="muted figure-was">(${wasSide(fig.baseline[key], int)}${covered(fig.baseline)})</span>` : ''
    const partial = covered(fig.current) && `<span class="muted figure-detail">${covered(fig.current)}</span>`
    return side.value === null ? `<span class="figure-count">${unknownValue(side.reason)}<span class="muted">${label}</span>${before}</span>`
      : `<span class="figure-count">${value(int(side.value))}<span class="muted">${label}</span>${partial}${before}</span>`
  }
  return `${count('unverified', S.unverified)}${count('notMetered', S.notMetered)}${fig.baseline ? trendSpan(fig.trend) : `<span class="muted figure-was">${S.noBaseline}</span>`}`
}

const tile = fig => `<div class="figure" data-figure="${fig.id}"><span class="stat-label">${S.figure[fig.id]}</span>${fig.id === 'exceptions' ? exceptionsTile(fig) : plainTile(fig)}</div>`

export function firstScreenSection(screen, reviewYield) {
  const reviewers = reviewYieldBlock(reviewYield)
  if (screen.problem) return `<section class="first-screen" aria-label="${S.title}"><h2 class="section-label">${S.title}</h2><p class="muted">${esc(S.failed(screen.problem))}</p>${reviewers}</section>`
  const { periods } = screen
  if (!periods) return `<section class="first-screen" aria-label="${S.title}"><h2 class="section-label">${S.title}</h2><p class="muted">${S.none}</p>${reviewers}</section>`
  const head = `${S.title} · ${esc(S.period(int(periods.current.runs), periods.current.from, periods.baseline && int(periods.baseline.runs)))}`
  // Sent open, for a page without the script; client.js closes it, and data-figures alone says which (style.css).
  return `<section class="first-screen" data-figures="open" aria-label="${S.title}"><h2 class="section-label"><button class="figures-toggle" data-figures-toggle aria-expanded="true" aria-controls="figures">${icon('chevron-right')}<span>${head}</span></button></h2><div class="figures" id="figures">${screen.figures.map(tile).join('')}${reviewers}</div></section>`
}
