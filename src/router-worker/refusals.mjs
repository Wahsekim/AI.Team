// The refusals of "before": one at once, or the problems of a draft gathered into one answer.
// `ownerStep`: builds the step only the owner can run that the reason names (owner-step.mjs).
export class Refusal extends Error { constructor(reason, code = 'BATCH_REFUSED', ownerStep = null) { super(reason); this.code = code; this.ownerStep = ownerStep; } }
export const need = (condition, reason, code, ownerStep) => { if (!condition) throw new Refusal(reason, code, ownerStep); };

// Several problems refused together; the first is the one a check that stops at its first problem reports.
export class Refusals extends Refusal { constructor(all) { super(all[0].message, all[0].code); this.all = all; } }
export const each = error => error instanceof Refusals ? error.all : [error];

// The refusals of checks that do not depend on one another, in the order they ran; any other error is thrown.
export const gather = (...checks) => checks.flatMap(check => { try { check(); return []; } catch (error) { if (error instanceof Refusal) return each(error); throw error; } });
export const needNone = problems => { if (problems.length) throw problems.length === 1 ? problems[0] : new Refusals(problems); };
