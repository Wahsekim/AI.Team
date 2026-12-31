// The reviewer table (review-yield.mjs) -> HTML. Draws only; every word comes from strings.mjs.
import { STRINGS } from './strings.mjs'
import { esc } from './escape.mjs'

const S = STRINGS.first.yield
const NONE = '–'
const int = n => new Intl.NumberFormat('en-US').format(n)
const named = text => text[0].toUpperCase() + text.slice(1)
const beside = (value, n, words) => (n ? `${value}<span class="muted">, ${words(n)}</span>` : value)

function rowHtml(row) {
  const cells = [
    beside(int(row.calls), row.notObtained, S.notObtained),
    beside(row.tokens === null ? NONE : int(row.tokens), row.unmeasured, S.unmeasured),
    beside(int(row.raised), row.low, S.low),
    beside(row.upheld === null ? `<span class="muted">${S.notRecorded}</span>` : int(row.upheld), row.pending, S.pending[row.kind]),
    row.perUpheld === null ? NONE : `${row.unmeasured ? `${S.atLeast} ` : ''}${int(row.perUpheld)}`,
  ]
  return `<tr data-yield="${esc(row.reviewer)}"><th scope="row">${esc(named(row.reviewer))}${row.external ? `<span class="muted">, ${S.external}</span>` : ''}</th><td>${S.kind[row.kind]}</td>${cells.map(cell => `<td class="num">${cell}</td>`).join('')}</tr>`
}

const headed = (columns, rows) => `<div class="yield-scroll"><table><thead><tr>${columns.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
const concernHtml = entry => `<tr data-concern><th scope="row">${esc(entry.runId)}</th><td>${esc(entry.ticket)}</td><td>${esc(named(entry.reviewer))}</td><td style="width:100%;white-space:normal;overflow-wrap:anywhere">${esc(entry.finding)}</td></tr>`
const inPartsHtml = review => `<tr data-in-parts><th scope="row">${esc(review.id)}</th><td>${esc(named(review.reviewer))}</td>${[
  beside(int(review.parts), review.left, S.inParts.left),
  beside(int(review.calls), review.failed, S.inParts.failed),
  beside(review.tokens === null ? NONE : `${review.unmeasured ? `${S.atLeast} ` : ''}${int(review.tokens)}`, review.unmeasured, S.unmeasured),
].map(cell => `<td class="num">${cell}</td>`).join('')}</tr>`

export function reviewYieldBlock({ rows, inParts = [], problems, concerns = [] }) {
  if (!rows.length && !inParts.length && !problems.length && !concerns.length) return ''
  const table = rows.length ? headed(S.columns, rows.map(rowHtml)) : ''
  const split = inParts.length ? `<div class="section-label">${S.inParts.title}</div>${headed(S.inParts.columns, inParts.map(inPartsHtml))}` : ''
  const open = concerns.length ? `<div class="section-label">${S.concerns.title(concerns.length)}</div>${headed(S.concerns.columns, concerns.map(concernHtml))}` : ''
  const notes = [...(rows.length ? [S.upheld] : []), ...(rows.some(row => row.external) ? [S.externalUnit] : []), ...(concerns.length ? [S.concerns.note] : []), ...(problems.length ? [S.problems(problems.map(esc).join(', '))] : [])]
  return `<div class="review-yield"><div class="section-label">${S.title}</div>${table}${split}${open}<div class="muted">${notes.map(note => `<p>${note}</p>`).join('')}</div></div>`
}
