// What the PM may do at each stop of a chain, by the stop's `why` (chain-steps.mjs).
// { may(c): the lines that say it; go: how the chain is continued from there, 'past' the stop with --past or 'again' as it was typed;
//   resolve: whether `resolve` may follow it }
// `c`: reviewer; record: the path of the record that holds the stop; verdicts: that of the verdicts; brief: the command that briefs again,
//   null once the brief is judged; external: whether the first answer was the external reviewer's.
const readIt = { go: 'past', resolve: false, may: ({ record }) => [`read the record: ${record}`] };
const WAYS = Object.freeze({
  finding: readIt, limit: readIt, stuck: readIt,
  'all-held': { go: 'past', resolve: false, may: ({ record }) => [`read the record: ${record}`, 'every commit is held: close can still attest and reconcile, then: abort, left, settle'] },
  refused: { go: 'again', resolve: false, may: () => ['the report was refused: close makes the next brief, with the reasons'] },
  'not-obtained': { go: 'again', resolve: true, may: () => ['nothing to contest: two attempts gave no report the kit accepts. resolve will hold its tickets'] },
  'high-finding': { go: 'again', resolve: true, may: ({ reviewer }) => [
    `contest it once: rw-batch.mjs review --object OBJECTION.json --reviewer ${reviewer} --instance .`, 'or accept it: resolve then holds each rejected ticket'] },
  amber: { go: 'again', resolve: true, may: ({ verdicts }) => [
    `an AMBER holds no ticket and cannot be contested: the ticket will be committed. Decide what to do with the concern (\`finding\` in ${verdicts})`] },
  objected: { go: 'again', resolve: false, may: ({ reviewer, external }) => ['your one objection is made. Get the second answer and judge it; resolve refuses until then:',
    `rw-batch.mjs review --reviewer ${reviewer} ${external ? '' : '--transcript <the transcript of the same reviewer agent> '}--instance .`] },
  'verification-failed': { go: 'past', resolve: false, may: ({ reviewer, brief }) => brief
    ? [`deal with the cause, brief again, then close without --past: ${brief}`,
      'or go on with the brief as it stands. The failure stays until a later brief of the batch runs every command well.',
      `After a verdict on this brief no other brief of ${reviewer} is made: if none clears the failure, resolve refuses and only abort is left`]
    : [`a verification command failed when it was briefed, and no other brief of ${reviewer} is made after its verdict.`,
      'resolve refuses when the tree holds only what would be committed and no ticket is held: then only abort is left'] },
});

// A verdict that needs a decision can rest on a brief whose commands failed: both are said.
export const waysAt = stop => [stop.why, ...(stop.why !== 'verification-failed' && stop.show.failedRuns?.length ? ['verification-failed'] : [])].map(why => ({ why, ...WAYS[why] }));
