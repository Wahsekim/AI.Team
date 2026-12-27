// The helper session of a team (scripts/helper.mjs): a second Claude Code session beside the PM, for the owner to
// talk to. The launch removes its dispatch tools and adds a hook that refuses a file-tool write outside its scratch
// folder, a git or gh command that is not a read, and the batch tools. The hook stops a mistake, not intent.
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const HOOK = 'scripts/hooks/helper-boundary.mjs';
const FILE_TOOLS = { Write: 'file_path', Edit: 'file_path', NotebookEdit: 'notebook_path' };
const GIT_READS = ['status', 'log', 'diff', 'show', 'blame', 'ls-files', 'ls-tree', 'rev-parse', 'rev-list', 'grep', 'describe', 'cat-file', 'shortlog', 'merge-base', 'for-each-ref',
  'check-ignore', 'show-ref', 'ls-remote', 'name-rev', 'version', 'help'];
// Subcommands that read only in some forms: what may follow them.
const GIT_LISTS = {
  branch: /^(?: (?:-a|-r|-vv?|--all|--remotes|--verbose|--show-current|--no-color|--format=\S+|(?:-l|--list|--merged|--no-merged|--contains|--no-contains|--points-at)(?: [^-\s]\S*)?))*$/,
  tag: /^(?: (?:--sort=\S+|--format=\S+|-n\d*|(?:-l|--list|--merged|--contains|--points-at)(?: [^-\s]\S*)?))*$/,
  remote: /^(?: -v| show \S+| get-url \S+)?$/,
  stash: /^ (?:list|show(?: \S+)*)$/,
  worktree: /^ list(?: --porcelain)?$/,
  config: /^(?: --(?:global|local|system|show-origin|show-scope))* (?:--get(?:-all|-regexp)? \S+|--list|-l)$/,
  reflog: /^(?!.* (?:expire|delete|drop)\b)/,
};
const VALUE_OPTIONS = { git: ['-C', '-c', '--git-dir', '--work-tree', '--namespace'], gh: ['-R', '--repo'] };
const GH_READS = /^(?:(?:pr|issue|run|repo|release|workflow|label) (?:view|list|diff|checks|status|watch)\b|search\b|auth status\b|api graphql\b(?![^]*\bmutation\b)|api\b(?! graphql\b)(?!.* (?:-X|-f|-F|--method|--field|--raw-field|--input)))/;
const BATCH_TOOLS = /\b(rw-batch|launch-router-worker)\.mjs\b/;
const CLOSES = /owner-todo\.mjs["']?(?=\s)/g;
const PROGRAM = /(?<![\w.-])(git|gh)(?=\s|$)/g, WORD = /[^\S\n]*((?:"[^"]*"|'[^']*'|[^\s;&|()<>`"'])+)/y;
const QUOTED = /"(?:\\.|[^"\\])*"|'[^']*'/g;
// A redirection with its target, or a quoted text to keep as it is.
const REDIRECT = /("(?:\\.|[^"\\])*"|'[^']*')|\d*(?:<{1,2}|&?>{1,2})&?\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s;&|()"'])+/g;
// A here-document: what follows its word on that line, then its body. Its body is text, unless a shell reads it.
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n(?:([^]*?)\n)?[ \t]*\2[ \t]*(?=\n|$)/g, SHELL = /\b(?:ba|z|da|k)?sh\b/;
// Inside double quotes the shell still runs a command substitution.
const SUBSTITUTED = /\$\([^)]*\)|`[^`]*`|[^]/g;
// A quoted text that a shell is asked to run.
const SHELL_TEXT = /(?:\b(?:ba|z|da|k)?sh\b[^;&|\n]*?\s-\w*c|\beval)\s+("(?:\\.|[^"\\])*"|'[^']*')/g;
const TO_PM = 'that is the PM\'s: put it in a hand-back';

const inside = (root, path) => { const rest = relative(root, path); return rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest); };
const deny = reason => ({ decision: 'deny', reason });

// The words of one simple command that follow its program name, options of the program itself left out.
function wordsAfter(command, from, valueOptions) {
  const words = []; WORD.lastIndex = from;
  for (let found; (found = WORD.exec(command));) words.push(found[1].replace(/["']/g, ''));
  let at = 0; while (words[at]?.startsWith('-')) at += valueOptions.includes(words[at]) ? 2 : 1;
  return words.slice(at);
}

// The texts a shell runs for one command, those inside it first: `command`, and `bare` with every quoted text blanked at
// the same length. A program named inside a quoted text is not a call (a search for "git commit" is a read), unless a
// shell is asked to run that text.
function textsOf(shell) {
  const flat = shell.replace(HEREDOC, (all, quote, word, rest, body = '', at) => SHELL.test(shell.slice(shell.lastIndexOf('\n', at) + 1, at) + rest) ? `${rest}\n${body}` : rest);
  const command = flat.replace(/\\\n/g, ' ').replace(REDIRECT, (all, kept) => kept ?? ' ');
  const bare = command.replace(QUOTED, text => text[0] === '"' ? text.replace(SUBSTITUTED, part => part.length > 1 ? part : '_') : '_'.repeat(text.length));
  return [...[...flat.matchAll(SHELL_TEXT)].flatMap(([, text]) => textsOf(text.slice(1, -1))), { command, bare }];
}

// The first git or gh call in one text that is not a read, as the text to show, or null.
function writeIn({ command, bare }) {
  for (const found of bare.matchAll(PROGRAM)) {
    const program = found[1], [sub, ...rest] = wordsAfter(command, found.index + program.length, VALUE_OPTIONS[program]);
    if (!sub) continue;
    const said = rest.map(word => ` ${word}`).join('');
    const read = program === 'gh' ? GH_READS.test(`${sub}${said}`) : GIT_READS.includes(sub) || (GIT_LISTS[sub]?.test(said) ?? false);
    if (!read) return `${program} ${sub}${program === 'gh' || sub in GIT_LISTS ? said : ''}`.slice(0, 60);
  }
  return null;
}

// Whether one text closes an owner to-do without the option that keeps the PM's check of its output.
const closesUnchecked = ({ command, bare }) => [...command.matchAll(CLOSES)].some(found => {
  const end = found.index + found[0].length, words = /\s/.test(bare[end]) ? wordsAfter(command, end, []) : [];
  return words[0] === 'done' && !words.includes('--from-helper');
});

// One PreToolUse call of the helper session: {decision: 'allow'} or {decision: 'deny', reason}.
export function decideHelperCall(input, { scratch }) {
  const tool = input?.tool_name, asked = input?.tool_input ?? {};
  if (tool in FILE_TOOLS) {
    const path = asked[FILE_TOOLS[tool]];
    const full = typeof path !== 'string' ? null : isAbsolute(path) ? resolve(path) : typeof input.cwd === 'string' ? resolve(input.cwd, path) : null;
    return full && inside(scratch, full) ? { decision: 'allow' } : deny(`the helper writes files only under ${scratch}; a change to the team or the product, ${TO_PM}`);
  }
  if (tool !== 'Bash') return { decision: 'allow' };
  const command = typeof asked.command === 'string' ? asked.command : '';
  const batchTool = BATCH_TOOLS.exec(command)?.[0];
  if (batchTool) return deny(`the helper does not run ${batchTool}; a batch, ${TO_PM}`);
  const texts = textsOf(command);
  if (texts.some(closesUnchecked)) return deny('the helper closes a to-do with owner-todo.mjs done <number> --from-helper: add that option');
  const write = texts.map(writeIn).find(Boolean);
  return write ? deny(`the helper runs git and gh only to read, not "${write}"; a change to the repository, ${TO_PM}, and a commit or a push needs the owner's own request in the PM session`) : { decision: 'allow' };
}

const quoted = text => `'${text.replaceAll('\'', '\'\\\'\'')}'`;
const role = ({ kit, instance, scratch }) => [
  'You are the helper session of this AI team: a second session beside the PM, for the owner to talk to. The PM does the work.',
  '- You are not the PM. Do not run the PM Start Protocol of CLAUDE.md, a cycle or a batch, and do not act on "start team".',
  `- Read the state of the team with: node ${quoted(join(kit, 'scripts/pm-start.mjs'))} --instance ${quoted(instance)}. Never read agents/lifecycle.md, pm-decisions.md or memory/pm.md whole.`,
  `- You have no tool to dispatch an agent or run a workflow. A hook refuses a file write outside ${scratch}, a git or gh command that is not a read, and the batch tools: do not work around it.`,
  '- When the owner decides something the PM must know or act on (an answer to a to-do, the order of the plan, a product fact), pass it on yourself, so that the owner repeats nothing:',
  `  1. Close each to-do the owner answered here, run: node ${quoted(join(kit, 'scripts/owner-todo.mjs'))} done <number> --from-helper --instance ${quoted(instance)} --quote "<the owner's words>" and, for each item, --accept or --answer <item>=<answer>. Quote the owner's own message and nothing else, and never record an answer they did not give. Close a to-do that is only steps (no --quote) when the owner said it is done. The command refuses a to-do whose steps name an expected output, and the hook refuses a command when the owner's words name a batch tool: leave that to-do open and put the answer in the hand-back for the PM to close.`,
  `  2. Write a hand-back of at most a page (what the owner decided, a decision in their words, which to-dos you closed, what the PM must do) to a new file in ${scratch}, run: node ${quoted(join(kit, 'scripts/helper.mjs'))} --instance ${quoted(instance)} --handback < FILE. It prints the line "read helper hand-back <id>".`,
  `  3. Send the PM session one message with SendMessage: that line first, then one line on what it holds. ListAgents shows the PM session: the one in ${instance} whose name does not start with "helper-". When you cannot tell which one it is, or the send fails, say so to the owner and give them that line to say to the PM; the hand-back also waits for the PM's next start.`,
  '- A commit, a push, a deploy, a publish, a change of limits or of the charter needs the owner\'s own request in the PM session, and a step at a terminal needs the owner there. Tell the owner that the PM will ask for it.',
].join('\n');

// What starts the helper: the command, its folder and its arguments. `rest` goes to claude as given. With a hand-off
// file the session starts in the background, with the file as what its first message tells it to read; the message
// comes before `rest`, where an option of `rest` that takes several values cannot take it.
export function helperLaunch({ kit, instance, scratch, plugins = [], rest = [], handoff = null }) {
  const settings = {
    permissions: { deny: ['Agent', 'Task', 'Workflow'], additionalDirectories: [scratch] },
    // A read such as `git status` must not take the index lock while the PM commits.
    env: { GIT_OPTIONAL_LOCKS: '0' },
    hooks: { PreToolUse: [{ matcher: 'Bash|Write|Edit|NotebookEdit', hooks: [{ type: 'command', command: `node ${quoted(join(kit, HOOK))} ${quoted(scratch)}` }] }] },
    ...(plugins.length ? { enabledPlugins: Object.fromEntries(plugins.map(id => [id, true])) } : {}),
  };
  const first = handoff ? [...(rest.includes('--bg') || rest.includes('--background') ? [] : ['--bg']),
    `The PM session handed a conversation with the owner over to you. Read ${handoff}, answer what it leaves open, then wait for the owner.`] : [];
  return { command: 'claude', cwd: instance, args: ['--name', `helper-${basename(instance)}`, '--settings', JSON.stringify(settings), '--append-system-prompt', role({ kit, instance, scratch }), ...first, ...rest] };
}
