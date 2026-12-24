// What a sentence or a record of an external review may hold of an error. Text another program wrote (a child's output, a
// system error's message) can name any file and hold any value, which no mask can be sure to know, so only its code is given.
export class KitError extends Error {}
const CODE = /^[A-Z][A-Z0-9_]*$/, KIND = /^[A-Za-z]*Error$/;
export function causeOf(error, mask = text => text) {
  if (error instanceof KitError) return mask(error.message);
  if (typeof error?.code === 'string' && CODE.test(error.code)) return error.code;
  const kind = error?.constructor?.name;
  return `an unexpected ${KIND.test(kind) ? kind : 'error'}`;
}
// `read`'s result, or a KitError that says `what` failed.
export function reading(what, read) {
  try { return read(); } catch (error) { throw new KitError(`${what} (${causeOf(error)})`); }
}
