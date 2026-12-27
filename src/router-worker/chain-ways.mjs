import { typed } from './chain-summary.mjs';

// What the PM may do at each stop of a chain, by the stop's `why` (chain-steps.mjs).
// { may(c): the lines that say it; past: the chains whose --past may pass it; resolve: whether `resolve` may follow it }
// `c`: reviewer; record: the path of the record that holds the stop; verdicts: that of the verdicts; brief: the command that briefs again,
//   null once the brief is judged; external: whether the first answer was the external reviewer's; root: the instance; runId.
const line = (root, command, ...words) => `  ${typed(['rw-batch.mjs', command, ...words, '--instance', root])}`;
const readIt = { past: ['close', 'finish'], resolve: false, may: ({ record }) => [`read the record: ${record}`] };
const WAYS = Object.freeze({
  finding: readIt, limit: readIt, stuck: readIt,
  'all-held': { past: ['close'], resolve: false, may: ({ record }) => [`read the record: ${record}`, 'every commit is held: close can still attest and reconcile, then: abort, settle'] },
  refused: { past: [], resolve: false, may: () => ['the report was refused: close makes the next brief, with the reasons'] },
  'not-obtained': { past: ['finish'], resolve: true, may: () => ['nothing to contest: two attempts gave no report the kit accepts. resolve will hold its tickets'] },
  'high-finding': { past: ['finish'], resolve: true, may: ({ reviewer, root }) => [
    'contest it once:', line(root, 'review', '--object', 'OBJECTION.json', '--reviewer', reviewer), 'or accept it: resolve then holds each rejected ticket'] },
  amber: { past: ['finish'], resolve: true, may: ({ verdicts }) => [
    `an AMBER holds no ticket and cannot be contested: the ticket will be committed. Decide what to do with the concern (\`finding\` in ${verdicts})`] },
  objected: { past: [], resolve: false, may: ({ reviewer, external, root }) => ['your one objection is made. Get the second answer, read it and judge it, with --accept <id> for each finding kept or unanswered that you accept; resolve refuses until then:',
    `${line(root, 'review', '--reviewer', reviewer)}${external ? '' : ' --transcript "<path of the transcript of the same reviewer agent>"'}`] },
  'no-verdict': { past: [], resolve: false, may: ({ reviewer, root }) => ['no verdict yet: dispatch its brief unless you have (close prints the prompt again), and give the agent\'s id. If no answer came, this, then close, which makes the next brief:',
    `${line(root, 'review', '--reviewer', reviewer)} --no-answer "<reason>"`] },
  held: { past: ['finish'], resolve: false, may: ({ record }) => [`the work of each held ticket is in its patch. Read the record: ${record}`, 'going on commits what is left'] },
  'none-left': { past: ['finish'], resolve: false, may: ({ record }) => [`no commit is left, so commit is not run. Read the record: ${record}`,
    'going on runs abort, which archives the batch and saves the work each ticket left, then measures and settles'] },
  unfinished: { past: ['finish'], resolve: false, may: () => ['a batch is settled once. If one of these still runs for this batch, wait, then finish again without --past',
    'if each ended without a result, or belongs to other work, go on'] },
  review: { past: ['finish'], resolve: false, may: ({ record }) => [`the settlement undoes nothing. Read its findings and limits: ${record}`] },
  'pipeline-failed': { past: [], resolve: false, may: ({ root, runId }) => ['fix the cause, push again and git fetch, then finish with that push, as below',
    'or, if the pipeline passed when it ran again on the same push, finish with --pipeline passed', 'or give the batch up:', `${line(root, 'deliver', '--run', runId, '--state', 'abandoned')} --note "<why>"`] },
  'verification-failed': { past: ['close', 'finish'], resolve: false, may: ({ reviewer, brief }) => brief
    ? [`deal with the cause, brief again, then close without --past: ${brief}`,
      'or go on with the brief as it stands. The failure stays until a later brief of the batch runs every command well.',
      `After a verdict that accepts the report no other brief of ${reviewer} is made. If none clears the failure, resolve refuses`,
      'when the tree holds only what would be committed and no ticket is held: then only abort is left']
    : [`a verification command failed when it was briefed, and no other brief of ${reviewer} is made after its verdict.`,
      'resolve refuses when the tree holds only what would be committed and no ticket is held: then only abort is left'] },
});

export const passable = (chain, why) => WAYS[why].past.includes(chain);
// A verdict that needs a decision can rest on a brief whose commands failed: both are said.
export const waysAt = stop => [stop.why, ...(stop.why !== 'verification-failed' && stop.show.failedRuns?.length ? ['verification-failed'] : [])].map(why => ({ why, ...WAYS[why] }));
