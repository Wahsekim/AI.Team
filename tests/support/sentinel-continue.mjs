// The sentinel's continuation in a process of its own, accepting the stand-in's script bytes in place of the native check.
import { continueSentinel } from '../../src/router-worker/sentinel/continue.mjs';

const identify = bytes => bytes.subarray(0, 2).toString() === '#!';
process.stdout.write(JSON.stringify(await continueSentinel(JSON.parse(process.argv[2]), identify)) + '\n');
