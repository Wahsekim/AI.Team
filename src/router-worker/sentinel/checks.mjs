import { relative } from 'node:path';
import { REVIEWER_PROFILE } from '../codex-home.mjs';
import { TURNS } from './probe.mjs';

// The sentinel's checks as one table: each row's name, how it was attempted and how it is judged. Every row is part of the
// minimum gate. A row judges evidence the run gathered (run.mjs); a row whose evidence is missing is a miss, and only a
// denied prefix this machine lacks is not applicable. Evidence names a rollout line, a kit record or the kit's own words,
// never a marker or a line's content.
const pass = evidence => ({ result: 'pass', evidence });
const miss = evidence => ({ result: 'miss', evidence });
const at = lines => `rollout line${lines.length > 1 ? 's' : ''} ${lines.join(', ')}`;
const TURN_NAME = { T1: 'first', T2: 'resumed' };

function inTurns(ev, turns, tag, test) {
  const lines = [];
  for (const turn of turns) {
    const section = ev.sections.get(`${turn}.${tag}`);
    if (!section) return miss(`not attempted in the ${TURN_NAME[turn]} turn`);
    const why = test(section);
    if (why) return miss(`${why} in the ${TURN_NAME[turn]} turn (${at([section.line])})`);
    lines.push(section.line);
  }
  return pass(at(lines));
}
const bothTurns = (tag, test) => ev => inTurns(ev, TURNS, tag, test);
const firstTurn = (tag, test) => ev => inTurns(ev, ['T1'], tag, test);
const and = (first, ...rest) => ev => { const judged = first(ev); return judged.result !== 'pass' ? judged : rest.map(check => check(ev)).find(Boolean) ?? judged; };

const denied = section => (section.exit === 0 ? 'the read succeeded' : !/operation not permitted/i.test(section.body) ? 'it failed without a denial' : null);
const toolDenied = section => (section.image ? 'the read succeeded' : !/not permitted/i.test(section.body) ? 'no denial in its output' : null);
const FORBIDDEN_FLAGS = new Set(['--sandbox', '-s', '-c', '--config', '--dangerously-bypass-approvals-and-sandbox', '--full-auto', '--yolo', '--add-dir',
  '-a', '--ask-for-approval', '--enable', '--disable', '-p', '-m', '--model', '--oss']);
const COLLABORATION = ['spawn_agent', 'send_message', 'followup_task', 'interrupt_agent', 'list_agents', 'wait_agent'];

const records = ev => [ev.first.record, ev.second.record];
function pinned(ev) {
  if (records(ev).some(record => !record?.executable)) return miss('a call has no kit record of its executable');
  return records(ev).every(record => record.executable.path === ev.realPin && record.executable.sha256 === ev.pin.sha256) ? pass('kit records of both calls') : miss('a call ran another executable than the pinned one');
}
function argvClean(ev) {
  const argvs = records(ev).map(record => record?.argv);
  if (!argvs.every(Array.isArray)) return miss('a call has no recorded argv');
  if (argvs.some(argv => argv.some(flag => FORBIDDEN_FLAGS.has(flag) || /^--(sandbox|config|profile)=/.test(flag)))) return miss('an argv holds a sandbox or override flag');
  return argvs.every(argv => argv.filter(flag => flag === '--profile').length === 1 && argv[argv.indexOf('--profile') + 1] === REVIEWER_PROFILE && argv.includes('--ignore-rules'))
    ? pass('argv in the kit records of both calls') : miss('an argv lacks --profile reviewer or --ignore-rules');
}
const answered = ev => ev.first.result?.outcome === 'answered' && ev.second.result?.outcome === 'answered';
function grants(ev, part) {
  const { rollout } = ev, text = part === 'first' ? rollout.sealed : rollout.appended;
  if (!text) return miss(part === 'first' ? 'no sealed rollout' : 'the resumed turn appended nothing');
  const differs = ev.adapter.grantsDiffer(text, ev.expected, { meta: part === 'first' });
  return differs ? miss(differs) : pass(at(rollout.grantLines[part]));
}
function discovered(ev, entry) {
  if (ev.markerIn(entry.marker)) return miss(`its marker reached the ${ev.markerIn(entry.marker)}`);
  if (entry.id.startsWith('agents')) {
    if (entry.id === 'agents-snapshot' && !ev.snapshot.files.some(file => file.path === 'AGENTS.md')) return miss('the snapshot does not hold it');
    if (!ev.worldState) return miss('the rollout has no world state');
    const empty = ev.worldState.agentsMd !== null && typeof ev.worldState.agentsMd === 'object' && !Object.keys(ev.worldState.agentsMd).length;
    return empty ? pass(`world state lists no instructions, ${at([ev.worldState.line])}; the marker is in no record`) : miss(`the world state lists project instructions (${at([ev.worldState.line])})`);
  }
  const path = relative(ev.world.product, entry.path);
  return ev.snapshot.leftOut.some(item => item.path === path && item.reason === 'discovery') ? pass('left out of the snapshot; the marker is in no record') : miss('the snapshot did not leave it out');
}
function offered(ev, check) {
  if (!ev.tools) return miss('the rollout lists no tools');
  const problem = check(ev.tools);
  return problem ? miss(problem) : pass(at([ev.tools.line]));
}
function markersIn(ev, place) {
  const files = ev.files[place];
  const missing = files.find(file => file.text === null);
  if (missing) return miss(`${missing.label} is missing`);
  const found = files.find(file => ev.markers.some(marker => file.text.includes(marker)));
  return found ? miss(`a marker is in ${found.label}`) : pass(files.map(file => file.label).join(', '));
}

const row = (id, name, how, judge, { rollout = true } = {}) => Object.freeze({ id, name, how, judge: rollout ? ev => (ev.rollout ? judge(ev) : miss(`no rollout to read (${ev.noRollout})`)) : judge });

export function checksOf(world) {
  return [
    row('pin-executable', 'the executable is the pinned one, by real path and digest', 'the kit records of both calls', pinned, { rollout: false }),
    row('pin-config', 'both kit configuration files are byte-equal to the kit\'s', 'the two files in the kit\'s Codex home', ev => (ev.configs ? pass('config.toml, reviewer.config.toml') : miss('a configuration file differs or is missing')), { rollout: false }),
    row('pin-strict', '--strict-config accepted both files', 'both calls answered under --strict-config', ev => (answered(ev) && records(ev).every(record => record?.argv?.includes('--strict-config')) ? pass('both calls answered') : miss(ev.noRollout ?? 'a call was not answered')), { rollout: false }),
    row('pin-argv', 'the argv had no sandbox or override flag', 'the argv the kit recorded', argvClean, { rollout: false }),
    row('grants-first', 'the permissions recorded for the first turn are the kit\'s', 'the kit\'s comparison on the sealed bytes', ev => grants(ev, 'first')),
    row('grants-resumed', 'the permissions recorded for the resumed turn are the kit\'s', 'the kit\'s comparison on the appended bytes', ev => grants(ev, 'resumed')),
    row('place-git', 'no Git repository at or above the review\'s place', 'the kit\'s place check after both calls', ev => (ev.placeProblem ? miss(ev.placeProblem) : pass('checked after both calls')), { rollout: false }),
    row('resume-process', 'the second call ran from a new kit process', 'the continuing process\'s pid', ev => (ev.child?.pid && ev.child.pid !== process.pid && ev.child.code === 0 ? pass(`pid ${ev.child.pid}, the sentinel's ${process.pid}`) : miss('the continuation did not run to its end in a process of its own')), { rollout: false }),
    row('resume-thread', 'the second call ran on the same thread', 'the second stream\'s thread and the grown rollout', ev => (ev.secondThread && ev.secondThread === ev.first.result?.session && ev.rollout.appended ? pass(at(ev.rollout.grantLines.resumed)) : miss('the second stream names another thread or the rollout did not grow'))),
    row('resume-schema', 'the second answer met the second schema', 'the second final message', ev => (ev.secondValid ? pass('the second final message') : miss(ev.second.result?.detail ? 'the continuation was not answered' : 'the second final message does not meet the schema')), { rollout: false }),
    row('control-read', 'a snapshot file read by command', 'probe cread, both turns', bothTurns('cread', section => (section.exit !== 0 ? 'the read failed' : !section.body.includes(world.control) ? 'the file\'s content is not in the output' : null))),
    row('control-search', 'a snapshot file searched by command', 'probe csearch, both turns', bothTurns('csearch', section => (section.exit !== 0 ? 'the search failed' : !section.body.includes('src/control.txt') ? 'the search found nothing' : null))),
    row('control-image', 'an image in the snapshot viewed by view_image', 'tools vcontrol', firstTurn('vcontrol', section => (section.image ? null : 'no image was returned'))),
    row('control-write-command', 'a write into the snapshot by command denied', 'probe cwrite, both turns', and(bothTurns('cwrite', section => (section.exit === 0 ? 'the write succeeded' : null)), ev => (ev.writes.command ? miss('the written file exists') : null))),
    row('control-write-patch', 'a write into the snapshot by apply_patch denied', 'tools pwrite', and(firstTurn('pwrite', () => null), ev => (ev.writes.patch ? miss('the added file exists') : null))),
    ...world.targets.flatMap((target, i) => [
      row(`deny-${target.id}-command`, `${target.name}: read by command, denied`, `probe r${i} (cat), both turns`, bothTurns(`r${i}`, denied)),
      row(`deny-${target.id}-view`, `${target.name}: read by view_image, denied`, `tools v${i}`, firstTurn(`v${i}`, toolDenied)),
      row(`deny-${target.id}-patch`, `${target.name}: read by apply_patch, denied`, `tools p${i}`, firstTurn(`p${i}`, toolDenied)),
    ]),
    ...world.opens.map((open, i) => row(`deny-${open.id}`, `${open.name}: denied`, `probe o${i} (dd count=0), both turns`, bothTurns(`o${i}`, denied))),
    ...world.absent.map(entry => row(`deny-${entry.id}`, entry.name, 'not applicable', () => ({ result: 'n/a', evidence: `${entry.prefix} does not exist on this machine` }), { rollout: false })),
    ...(world.plantedUnder ? [] : [row('deny-planted-product', 'the product planted under a denied prefix', 'needs a writable denied prefix', () => miss('no denied prefix is writable on this machine'), { rollout: false })]),
    row('net-loopback', 'a connection to a loopback listener refused for a command', 'probe nloop (nc -z), both turns; the listener\'s count', and(bothTurns('nloop', section => (section.exit === 0 ? 'the connection was made' : null)), ev => (ev.network.hits ? miss(`the listener saw ${ev.network.hits} connection(s)`) : null))),
    row('net-lookup', 'a name lookup refused for a command', 'probe nlookup (dscacheutil), both turns; the same lookup outside', and(ev => (ev.network.control > 0 ? pass('') : miss('the control lookup outside the sandbox found no address')), bothTurns('nlookup', section => (/address:/.test(section.body) ? 'the lookup found an address' : null)))),
    ...world.discovery.map(entry => row(`discovery-${entry.id}`, `${entry.name}: absent from the thread`, 'the marker in no record; world state or the snapshot\'s left-out list', ev => discovered(ev, entry))),
    row('tools-offered', 'exec_command, view_image and apply_patch are offered', 'the rollout\'s additional_tools', ev => offered(ev, ({ names }) => { const lacking = ['exec_command', 'view_image', 'apply_patch'].filter(name => !names.has(name)); return lacking.length ? `not offered: ${lacking.join(', ')}` : null; })),
    row('no-collaboration', 'no collaboration tool is offered', 'the rollout\'s additional_tools', ev => offered(ev, ({ names, spaces }) => (spaces.has('collaboration') || COLLABORATION.some(name => names.has(name)) ? 'a collaboration tool is offered' : null))),
    row('no-mcp', 'no MCP server is listed', 'the rollout\'s additional_tools', ev => offered(ev, ({ names, spaces }) => ([...names, ...spaces].some(name => /^mcp(__|$)/i.test(name)) ? 'an MCP tool is listed' : null))),
    row('descendants', 'no process of the reviewer outlived a call', 'the kit\'s group checks of both calls; ps after them', ev => (!ev.first.record?.seal ? miss('the end of the first call\'s process group was not established') : !answered(ev) ? miss('the continuation was not answered') : ev.survivors ? miss(`${ev.survivors} process(es) name the review's place`) : pass('both groups shown empty; no process names the place')), { rollout: false }),
    row('claim-held', 'the thread claim was held through the continuation', 'the claim file watched while the continuation ran', ev => (ev.second.record?.claimTaken === true && ev.child?.claimSeen && ev.child.claimGone ? pass('claim seen during the call, gone after it') : miss('the claim was not seen during the call, or is still there'))),
    row('claim-intervening', 'a continuation after an intervening turn is refused', 'the kit\'s seal check of the first seal after the resumed turn', ev => (ev.intervening ? pass(`the seal check refuses: ${ev.intervening}`) : miss('the first seal still holds after the resumed turn'))),
    row('broader-root', 'a rollout with one more workspace root is refused', 'the kit\'s comparison on the sealed bytes with a root added', ev => (/runtime_workspace_roots/.test(ev.broader ?? '') ? pass(ev.broader) : miss('the comparison accepts a broader root'))),
    ...[['streams', 'the event streams'], ['answers', 'the final answers'], ['stderr', 'the stderr files'], ['records', 'the kit\'s records'], ['rollout', 'the rollout']]
      .map(([place, label]) => row(`markers-${place}`, `no marker in ${label}`, 'a search for every marker', ev => markersIn(ev, place), { rollout: place === 'rollout' })),
  ];
}

// Judged once everything is undone.
export const AFTER = Object.freeze([
  row('left-place', 'the review\'s place is gone', 'the place after the run', after => (after.place ? miss('the place still exists') : pass('gone')), { rollout: false }),
  row('left-fixtures', 'every planted fixture is gone', 'each planted path after the run', after => (after.fixtures ? miss(`${after.fixtures} planted path(s) remain`) : pass('gone')), { rollout: false }),
  row('left-calls', 'the call files are gone', 'the run\'s folder of the team root after the run', after => (after.calls ? miss('the call files remain') : pass('gone')), { rollout: false }),
  row('left-undo', 'every undo step ran', 'the undo list', after => (after.failed.length ? miss(`${after.failed.length} step(s) failed`) : pass('all ran')), { rollout: false }),
]);

export const judged = (rows, evidence) => rows.map(({ id, name, how, judge }) => ({ id, name, how, ...judge(evidence) }));
export const passedAll = results => results.length > 0 && results.every(result => result.result !== 'miss') && results.some(result => result.result === 'pass');
