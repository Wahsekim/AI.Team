import { resumePlan } from './batch-resume.mjs';
import { earlierRuns } from './earlier-runs.mjs';
import { LEAST_RAN_BEFORE, RESUMED } from './compile.mjs';

// The length of each brief of a draft against maxBriefChars, for plan-check.

// A file the system refuses is a problem of the ticket here as it is for before; the system's message would name a path of the machine.
function unread(read, what) {
  try { return read(); } catch (error) { if (typeof error?.syscall !== 'string') throw error; return { problem: `${error.code} on reading ${what}` }; }
}

// What before adds to the briefs of a ticket that runs again, read from the archive and the patch as they are now; `left` names
// what before would refuse the ticket for, and so never renders.
export function runsAgain({ instance, productRoot, records }) {
  const runsOf = earlierRuns(instance, records.filter(({ record }) => record && typeof record === 'object'));
  return ticket => {
    const { plan, problem } = ticket.resume === undefined ? {} : unread(() => resumePlan({ instance, productRoot, ticket }), ticket.resume);
    const { runs, count = 0, problem: unhashed } = unread(() => runsOf(ticket, plan ?? null), 'a saved patch'), ran = count > 0;
    const left = [...(problem ? [`resumedPaths, since ${problem}`] : []), ...(unhashed ? [`ranBefore, since ${unhashed}`] : []), ...(ran && !ticket.replan ? ['ranBefore, since the ticket carries no replan'] : [])];
    return { again: ran || Boolean(unhashed) || ticket.resume !== undefined, left, resumedPaths: plan?.paths, ranBefore: ran && ticket.replan ? { runs, count, replan: ticket.replan } : null };
  };
}

const FIRST = `first run: a run again adds at least ${LEAST_RAN_BEFORE} to both (ranBefore with the replan) and, when it resumes a patch, a note of ${RESUMED.length} and its paths to exec, where a path of readFirst is then named once`;
const said = ({ ticket, exec, check, limit, again, left }) => exec === null ? `${ticket}: not counted, its brief cannot be compiled`
  : `${ticket}: exec ${exec}, check ${check} of ${limit} characters each (${Math.ceil(Math.max(exec, check) * 100 / limit)}%); ${!again ? FIRST : left.length ? `a run again, not counted: ${left.join('; ')}` : 'a run again, counted with what the earlier run left'}`;

// One row per ticket: { ticket, exec, check, limit, again, left }; exec and check are null for a ticket the compiler refuses for another reason.
export function briefLengths(previews) {
  const rows = previews.map(({ ticket, limit, again: { again, left }, preview: { errors, renderedBriefs } }) => {
    const { exec, check } = errors ? errors[0].briefChars ?? { exec: null, check: null } : { exec: renderedBriefs.exec.length, check: renderedBriefs.check.length };
    return { ticket: ticket.id, exec, check, limit, again, left };
  });
  return { limit: rows[0]?.limit ?? null, lines: rows.map(said) };
}
