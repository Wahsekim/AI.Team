# Claude Integration

This template preserves the useful Claude-facing structure from the source team workspace:

- root `CLAUDE.md` as the cold-start index;
- `.claude/agents/` project-scoped wrappers;
- `.claude/workflows/run-n-rounds.js` — the count-directed loop engine
  (contract: `docs/engine.md`);
- agent overlays and brief templates;
- watchdog hooks for unattended sessions;
- process logs that survive context resets.

## Root `CLAUDE.md`

The root `CLAUDE.md` should stay short enough for cold starts:

1. what the repo is;
2. where the team folder lives;
3. where the product folder lives;
4. start/stop protocol;
5. hard rules that should not require searching.

Detailed behavior belongs in `agents/pm.md`, `charter.md` (instantiated from
its template at bootstrap), and profiles.

## Project-Scoped Agent Wrappers

The install of the team creates the wrappers for the local
Claude agent registry (`.claude/agents/`). Seeds never live inside the registry
directory: the runtime registers every frontmatter file there as a live agent.

The wrapper should:

- name the project-specific agent, not a generic all-purpose worker;
- point to this project's role overlay or template;
- point to `profiles/project.md` and `profiles/stack.md`;
- set or document model, reasoning effort, and token budget;
- say workers report to PM only;
- avoid hardcoding stack commands outside `profiles/stack.md`.

Project wrappers are the only deployment mode. There is no inline fallback: the
write boundary names each worker by its wrapper. The PM must have concrete
`.claude/agents/*.md` wrappers for every spawnable active role. Only an earlier
team that already declares inline mode in `agents/roster.md` keeps it until its
owner switches the team.

Do not dispatch active roles as all-purpose or general-purpose agents when a
specific wrapper exists. That loses the role model, reasoning profile, and
specialist persona.

## Watchdog

`scripts/watchdog/` contains the source project's hang-detection scripts copied forward.
Use `scripts/watchdog/INSTALL.template.md` and replace placeholders before
installing.

The watchdog does not solve every runtime issue. It preserves one important
capability: if an unattended tool call hangs for too long, the owner gets a
heartbeat-based signal instead of discovering it hours later.

## Existing `CLAUDE.md` In Product Repos

For existing projects, do not overwrite the product's `CLAUDE.md`. Add a short
section pointing to this team folder instead:

```md
## AI Team

Team process lives in `AI.Team/`. Start with `AI.Team/CLAUDE.md`.
Product code rules in this file remain authoritative for code work.
```

## Your Own Claude Code Settings

Every Claude Code session on a machine loads that user's own configuration as
well as the team's: `~/.claude/CLAUDE.md`, the rule files under
`~/.claude/rules/`, `~/.claude/settings.json` (hooks, permissions, plugins) and
its plugins' session hooks. A team session started there (the PM, a headless
`claude -p` batch, and its workers) follows those instructions too. Two
machines with different user settings run the same kit differently, and a
personal rule can conflict with a worker's brief (for instance a rule to
research the web before writing code, which a worker's closed shell refuses).

To run the team with the kit's instructions only, give its sessions a
configuration folder of their own:

```sh
CLAUDE_CONFIG_DIR="$HOME/.claude-team" claude          # the PM, in the team root
CLAUDE_CONFIG_DIR="$HOME/.claude-team" claude -p "..."  # a headless batch
```

That folder holds its own login, settings and plugins: log in once with it,
and add to it only what the team needs. Without it, record in the instance's
`CLAUDE.md` that the team runs with the owner's user settings.

## Helper Session

To talk about the team while the PM works, start a helper session beside it
instead of asking the PM: each question to the PM costs a turn at its full
context and stays in its history.

Say `start helper` to the PM: it starts the helper as a background session and
gives back the line that opens it (`claude attach <id>`; `claude agents` lists
it as `helper-<team folder>`). The session waits for a first message. Or start
it from the team root, in a terminal of its own or in the background:

```sh
node scripts/helper.mjs            # kit/scripts/ in a two-root team; --instance <team root> from another folder
node scripts/helper.mjs -- --bg    # as a background session
```

Claude Code starts a background session only in a folder whose trust prompt
was accepted, which a team folder with a PM session is.

The PM also hands a side conversation over by itself (`agents/pm.md`, "Helper
Session"): a question that is not about the batch or cycle in progress and
needs more than a short answer is not answered in the PM's context. The PM
pipes a hand-off to `node scripts/helper.mjs --handoff`, which keeps the text
in the helper's scratch folder and starts the helper in the background with
that file as the first thing to read, so the helper opens on the question.
Each hand-off starts a helper session of its own; `claude stop <id>` ends one.
The PM cannot run `/compact` itself, the owner can: that is what frees the
PM's context of a conversation already held there. For a short question about what the PM
is doing, `/btw <question>` is answered from the PM's context without entering
its history.

When you decide something with the helper that the PM must know or act on, you
do not repeat it. The helper closes the to-dos you answered, with your words
quoted (one whose steps name an expected output stays open for the PM, which
checks it), writes a hand-back of at most a page and sends the PM session one
message that names it:

```sh
node scripts/helper.mjs --handback < <file>      # the helper: keeps the text, prints "read helper hand-back <id>"
node scripts/helper.mjs --read-handback <id>     # the PM, on that line or at its start: prints the text and marks it read
```

The text is refused when it is empty or over 4,000 bytes. Both commands refuse
a folder that is not a team's instance (no `charter.md` and no
`profiles/team-mode.json`) and a `helper-handbacks` that is a symbolic link or
not a folder. The read command also refuses an entry that is not a regular file.
The text is kept in
`helper-handbacks/` in the team's folder, as `<id>.md` until it is read and as
`<id>.read.md` after that. The first hand-back adds the folder to the team's
`.gitignore` when no rule covers it. Nothing deletes a hand-back; you can.
The PM acts on the hand-back, never on the message alone. When the helper cannot
tell which session is the PM, or the message fails, it says so and gives you the
line `read helper hand-back <id>` to say to the PM. An unread hand-back also
waits for the PM's next start: `scripts/pm-start.mjs` lists
the unread ones by id, date and size, with none of their text, and the PM reads
them then. A hand-back or a message does
not replace a step you must do at a terminal, and it does not lift a hard rule.
It is not your request for a commit, a push, a deploy, a publish or a change of
limits or of the charter: the PM asks you for that in its own session.

The helper is a separate Claude Code session in the team's folder, with its own
context: only its hand-backs and the message that names one reach the PM. The launch sets two limits for that
session only (`src/helper/launch.mjs`):

- no `Agent`, `Task` or `Workflow` tool, so it cannot dispatch a worker or run the engine;
- a hook (`scripts/hooks/helper-boundary.mjs`) refuses a file-tool write outside
  its scratch folder, a `git` or `gh` command that is not a read, and the batch tools.

Its role text tells it to read the team's state with `scripts/pm-start.mjs` and
never a log whole. The hook guards against a mistake, not against intent: a
shell command can still write a file, and a command whose own words spell a
git write outside quotes, such as a comment, is refused too. The plugins named in the team's `profiles/helper.json`
(`{"plugins": ["<plugin>@<marketplace>"]}`, a file the owner writes) are on for
the helper only, whatever the folder's settings say, and
`--plugin <plugin@marketplace>` adds one for a single launch. `--scratch <folder>` moves its scratch folder (default: a folder per team
under the system's temporary directory), `--print` shows the launch without
starting it, and what follows `--` goes to `claude` as given. A decision taken
with the helper reaches the team through its hand-back.
