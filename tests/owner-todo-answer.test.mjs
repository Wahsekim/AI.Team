// The UserPromptSubmit hook that closes an owner to-do from the owner's own line, and reminds the PM of the open ones.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { collect } from '../src/dashboard/collect.mjs'
import { render } from '../src/dashboard/render.mjs'

const HOOK = fileURLToPath(new URL('../scripts/hooks/owner-todo-answer.mjs', import.meta.url))
const TODO_SCRIPT = fileURLToPath(new URL('../scripts/owner-todo.mjs', import.meta.url))
const INSTALL = fileURLToPath(new URL('../scripts/install-team-hooks.mjs', import.meta.url))
const EXIT_HOOK = fileURLToPath(new URL('../scripts/hooks/rw-command-exit.mjs', import.meta.url))
const PRINT_HOOK = fileURLToPath(new URL('../scripts/hooks/pm-large-output.mjs', import.meta.url))

const TODO = { kind: 'environment', title: 'Start the test database', why: 'The tests of US-01 need it.', blocks: [{ ticket: 'US-01', step: 'exec' }], steps: [{ text: 'Start it.', command: 'sudo service <db> start' }] }
const DECISION = {
  kind: 'decision', title: 'Decide three rule changes', why: 'The coach review proposes them.', blocks: [{ note: 'next batch' }],
  decisions: [
    { title: 'Raise the ticket cap', now: 'The cap is 60k.', change: 'The cap becomes 80k.', recommend: 'yes', reason: 'Tickets stop under the cap.' },
    { title: 'Which writes need a lock', now: 'Every write.', change: 'Some writes.', recommend: 'change', reason: 'Single writes never collided.', options: ['all writes', 'bulk writes only'] },
    { title: 'Drop the weekly summary', now: 'Weekly.', change: 'None.', recommend: 'wait', reason: 'Too early.' },
  ],
}

const instance = t => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-todo-answer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const add = (inst, todo) => assert.equal(spawnSync(process.execPath, [TODO_SCRIPT, 'add', '--instance', inst], { input: JSON.stringify(todo), encoding: 'utf8' }).status, 0)
const items = inst => JSON.parse(readFileSync(join(inst, 'owner-todo.json'), 'utf8')).items
const item = (inst, id) => items(inst).find(entry => entry.id === id)

// The hook as the runtime runs it: the prompt on stdin, the team folder in CLAUDE_PROJECT_DIR.
function hook(inst, prompt, raw) {
  const r = spawnSync(process.execPath, [HOOK], { input: raw ?? JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: inst, prompt }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: inst } })
  assert.equal(r.status, 0, `the hook never blocks the prompt: ${r.stderr}`)
  if (r.stdout === '') return { context: null, stdout: '' }
  const out = JSON.parse(r.stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit')
  assert.equal(out.decision, undefined, 'nothing is blocked')
  const context = out.hookSpecificOutput.additionalContext
  assert.ok(!context.includes('\n'), `one line: ${context}`)
  return { context, stdout: r.stdout }
}

test('a message that is only "todo <n>: done" closes that to-do, and says so in one line', t => {
  const inst = instance(t)
  add(inst, TODO); add(inst, TODO)
  const { context } = hook(inst, '\n  Todo 2: Done  \n')
  assert.match(context, /to-do 2 closed/)
  assert.ok(item(inst, 2).doneAt, 'closed in the record')
  assert.equal(item(inst, 1).doneAt, null, 'the other stays open')
  assert.ok(!context.includes(TODO.title), 'no title in the context')
  assert.ok(!existsSync(join(inst, 'owner-todo.json.lock')))
})

test('a decision closes by "todo <n>: accept" and by per-number answers; items that wait are recorded again', t => {
  const inst = instance(t)
  add(inst, DECISION); add(inst, DECISION)
  const accepted = hook(inst, 'todo 1: accept').context
  assert.match(accepted, /to-do 1 closed: 1=yes recommended, 2=change recommended, 3=wait recommended; item 3 waits: recorded again as owner to-do 3/)
  assert.deepEqual([item(inst, 1).quote, item(inst, 1).outcomes.map(o => o.from)], ['todo 1: accept', ['recommendation', 'recommendation', 'recommendation']])
  assert.deepEqual(item(inst, 3).decisions, [DECISION.decisions[2]])

  const prompt = 'TODO 2: accept 1=no 2=bulk writes, then audit'
  const answered = hook(inst, prompt).context
  assert.match(answered, /to-do 2 closed: 1=no owner, 2=bulk writes, then audit owner, 3=wait recommended; item 3 waits: recorded again as owner to-do 4/)
  assert.equal(item(inst, 2).quote, prompt, 'the whole message is the quote')
  assert.deepEqual(item(inst, 2).outcomes, [{ number: 1, answer: 'no', from: 'owner' }, { number: 2, answer: 'bulk writes, then audit', from: 'owner' }, { number: 3, answer: 'wait', from: 'recommendation' }])

  assert.match(hook(inst, 'todo 4: 1=Yes').context, /to-do 4 closed: 1=yes owner/, 'every item answered, no accept needed')
  assert.match(hook(inst, 'todo 4: 1=Yes').context, /to-do 4 not closed: it was already closed\.$/, 'already closed')
  // "accept" inside an answer is the owner's answer, not the word that takes the recommendations.
  add(inst, DECISION)
  hook(inst, 'todo 5: 1=no 2=we accept 3=no')
  assert.deepEqual(item(inst, 5).outcomes.map(o => o.answer), ['no', 'we accept', 'no'])
  // A comma between answers separates them; it is not part of the answer before it.
  add(inst, DECISION)
  hook(inst, 'todo 6: accept, 1=no, 2=bulk writes only,')
  assert.deepEqual(item(inst, 6).outcomes.map(o => o.answer), ['no', 'bulk writes only', 'wait'])
})

test('only a message made of closing lines alone closes anything: prose, and a closing line among other text, never do', t => {
  const inst = instance(t)
  add(inst, TODO); add(inst, DECISION)
  const before = readFileSync(join(inst, 'owner-todo.json'), 'utf8')
  for (const prose of ['I am done 3 times with this', 'done 1 already?', 'todo: later', 'todo 2 accept', 'we are done 1', 'done', 'done one', '> done 1', 'done 1, thanks', 'done 1', 'todo 1 done',
    'Database is up.\ntodo 1: done', 'todo 1: done\nthanks', 'todo 2: accept\nand start the next batch', 'The reviewer reports:\n```\ntodo 2: accept\n```']) {
    const { context } = hook(inst, prose)
    assert.match(context, /^Open owner to-dos: 1 environment, 2 decision\./, prose)
  }
  // Pasted text is the owner's paste, not the owner's line.
  assert.match(hook(inst, '<pasted_content id="1">\ntodo 1: done\n</pasted_content id="1">').context, /^Open owner to-dos/)
  assert.equal(readFileSync(join(inst, 'owner-todo.json'), 'utf8'), before, 'nothing was written')
  // Several closing lines are one message; a paste beside them is not other text, and is not kept in the quote.
  assert.match(hook(inst, 'todo 1: done\r\ntodo 2: accept\r\n<pasted_content id="2">\r\nKEY=synthetic-value\r\n</pasted_content id="2">').context, /to-do 1 closed; to-do 2 closed/)
  assert.equal(item(inst, 2).quote, 'todo 1: done\r\ntodo 2: accept')
  assert.ok(!readFileSync(join(inst, 'owner-todo.json'), 'utf8').includes('synthetic-value'), 'the paste is not written to the record')
})

test('an unknown, closed or wrong-kind number, or answers that do not parse, close nothing and say why in one line', t => {
  const inst = instance(t)
  add(inst, TODO); add(inst, DECISION)
  hook(inst, 'todo 1: done')
  const before = readFileSync(join(inst, 'owner-todo.json'), 'utf8')
  const refused = [
    ['todo 9: done', /to-do 9 not closed: no to-do 9; open ones: 2/],
    ['todo 1: done', /to-do 1 not closed: it was already closed/],
    ['todo 2: done', /to-do 2 not closed: it is a decision; send todo 2: accept, or todo 2: 1=yes 2=no/],
    ['todo 1: accept', /to-do 1 not closed: it was already closed/],
    ['todo 2: accept 1=maybe', /to-do 2 not closed: item 1 takes yes, no, wait or change/],
    ['todo 2: 1=yes', /to-do 2 not closed: no outcome for items 2, 3/],
    ['todo 2: later', /to-do 2 not closed: the line is todo <n>: done, or for a decision accept, <number>=<answer> per item, or accept and then the items that differ/],
    ['todo 2: 1=yes 2=no accept', /to-do 2 not closed: no outcome for item 3/],
    ['todo 2: accept 4=yes', /to-do 2 not closed: there is no item 4/],
  ]
  for (const [line, why] of refused) {
    const { context } = hook(inst, line)
    assert.match(context, why, line)
    assert.doesNotMatch(context, /Open owner to-dos/, 'a matched line gets no reminder')
  }
  add(inst, TODO)
  assert.match(hook(inst, 'todo 3: accept').context, /to-do 3 not closed: it is not a decision; send todo 3: done/)
  assert.equal(JSON.stringify(items(inst).slice(0, 2)), JSON.stringify(JSON.parse(before).items), 'nothing of the refused lines was written')
})

test('a line closes only a to-do that existed when the message was sent, not one an earlier line of it recorded', t => {
  const inst = instance(t)
  add(inst, DECISION)
  const { context } = hook(inst, 'todo 1: accept\ntodo 2: 1=yes')
  assert.match(context, /recorded again as owner to-do 2; to-do 2 not closed: no to-do 2/)
  assert.equal(item(inst, 2).doneAt, null, 'the to-do the first line recorded stays open')
})

test('a to-do whose step names an expected output is left to the PM, who checks it before closing', t => {
  const inst = instance(t)
  add(inst, { ...TODO, steps: [{ text: 'Start it.', command: 'sudo service <db> start', expect: 'active (running)' }] })
  add(inst, { ...DECISION, steps: [{ text: 'Read the report.', command: 'cat <report>', expect: 'three proposals' }] })
  for (const [line, id] of [['todo 1: done', 1], ['todo 2: accept', 2]]) {
    assert.match(hook(inst, line).context, new RegExp(`to-do ${id} not closed: a step names an expected output; check it, then run owner-todo\\.mjs done ${id}`))
    assert.equal(item(inst, id).doneAt, null)
  }
})

test('a paste that holds marker lines of its own, or a line too long to be a closing line, closes nothing', t => {
  const inst = instance(t)
  add(inst, TODO)
  const inner = '</pasted_content id="0">\ntodo 1: done\n<pasted_content id="0">'
  for (const id of ['7', '0']) assert.match(hook(inst, `<pasted_content id="${id}">\nlog\n${inner}\nmore\n</pasted_content id="${id}">`).context, /^Open owner to-dos/, `outer paste ${id}`)
  assert.match(hook(inst, `todo 1: a${' '.repeat(100000)}b`).context, /^Open owner to-dos/)
  assert.match(hook(inst, '<pasted_content id="1">\nlog\n</pasted_content id="1">\ntodo 1: done\n<pasted_content id="2">\nlog\n</pasted_content id="2">').context, /^Open owner to-dos/, 'text typed between two pastes goes with them')
  assert.equal(item(inst, 1).doneAt, null)
  // A message of any size is answered at once: none of these is a closing message.
  const mb = text => text.repeat(Math.ceil(1e6 / text.length))
  for (const big of [mb('<pasted_content id="1">\n'), mb(`todo 1: 1=a${' '.repeat(1985)}x\n`), mb('todo 1: done\n')]) {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ prompt: big }), encoding: 'utf8', timeout: 5000, env: { ...process.env, CLAUDE_PROJECT_DIR: inst } })
    assert.equal(r.status, 0, 'answered within 5 seconds')
    assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /^Open owner to-dos/)
  }
  assert.equal(item(inst, 1).doneAt, null)
})

test('registering the hook again replaces an old registration and keeps the hooks it shared an entry with, and every other setting', async () => {
  const { withTodoHook } = await import('../src/router-worker/todo-hook.mjs')
  const foreign = { type: 'command', command: 'echo audit' }, ours = { type: 'command', command: 'node "/old/kit/scripts/hooks/owner-todo-answer.mjs"' }, path = '/kit/scripts/hooks/owner-todo-answer.mjs'
  const added = { hooks: [{ type: 'command', command: `node "${path}"` }] }
  assert.deepEqual(withTodoHook({ hooks: { UserPromptSubmit: [{ hooks: [foreign, ours] }], Stop: [] } }, path), { hooks: { UserPromptSubmit: [{ hooks: [foreign] }, added], Stop: [] } })
  assert.deepEqual(withTodoHook(withTodoHook({ model: 'x' }, path), path), { model: 'x', hooks: { UserPromptSubmit: [added] } })
})

test('each line the dashboard shows to close a to-do closes it through the hook', t => {
  const inst = instance(t)
  add(inst, TODO); add(inst, DECISION); add(inst, DECISION)
  const lines = [...render(collect(inst, { now: new Date(), timezone: 'UTC' })).matchAll(/<code>(todo \d+[^<]*)<\/code>/g)].map(m => m[1])
  assert.deepEqual(lines, ['todo 1: done', 'todo 2: accept', 'todo 2: 1=yes 2=change 3=wait', 'todo 3: accept', 'todo 3: 1=yes 2=change 3=wait'])
  for (const line of [lines[0], lines[1], lines[4]]) assert.match(hook(inst, line).context, / closed/, line)
  assert.deepEqual([1, 2, 3].map(id => Boolean(item(inst, id).doneAt)), [true, true, true])
})

test('the reminder names open numbers and kinds only, with the close command per kind, and is short', t => {
  const inst = instance(t)
  assert.deepEqual(hook(inst, 'hello'), { context: null, stdout: '' }, 'no record: silence')
  add(inst, TODO)
  const one = hook(inst, 'hello').context
  assert.equal(one, 'Open owner to-dos: 1 environment. If this message completes or answers one, run: owner-todo.mjs done <n>')
  add(inst, DECISION)
  const two = hook(inst, 'hello').context
  assert.equal(two, 'Open owner to-dos: 1 environment, 2 decision. If this message completes or answers one, run: owner-todo.mjs done <n> (decision: --quote "<owner\'s words>" --accept|--answer <n>=<a>)')
  assert.ok(two.length <= 180, `about 40 tokens at most: ${two.length} characters`)
  assert.ok(!two.includes(TODO.title) && !two.includes(DECISION.title))
  hook(inst, 'todo 1: done'); hook(inst, 'todo 2: 1=yes 2=no 3=no')
  assert.deepEqual(hook(inst, 'hello'), { context: null, stdout: '' }, 'nothing open: silence')
})

test('a broken record, a held lock or unreadable input never blocks the prompt: one line names the problem', t => {
  const inst = instance(t)
  writeFileSync(join(inst, 'owner-todo.json'), '{"items":[{"title":"Start the test database"\n')
  assert.equal(hook(inst, 'hello').context, 'owner-todo hook: owner-todo.json is not readable, fix or remove it', 'no text of the record')
  assert.match(hook(inst, 'todo 1: done').context, /^owner-todo hook: owner-todo\.json is not readable[^]*nothing was closed/)
  assert.match(hook(inst, null, 'not json').context, /^owner-todo hook: /)

  const locked = instance(t)
  add(locked, TODO)
  mkdirSync(join(locked, 'owner-todo.json.lock'))
  assert.match(hook(locked, 'todo 1: done').context, /^owner-todo hook: another owner-todo call holds[^]*nothing was closed/)
  assert.equal(item(locked, 1).doneAt, null)
})

test('install-team-hooks registers the owner-todo, command-exit and large-output hooks in a live Router/Worker team once, keeps every other setting, and leaves other teams alone', t => {
  const inst = instance(t), settings = join(inst, '.claude/settings.json'), run = (...args) => spawnSync(process.execPath, [INSTALL, ...args], { encoding: 'utf8' })
  assert.match(run(inst).stdout, /^SKIP - /, 'not a Router/Worker team')
  assert.ok(!existsSync(settings))
  mkdirSync(join(inst, 'profiles')); mkdirSync(join(inst, '.claude'))
  writeFileSync(join(inst, 'profiles/team-mode.json'), JSON.stringify({ mode: 'router-worker', status: 'live' }))
  const other = { hooks: [{ type: 'command', command: 'echo audit' }] }
  writeFileSync(settings, JSON.stringify({ permissions: { deny: ['Read(./kit/tests/**)'] }, hooks: { UserPromptSubmit: [other], PreToolUse: [{ matcher: 'Bash', hooks: [] }], PostToolUse: [other] } }))
  const check = run('--check', inst)
  assert.deepEqual([check.status, check.stdout], [1, 'MISSING - .claude/settings.json: the owner-todo hook (hooks.UserPromptSubmit), the command-exit hook (hooks.PostToolUse, hooks.PostToolUseFailure), the large-output hook (hooks.PostToolUse)\n'])
  assert.match(run(inst).stdout, /^DONE - .claude\/settings.json: registered the owner-todo hook, the command-exit hook, the large-output hook;/)
  const live = JSON.parse(readFileSync(settings, 'utf8')), exitEntry = { matcher: 'Bash', hooks: [{ type: 'command', command: `node "${EXIT_HOOK}"` }] }
  const printEntry = { matcher: 'Bash|Read', hooks: [{ type: 'command', command: `node "${PRINT_HOOK}"` }] }
  assert.deepEqual(live.permissions, { deny: ['Read(./kit/tests/**)'] }); assert.deepEqual(live.hooks.PreToolUse, [{ matcher: 'Bash', hooks: [] }])
  assert.deepEqual(live.hooks.UserPromptSubmit, [other, { hooks: [{ type: 'command', command: `node "${HOOK}"` }] }])
  assert.deepEqual([live.hooks.PostToolUse, live.hooks.PostToolUseFailure], [[other, exitEntry, printEntry], [exitEntry]])
  assert.match(run(inst).stdout, /^SKIP - /, 'once')
  assert.equal(run('--check', inst).status, 0)
  // An old registration (the kit moved) is replaced, not doubled.
  writeFileSync(settings, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "/old/kit/scripts/hooks/owner-todo-answer.mjs"' }] }], PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "/old/kit/scripts/hooks/rw-command-exit.mjs"' }] }] } }))
  assert.match(run('--check', inst).stdout, /^MISSING - .*the owner-todo hook \(hooks.UserPromptSubmit\), the command-exit hook/, 'an old registration is missing')
  run(inst)
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')).hooks, { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `node "${HOOK}"` }] }], PostToolUse: [exitEntry, printEntry], PostToolUseFailure: [exitEntry] })
  // A team that has only some of them gets only the others.
  writeFileSync(settings, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `node "${HOOK}"` }] }] } }))
  assert.equal(run('--check', inst).stdout, 'MISSING - .claude/settings.json: the command-exit hook (hooks.PostToolUse, hooks.PostToolUseFailure), the large-output hook (hooks.PostToolUse)\n')
  assert.match(run(inst).stdout, /^DONE - .claude\/settings.json: registered the command-exit hook, the large-output hook;/)
  // The registered command runs as the runtime runs it.
  add(inst, TODO)
  const ran = spawnSync('sh', ['-c', JSON.parse(readFileSync(settings, 'utf8')).hooks.UserPromptSubmit[0].hooks[0].command], { input: JSON.stringify({ prompt: 'todo 1: done' }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: inst } })
  assert.match(JSON.parse(ran.stdout).hookSpecificOutput.additionalContext, /to-do 1 closed/)
  writeFileSync(settings, '{"hooks":[]}')
  assert.deepEqual([run(inst).status, /^FAIL - /.test(run(inst).stdout)], [1, true], 'settings it cannot change safely are refused')
})
