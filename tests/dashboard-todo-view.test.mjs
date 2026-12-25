// The owner to-do list of the page: lock mark, areas, the two orders and the filter. Synthetic to-dos only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { collect } from '../src/dashboard/collect.mjs'
import { available } from '../src/dashboard/model.mjs'
import { render } from '../src/dashboard/render.mjs'
import { checkItem } from '../src/dashboard/todo.mjs'
import { areaOf, holdsWork, newestFirst, priorityFirst } from '../src/dashboard/todo-view.mjs'

const FIXTURE = fileURLToPath(new URL('./fixtures/dashboard/rw-instance', import.meta.url))
const CLIENT = readFileSync(new URL('../src/dashboard/client.js', import.meta.url), 'utf8')
const OPTS = { now: new Date('2026-11-24T18:00:00Z'), timezone: 'UTC' }
const at = day => `2026-11-${day}T09:00:00.000Z`
const INPUT = { kind: 'other', title: 'Choose a name', why: 'Only the owner can.', blocks: [{ note: 'nothing waits', waits: false }], steps: [{ text: 'Choose.' }] }
const todo = (id, more) => ({ id, ...INPUT, title: `To-do ${id}`, askedAt: at(10 + Number(id)), doneAt: null, ...more })
const page = (todos, escalations = []) => render({ ...collect(FIXTURE, OPTS), todos: available(todos, 'test'), escalations: available(escalations, 'test') })
const items = html => new Map(html.split(/(?=<div class="todo-item)/).slice(1).map(part => [/data-todo-item="(\w+)"/.exec(part)[1], part]))
const ids = todos => todos.map(item => item.id)

const LOCK = /<span class="todo-lock" role="img" aria-label="Blocks work"><svg/
const HERE = { blocks: [{ ticket: 'T-1', step: 'exec' }] }, ELSEWHERE = { blocks: [{ ticket: 'T-9', step: 'check' }] }

test('a to-do takes an area of the three, and another value is refused with their names', () => {
  for (const area of ['project', 'environment', 'kit']) assert.equal(checkItem({ ...INPUT, area }).area, area)
  assert.ok(!('area' in checkItem(INPUT)), 'none is stored when none is given')
  for (const area of ['Kit', '', null, 'other']) assert.throws(() => checkItem({ ...INPUT, area }), /area must be one of project, environment, kit/)
})

test('a to-do without an area gets one from what recorded it and from its kind', () => {
  const source = { kind: 'limits-not-confirmed', id: 'a1' }
  const cases = [
    [{ kind: 'environment' }, 'environment'], [{ kind: 'security' }, 'environment'], [{ kind: 'password' }, 'environment'],
    [{ kind: 'other' }, 'project'], [{ kind: 'decision' }, 'project'],
    [{ kind: 'escalation' }, 'kit'], [{ kind: 'decision', source }, 'kit'], [{ kind: 'security', source }, 'kit'],
    [{ kind: 'password', area: 'project' }, 'project'], [{ kind: 'decision', source, area: 'environment' }, 'environment'],
  ]
  for (const [item, area] of cases) assert.equal(areaOf(item), area, JSON.stringify(item))
})

test('a to-do holds the lock unless its blocks are one note marked as holding nothing', () => {
  const html = items(page([todo(1, HERE), todo(2), todo(3, { blocks: [{ step: 'review' }, { note: 'Every command of the team' }] }), todo(4, { blocks: [{ note: 'Every command of the team' }] })]))
  for (const [id, locked] of [['1', true], ['2', false], ['3', true], ['4', true]]) {
    const [head, detail] = html.get(id).split('class="todo-detail"')
    assert.deepEqual([LOCK.test(head), LOCK.test(detail)], [locked, locked], `to-do ${id}`)
  }
  assert.deepEqual([holdsWork(todo(1, HERE)), holdsWork(todo(2)), holdsWork(todo(4, { blocks: [{ note: 'the next batch' }] }))], [true, false, true])
  assert.match(html.get('2'), /<span class="todo-blocks">nothing waits<\/span>/, 'a note that holds nothing is not announced as blocking')
  assert.match(html.get('4'), /<span class="todo-blocks">Blocks Every command of the team<\/span>/)
})

test('a "Nothing waits" note an earlier kit wrote without the flag shows no lock and is not announced as blocking', () => {
  const EARLIER = ['Nothing waits: the next batch runs under the limits as they are', 'Nothing waits: the next batch runs either way']
  const html = items(page(EARLIER.map((note, at) => todo(at + 1, { blocks: [{ note }] }))))
  for (const [at, note] of EARLIER.entries()) {
    const id = String(at + 1), [head, detail] = html.get(id).split('class="todo-detail"')
    assert.deepEqual([LOCK.test(head), LOCK.test(detail), holdsWork(todo(at + 1, { blocks: [{ note }] }))], [false, false, false], note)
    assert.ok(html.get(id).includes(`<span class="todo-blocks">${note}</span>`), 'the note stands without "Blocks" before it')
    assert.doesNotMatch(detail, /Blocked until done/)
  }
})

test('beside a step that waits, such a note of an earlier kit is not shown as what the to-do blocks', () => {
  const NOTE = 'Nothing waits: the next batch runs either way', html = items(page([todo(1, { blocks: [{ note: NOTE }, { note: 'Every command of the team' }] })]))
  const [head, detail] = html.get('1').split('class="todo-detail"')
  assert.match(head, LOCK); assert.ok(head.includes('<span class="todo-blocks">Blocks Every command of the team</span>'))
  assert.match(detail, /Blocked until done/); assert.ok(!html.get('1').includes(NOTE))
  const held = page([todo(1, ELSEWHERE), todo(2, { blocks: [{ note: NOTE }, ...HERE.blocks] })])
  assert.deepEqual([...items(held).keys()], ['2', '1'], 'the step it holds in the batch shown puts it first')
  assert.match(items(held).get('2'), /^<div class="todo-item now"/)
})

test('a note may say that nothing waits, and only a note may', () => {
  assert.deepEqual(checkItem({ ...INPUT, blocks: [{ note: ' later ', waits: false }] }).blocks, [{ note: 'later', waits: false }])
  for (const blocks of [[{ note: 'later', waits: false }, { ticket: 'T-1', step: 'exec' }], [{ step: 'review' }, { note: 'later', waits: false }], [{ note: 'later', waits: false }, { note: 'the next batch' }]])
    assert.throws(() => checkItem({ ...INPUT, blocks }), /a note with "waits": false must be the only entry of blocks/, JSON.stringify(blocks))
  for (const entry of [{ note: 'later', waits: true }, { note: 'later', waits: 'no' }, { step: 'review', waits: false }, { ticket: 'T-1', step: 'exec', waits: false }])
    assert.throws(() => checkItem({ ...INPUT, blocks: [entry] }), /blocks\[0\] must be one of/, JSON.stringify(entry))
})

test('priority puts what waits now first, then what holds work, then the rest, each oldest first', () => {
  const todos = [todo('E1', { askedAt: null }), todo(1), todo(5, ELSEWHERE), todo(4, HERE), todo(3, HERE), todo(2, ELSEWHERE), todo(6, { askedAt: at('01') })]
  const before = structuredClone(todos)
  assert.deepEqual(ids(priorityFirst(todos, new Set([3, 4]))), [3, 4, 2, 5, 6, 1, 'E1'])
  assert.deepEqual(ids(newestFirst(todos)), [5, 4, 3, 2, 1, 6, 'E1'], 'one without a time comes last')
  assert.deepEqual(todos, before)
})

test('the list shows the priority order, the place of each item in the other one, its area, and the count of each area', () => {
  const html = page([todo(1), todo(2, ELSEWHERE), todo(3, { ...HERE, kind: 'environment' }), todo(4, { source: { kind: 'boundary-rebuild', id: 'x' } })])
  assert.deepEqual([...items(html).keys()], ['3', '2', '1', '4'])
  assert.deepEqual([...items(html).values()].map(part => /data-newest="(\d+)"/.exec(part)[1]), ['1', '2', '3', '0'])
  assert.deepEqual([...items(html).values()].map(part => /data-area="(\w+)"/.exec(part)[1]), ['environment', 'project', 'project', 'kit'])
  assert.match(items(html).get('4'), /<span class="todo-area">Kit<\/span>/)
  assert.doesNotMatch(items(html).get('3'), /class="todo-area"/, 'the kind already says Environment')
  const filters = [...html.matchAll(/<button class="todo-filter[^"]*" data-todo-area="(\w+)"[^>]*>(\w+) <span class="num">(\d+)<\/span>/g)].map(found => found.slice(1))
  assert.deepEqual(filters, [['all', 'All', '4'], ['project', 'Project', '2'], ['environment', 'Environment', '1'], ['kit', 'Kit', '1']])
  assert.match(html, /<option value="priority">Priority<\/option><option value="newest">Newest<\/option>/)
})

test('an area without a to-do cannot be chosen, and a single to-do has no controls', () => {
  assert.match(page([todo(1), todo(2)]), /data-todo-area="kit" aria-pressed="false" disabled>/)
  assert.doesNotMatch(page([todo(1)]), /class="todo-controls"/)
})

// client.js with a stand-in for the parts of the page the list uses.
function openList(html, hash = '') {
  const handlers = {}, address = { hash }, root = { dataset: {} }
  const element = dataset => {
    const el = { dataset, attributes: {}, classes: new Set(), hidden: false, setAttribute: (name, value) => { el.attributes[name] = value } }
    el.classList = { toggle: (name, on) => (on ? el.classes.add(name) : el.classes.delete(name)) }
    return el
  }
  const inList = [...items(html)].map(([id, part]) => {
    const item = element({ todoItem: id, newest: /data-newest="(\d+)"/.exec(part)[1], area: /data-area="(\w+)"/.exec(part)[1] })
    const parts = { '.todo-head': element({}), '.todo-detail': element({}) }
    parts['.todo-head'].closest = selector => ({ '.todo-head': parts['.todo-head'], '[data-todo-item]': item })[selector] ?? null
    return Object.assign(item, { querySelector: selector => parts[selector] })
  })
  const list = { append: (...moved) => { inList.splice(0, inList.length, ...inList.filter(item => !moved.includes(item)), ...moved) } }
  const filters = [...html.matchAll(/data-todo-area="(\w+)"[^>]*?( disabled)?>/g)].map(([, todoArea, disabled]) => {
    const button = Object.assign(element({ todoArea }), { disabled: Boolean(disabled), closest: selector => (selector === '[data-todo-area]' ? button : null) })
    return button
  })
  const sort = Object.assign(element({}), { value: 'priority', closest: selector => (selector === '[data-todo-sort]' ? sort : null) })
  const card = id => { const button = Object.assign(element({ selectNode: '0.exec', openTodo: id }), { closest: selector => (selector === '[data-select-node]' ? button : null) }); return button }
  const one = {
    '.dash': () => ({ dataset: { run: '' } }), '.todo-list': () => list, '[data-todo-sort]': () => sort,
    '[data-todo-item]': () => inList[0], '[data-todo-item]:not([hidden])': () => inList.find(item => !item.hidden),
    '[data-todo-item].open': () => inList.find(item => item.classes.has('open')),
  }
  runInNewContext(CLIENT, {
    document: { documentElement: root, addEventListener: (name, fn) => { handlers[name] = fn }, querySelector: selector => one[selector]?.() ?? null,
      querySelectorAll: selector => ({ '[data-todo-item]': [...inList], '[data-todo-area]': filters })[selector] ?? [] },
    URLSearchParams, location: address, history: { replaceState: (state, title, url) => { address.hash = url } }, matchMedia: () => ({ matches: false }),
    setTimeout() {}, clearTimeout() {}, ResizeObserver: class { observe() {} },
  })
  handlers.DOMContentLoaded()
  return {
    shown: () => inList.filter(item => !item.hidden).map(item => item.dataset.todoItem).join(' '),
    open: () => inList.find(item => item.classes.has('open'))?.dataset.todoItem ?? null,
    pressed: () => filters.filter(button => button.attributes['aria-pressed'] === 'true').map(button => button.dataset.todoArea).join(' '),
    sortBy: value => { sort.value = value; handlers.change({ target: sort }) },
    filter: area => handlers.click({ target: filters.find(button => button.dataset.todoArea === area) }),
    head: id => handlers.click({ target: inList.find(item => item.dataset.todoItem === id).querySelector('.todo-head') }),
    card: id => handlers.click({ target: card(id) }),
    sorted: () => sort.value, hash: () => address.hash,
  }
}
const LIST = () => page([todo(1), todo(2, ELSEWHERE), todo(3, { ...HERE, kind: 'environment' }), todo(4)])

test('the order and the area change in the page, and a reload keeps both', () => {
  const list = openList(LIST())
  assert.deepEqual([list.shown(), list.pressed()], ['3 2 1 4', 'all'])
  list.sortBy('newest')
  assert.equal(list.shown(), '4 3 2 1')
  list.filter('project')
  assert.deepEqual([list.shown(), list.pressed()], ['4 2 1', 'project'])
  const again = openList(LIST(), list.hash())
  assert.deepEqual([again.shown(), again.pressed(), again.sorted()], ['4 2 1', 'project', 'newest'])
  again.sortBy('priority')
  again.filter('all')
  assert.equal(again.shown(), '3 2 1 4')
  assert.doesNotMatch(again.hash(), /sort|area/, 'the defaults leave no trace in the address')
})

test('an area kept from before that has no to-do any more shows the whole list', () => {
  const list = openList(LIST(), '#area=kit&sort=other')
  assert.deepEqual([list.shown(), list.pressed(), list.sorted()], ['3 2 1 4', 'all', 'priority'])
})

test('a single to-do has no filter, and the area chosen before is kept for when the others come back', () => {
  const list = openList(page([todo(1)]), '#area=project')
  assert.deepEqual([list.shown(), list.hash()], ['1', '#area=project'])
})

test('the opened item says what it holds back only when something waits on it', () => {
  const html = items(page([todo(1, HERE), todo(2)]))
  assert.match(html.get('1'), />Blocked until done</)
  assert.doesNotMatch(html.get('2'), />Blocked until done</)
})

test('the full page opens an item of the chosen area, and a step card shows its to-do whatever the area', () => {
  const full = openList(LIST(), '#todo=full')
  assert.equal(full.open(), '3')
  full.filter('project')
  assert.equal(full.open(), '2')
  const panel = openList(LIST(), '#todo=panel')
  panel.head('3')
  panel.filter('project')
  assert.equal(panel.open(), null, 'an item out of sight is not left open')
  panel.card('3')
  assert.deepEqual([panel.open(), panel.pressed()], ['3', 'all'])
})
