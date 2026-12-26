// The command-exit hook (PostToolUse and PostToolUseFailure, matcher Bash) in a team's settings: added by the switch into
// Router/Worker mode and by scripts/install-team-hooks.mjs. The team's other hooks are kept.
export const EXIT_HOOK = 'scripts/hooks/rw-command-exit.mjs';
const EVENTS = ['PostToolUse', 'PostToolUseFailure'];
const MATCHER = 'Bash';

const ours = hook => /[\\/]rw-command-exit\.mjs"$/.test(hook?.command ?? '');
const holdsOurs = entry => Array.isArray(entry?.hooks) && entry.hooks.some(ours);
const entryFor = hookPath => ({ matcher: MATCHER, hooks: [{ type: 'command', command: `node "${hookPath}"` }] });

// The entries without our hook; an entry that held only ours goes with it.
const withoutOurs = entries => entries.map(entry => (holdsOurs(entry) ? { ...entry, hooks: entry.hooks.filter(hook => !ours(hook)) } : entry))
  .filter((entry, i) => !holdsOurs(entries[i]) || entry.hooks.length > 0);

export const hasExitHook = (settings, hookPath) => EVENTS.every(event => (settings.hooks?.[event] ?? [])
  .some(entry => entry?.matcher === MATCHER && entry.hooks?.some(hook => hook?.command === `node "${hookPath}"`)));

export const withExitHook = (settings, hookPath) => ({ ...settings, hooks: { ...settings.hooks,
  ...Object.fromEntries(EVENTS.map(event => [event, [...withoutOurs(settings.hooks?.[event] ?? []), entryFor(hookPath)]])) } });
