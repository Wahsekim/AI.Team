// One instance -> its page. The last resort stands here: whatever no batch's own containment took still leaves a page that says why.
import { collect } from './collect.mjs'
import { render, unshownPage } from './render.mjs'
import { contain } from './contain.mjs'

export function page(inst, opts = {}, { refresh = null } = {}) {
  const { report } = opts
  return contain(report, 'The dashboard', () => render(collect(inst, opts), { refresh, report }), problem => unshownPage(problem, { ...opts, refresh }))
}
