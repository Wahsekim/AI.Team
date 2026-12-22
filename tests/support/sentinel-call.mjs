// One of the sentinel's calls in a process of its own, accepting the stand-in's script bytes in place of the native check.
// With SENTINEL_UNPROVED set, the kit's group probe never shows a group ended.
import { callSentinel } from '../../src/router-worker/sentinel/call.mjs';

const identify = bytes => bytes.subarray(0, 2).toString() === '#!';
const unproved = process.env.SENTINEL_UNPROVED ? { testOnlyProcess: { probe: () => false } } : {};
process.stdout.write(JSON.stringify(await callSentinel({ ...JSON.parse(process.argv[2]), ...unproved }, identify)) + '\n');
