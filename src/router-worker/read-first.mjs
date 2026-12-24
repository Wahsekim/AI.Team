// readFirst: the files of the product the PM tells the exec worker to read before anything else. Reading is not writing:
// the files need not be in the ticket's paths. The compiler's path rule, so that what before accepts it compiles.
import { givenOf } from './batch-files.mjs';

export const MAX_READ_FIRST = 20;
export const literal = path => typeof path === 'string' && path.trim().length > 0 && path.length <= 512 && !/[\x00-\x1f\x7f\\:*?[\]{}]/.test(path) && !path.startsWith('/')
  && path.split('/').every(part => part && part !== '.' && part !== '..' && part === part.trim());

export function readFirstProblem(ticket) {
  const files = ticket.readFirst;
  if (files === undefined || (Array.isArray(files) && files.length >= 1 && files.length <= MAX_READ_FIRST && files.every(literal) && new Set(files).size === files.length)) return null;
  return `Ticket ${ticket.id}: readFirst must list 1 to ${MAX_READ_FIRST} files of the product for the exec worker to read before anything else, each once, as literal repository-relative paths of at most 512 characters: no pattern, no folder grant, no ".." and no leading "/"${Array.isArray(files) ? givenOf(files.map((file, n) => [`file ${n + 1}`, file]), 512) : ''}`;
}
