#!/usr/bin/env node
// The read-only search of a standing batch's exec and check workers, run from the product root:
//   rw-search.mjs grep [-i] [-l] [-F] '<pattern>' ['<path or glob>' ...]   prints path:line:text (with -l, paths)
//   rw-search.mjs files ['<glob>' ...]                                     prints paths
// Exit 0 with or without matches, 2 for a usage error. See docs/design/router-worker/write-boundary.md, "The search".
import { runSearch } from '../src/router-worker/search.mjs';

const { exit, out } = runSearch({ cwd: process.cwd(), argv: process.argv.slice(2) });
(exit === 0 ? process.stdout : process.stderr).write(out);
process.exitCode = exit;
