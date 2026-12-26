// The output allowance of a ticket goes by its size, which the PM gives beside its estimate (ADR 0010, note of 2026-12-26).
export const SIZES = ['S', 'M', 'L'], OUTPUT_LIMIT = 'outputAllowanceBySize', DEFAULT_ALLOWANCES = { S: 30000, M: 57000, L: 135000 };
// What a kit before the sizes wrote in a team file, a proposal, a batch record or an owner to-do: one value for every ticket.
const SINGLE = 'outputAllowancePerTicket';
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const inOrder = sizes => Object.fromEntries(SIZES.filter(size => Object.hasOwn(sizes, size)).map(size => [size, sizes[size]]));

// Limits as every reader takes them, whichever kit wrote them.
export function sized(limits) {
  if (!isObject(limits) || !Object.hasOwn(limits, SINGLE) || Object.hasOwn(limits, OUTPUT_LIMIT)) return limits;
  return Object.fromEntries(Object.entries(limits).map(([key, value]) => key === SINGLE ? [OUTPUT_LIMIT, Object.fromEntries(SIZES.map(size => [size, value]))] : [key, value]));
}
// The limits of a team file as `before` reads them: a size it lacks is at its default.
export function inTeam(stored) {
  const limits = sized(stored);
  return !isObject(limits) || limits[OUTPUT_LIMIT] === undefined || formProblem(limits) ? limits : { ...limits, [OUTPUT_LIMIT]: inOrder({ ...DEFAULT_ALLOWANCES, ...limits[OUTPUT_LIMIT] }) };
}
const sizedText = text => (text ?? '').replace(new RegExp(`\\b${SINGLE} ([^,]+)`, 'g'), (_, value) => SIZES.map(size => `${nameOf(size)} ${value}`).join(', '));
// The parts "<limit> <value>" of what a to-do says of its limits.
export const partsOf = text => sizedText(text).split(', ');

// `given` over `base`: of the sizes, only those it names change.
export const over = (base, given) => ({ ...base, ...given, [OUTPUT_LIMIT]: inOrder({ ...base[OUTPUT_LIMIT], ...given[OUTPUT_LIMIT] }) });

export function formProblem(limits) {
  const sizes = limits[OUTPUT_LIMIT];
  return sizes === undefined || (isObject(sizes) && Object.keys(sizes).length && Object.entries(sizes).every(([size, value]) => SIZES.includes(size) && Number.isSafeInteger(value) && value >= 1)) ? null
    : `${OUTPUT_LIMIT} must give one or more of the sizes "S", "M" and "L", each a whole number above 0: {"S": ${DEFAULT_ALLOWANCES.S}}`;
}
export function orderProblem({ [OUTPUT_LIMIT]: sizes, authorizationPerTicket }) {
  const at = SIZES.findIndex((size, i) => i && sizes[SIZES[i - 1]] > sizes[size]);
  if (at > 0) return `The output allowance of size ${SIZES[at - 1]} (${sizes[SIZES[at - 1]]}) cannot be above that of size ${SIZES[at]} (${sizes[SIZES[at]]}); give both`;
  return authorizationPerTicket >= sizes.L ? null : 'The authorization per ticket cannot be lower than the output allowance of size L';
}

// A record of a kit before the sizes names none.
export const sizeOf = ticket => ticket?.size ?? 'L';
export const allowanceOf = (limits, ticket) => limits[OUTPUT_LIMIT][sizeOf(ticket)];
export const ceilingOf = (limits, tickets) => tickets.reduce((sum, ticket) => sum + allowanceOf(limits, ticket), limits.guardianOutputShare);
// The first larger size that allows more than `size` and more than `tokens`, or undefined.
export function nextUp(limits, size, tokens) {
  const sizes = limits?.[OUTPUT_LIMIT] ?? {}, next = SIZES.slice(SIZES.indexOf(size) + 1).find(larger => sizes[larger] > Math.max(sizes[size], tokens));
  return next && { size: next, allowance: sizes[next] };
}
export const remedyOf = (limits, size, tokens) => (next => next && `a ticket this large can instead be given size ${next.size}, whose allowance is ${next.allowance}: that changes no limit`)(nextUp(limits, size, tokens));

// One size as a limit of its own, as a to-do and a limit report name it.
export const nameOf = size => `${OUTPUT_LIMIT}.${size}`;
// The limit of today that a proposal's own limit stands for, and how a to-do names what was observed under it.
export const limitNow = limit => limit === SINGLE ? nameOf(SIZES[0]) : limit;
export const observedAs = limit => limit === SINGLE ? `${SINGLE}, one value for every size` : limit;
export const sizeIn = name => SIZES.find(size => nameOf(size) === name);
export const limitIn = (limits, name) => sizeIn(name) ? limits?.[OUTPUT_LIMIT]?.[sizeIn(name)] : limits?.[name];
// `size` at `value`, and each larger size below it raised to it.
export const raisedTo = (limits, size, value) => Object.fromEntries(SIZES.slice(SIZES.indexOf(size)).filter(other => other === size || !(limits?.[OUTPUT_LIMIT]?.[other] >= value)).map(other => [other, value]));
// Each [limit, value] of a proposal the owner decides: a larger size raised to the value of a smaller one goes with it.
export const decidedIn = proposal => Object.entries(sized(proposal ?? {})).flatMap(([limit, value]) => limit !== OUTPUT_LIMIT ? [[limit, value]]
  : SIZES.filter((size, i) => Object.hasOwn(value, size) && !SIZES.slice(0, i).some(smaller => value[smaller] === value[size])).map(size => [nameOf(size), value[size]]));
