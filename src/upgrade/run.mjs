import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { shellWord } from '../router-worker/batch-limits.mjs';
import { Stop, scriptsOf } from './kit-scripts.mjs';
import { checkCycle, checkRoots, checkReview, checkStart, finish, moveKit, needSmoke, recordPin, validateTeam } from './steps.mjs';

// Step 3 replaces this file and everything it imports: all of it is loaded before, and what runs afterwards is a script
// of the new kit, in a process of its own. No import() in src/upgrade/.
const STEPS = { 1: 'current cycle', 2: 'starting point', 3: 'kit/ to the commit', 4: 'pin', 5: 'review items', 6: 'validation', 7: 'live smoke', 8: 'commit' };

function takeSteps(team, begin) {
  begin(1); checkRoots(team); checkCycle(team);
  begin(2); const found = checkStart(team);
  begin(3); const target = moveKit(team, found);
  begin(4); const from = recordPin(team, target);
  begin(5); checkReview(team);
  begin(6); const checked = validateTeam(team);
  begin(7); needSmoke(team, { from, target, checked });
  begin(8); finish(team, { from, target });
}

// Returns the exit code.
export function upgrade({ instance, wanted, commit, script, say }) {
  let root = instance, step = 1;
  try {
    if (!existsSync(root)) throw new Stop(`${root} does not exist`, 'give the instance root with --instance');
    root = realpathSync(root);
    const result = text => say(`step ${step}, ${STEPS[step]}: ${text}`);
    takeSteps({ root, kit: join(root, 'kit'), wanted, commit, say, result, run: scriptsOf(root) }, number => { step = number; });
    return 0;
  } catch (error) {
    const { message, next, log } = error instanceof Stop ? error : new Stop(error.message, 'fix the cause');
    say(`STOPPED - step ${step}, ${STEPS[step]}: ${message}`);
    next.forEach((line, index) => say(`  ${index ? '     ' : 'next:'} ${line}`));
    if (log) say(`  log: ${log}`);
    say(`  again: ${['node', script, wanted, '--instance', root, ...(commit ? ['--commit'] : [])].map(shellWord).join(' ')}`);
    return 2;
  }
}
