#!/usr/bin/env node
// The read-only search of a standing batch's exec and check workers, run from the product root:
//   rw-search.mjs grep [-i] [-l] [-F] '<pattern>' ['<path or glob>' ...]   prints path:line:text (with -l, paths)
//   rw-search.mjs files ['<glob>' ...]                                     prints paths
//   rw-search.mjs diff ['<path or glob>' ...]                              prints what the open batch changed
// Exit 0 with or without matches, 2 for a usage error. See docs/design/router-worker/write-boundary.md, "The search".
// The diff form reads the batch record, so its module is loaded only for it: a grep stays as light as it was.
const diff = process.argv[2] === 'diff', { run } = diff ? { run: (await import('../src/router-worker/change.mjs')).runDiff } : { run: (await import('../src/router-worker/search.mjs')).runSearch };
const form = { run, argv: process.argv.slice(diff ? 3 : 2) };
const { exit, out } = form.run({ cwd: process.cwd(), argv: form.argv });
(exit === 0 ? process.stdout : process.stderr).write(out);
process.exitCode = exit;
