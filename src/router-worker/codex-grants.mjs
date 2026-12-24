import { join, dirname, basename } from 'node:path';
import { KitError } from './kit-error.mjs';
import { FILESYSTEM, PERMISSION_PROFILE, APPROVAL_POLICY } from './codex-home.mjs';

// ADR 0012, amended decision 22: what a rollout of codex-cli 0.175.0 must record of a call the kit made, and the first
// difference in it. Spelling measured on 2026-12-18: `:minimal` is a special entry, the workspace roots expand to one path
// entry per root, a pattern ending in `**` is a glob, and the client adds one read entry of its own per record.
const key = (access, type, value) => JSON.stringify([access, type, value]);
const spelled = ([name, access], snapshot) => {
  if (name === ':minimal') return key(access, 'special', 'minimal');
  if (name === ':workspace_roots') return key(access, 'path', snapshot);
  if (name.startsWith(':')) throw new KitError(`codex-cli 0.175.0 has no known spelling for ${name}`);
  return key(access, name.endsWith('**') ? 'glob_pattern' : 'path', name);
};

export const expected0175 = ({ snapshot, home }) => Object.freeze({
  profile: PERMISSION_PROFILE, type: 'managed', fileSystem: 'restricted', network: 'restricted', approvalPolicy: APPROVAL_POLICY,
  cwd: snapshot, roots: Object.freeze([snapshot]), entries: Object.freeze(FILESYSTEM.map(row => spelled(row, snapshot)).sort()),
  clientDir: join(home, 'tmp', 'arg0-macos'),
});

const exactly = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === keys.join();
// An entry's key, or null for a shape the adapter does not know.
function entryKey(entry) {
  if (!exactly(entry, ['access', 'path']) || typeof entry.access !== 'string') return null;
  const { path } = entry;
  if (exactly(path, ['path', 'type']) && path.type === 'path' && typeof path.path === 'string') return key(entry.access, 'path', path.path);
  if (exactly(path, ['pattern', 'type']) && path.type === 'glob_pattern' && typeof path.pattern === 'string') return key(entry.access, 'glob_pattern', path.pattern);
  if (exactly(path, ['type', 'value']) && path.type === 'special' && exactly(path.value, ['kind']) && typeof path.value.kind === 'string') return key(entry.access, 'special', path.value.kind);
  return null;
}
const clientEntry = (entryAt, expected) => {
  const [access, type, path] = JSON.parse(entryAt);
  return access === 'read' && type === 'path' && dirname(path) === expected.clientDir && /^codex-arg0[A-Za-z0-9]+$/.test(basename(path));
};

function entriesDiffer(entries, expected) {
  if (!Array.isArray(entries)) return 'is not a list';
  const keys = entries.map(entryKey);
  if (keys.includes(null)) return 'holds an entry of a shape the adapter does not know';
  if (keys.filter(entry => clientEntry(entry, expected)).length > 1) return 'holds more than one entry of the client\'s own';
  const kit = keys.filter(entry => !clientEntry(entry, expected)).sort();
  if (expected.entries.some(entry => !kit.includes(entry))) return 'lacks an entry the kit set';
  return kit.length === expected.entries.length && kit.every((entry, i) => entry === expected.entries[i]) ? null : 'holds an entry the kit did not set';
}
const rootsDiffer = (record, expected) => !Object.hasOwn(record, 'runtime_workspace_roots') ? 'runtime_workspace_roots is absent'
  : Array.isArray(record.runtime_workspace_roots) && record.runtime_workspace_roots.length === 1 && record.runtime_workspace_roots[0] === expected.cwd ? null
    : 'runtime_workspace_roots is not exactly the snapshot';

function permissionsDiffer(record, expected) {
  if (!exactly(record.active_permission_profile, ['id']) || record.active_permission_profile.id !== expected.profile) return 'active_permission_profile differs';
  if (record.approval_policy !== expected.approvalPolicy) return 'approval_policy differs';
  if (record.cwd !== expected.cwd) return 'cwd differs';
  const profile = record.permission_profile;
  if (!exactly(profile, ['file_system', 'network', 'type']) || profile.type !== expected.type || profile.network !== expected.network) return 'permission_profile differs';
  if (!exactly(profile.file_system, ['entries', 'type']) || profile.file_system.type !== expected.fileSystem) return 'permission_profile.file_system differs';
  const entries = entriesDiffer(profile.file_system.entries, expected);
  return entries && `permission_profile.file_system.entries ${entries}`;
}

// Measured on 0.175.0: no record kind but session_meta, turn_context and thread_settings_applied holds these keys.
const CARRIERS = ['permission_profile', 'active_permission_profile', 'runtime_workspace_roots'];
const carries = value => value !== null && typeof value === 'object'
  && ((!Array.isArray(value) && CARRIERS.some(name => Object.hasOwn(value, name))) || Object.values(value).some(carries));

// What differs, by record and key, in rollout lines of 0.175.0, or null. `meta`: the lines begin the rollout, so they hold
// its one session_meta; otherwise they are what a resume appended and hold none. Either holds as many turn_context as
// thread_settings_applied, at least one, and no record of another kind carries a permission key.
export function grantsDiffer0175(text, expected, { meta }) {
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : [text], seen = { session_meta: 0, turn_context: 0, thread_settings_applied: 0 };
  for (const [i, line] of lines.entries()) {
    let record;
    try { record = JSON.parse(line); } catch { return `line ${i + 1} is not JSON`; }
    if (record === null || typeof record !== 'object' || typeof record.type !== 'string' || record.payload === null || typeof record.payload !== 'object') return `line ${i + 1} is not a record of the rollout`;
    const kind = record.type === 'event_msg' ? record.payload.type : record.type;
    if (!Object.hasOwn(seen, kind)) {
      if (carries(record)) return `line ${i + 1}: a record of a kind the adapter does not know carries permissions`;
      continue;
    }
    seen[kind] += 1;
    const body = kind === 'thread_settings_applied' ? record.payload.thread_settings : record.payload;
    if (body === null || typeof body !== 'object') return `${kind} at line ${i + 1} has no settings`;
    const differs = kind === 'session_meta' ? (body.cwd !== expected.cwd ? 'cwd differs' : rootsDiffer(body, expected))
      : permissionsDiffer(body, expected) ?? (kind === 'thread_settings_applied' ? rootsDiffer(body, expected) : null);
    if (differs) return `${kind} at line ${i + 1}: ${differs}`;
  }
  if (seen.session_meta !== (meta ? 1 : 0)) return `the lines hold ${seen.session_meta} session_meta`;
  const { turn_context: turns, thread_settings_applied: settings } = seen;
  return turns && turns === settings ? null : `the lines hold ${turns} turn_context and ${settings} thread_settings_applied`;
}
