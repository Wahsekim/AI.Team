# CLAUDE.md

Cold-start primer for the {{PROJECT_NAME | localized at bootstrap}} team
instance. Read this first.

## Two Roots

This folder is a project **instance root** (`decisions/0009-kit-instance-separation.md`
in the kit). It holds this project's team state. The AI.Team kit is the
read-only checkout in `kit/`, pinned by `kit.lock`.

| Root | Holds | Written by this team |
|---|---|---|
| `.` (instance) | `charter.md`, `profiles/`, `agents/roster.md`, `agents/pm.local.md`, hired role files `agents/<role_id>.md`, ledgers, `memory/`, `messages/`, `decisions/`, `.claude/` | yes |
| `kit/` | role seeds, `agents/pm.md`, shared rules, templates, docs, scripts, engine source, methodologies | never |

## Path Rule

A team-relative path named in any kit document or script resolves in this
folder when it exists here, otherwise under `kit/`. Example: `agents/lifecycle.md`
is `./agents/lifecycle.md`; `agents/pm.md` is `kit/agents/pm.md`;
`scripts/validate-team.sh` is `kit/scripts/validate-team.sh`.

Run kit scripts from this folder and pass it as the root:
`kit/scripts/validate-team.sh --mode deployment .`

## Hard Rules For This Layout

- Never create, edit or delete anything under `kit/`. A kit change is made in
  the kit's own repository and arrives here as a pin update.
- Never copy a kit file into this folder to edit it. The one exception is a
  hired role's file: `kit/scripts/bootstrap-team.sh --roles <role_id> .` copies
  it here once, and from then on the instance copy is this project's.
- This team's band rows and extra PM rules go in `agents/pm.local.md`, read
  right after `kit/agents/pm.md`. The charter and the kit's PM Rules win on
  conflict; a band row there replaces the kit row of the same tier.
- After a kit upgrade, run `kit/scripts/pin-kit.sh .` (`docs/upgrade.md`).
- New project ADRs, ledger entries, lessons and memory are written here.

## Start

Then read `kit/CLAUDE.md` and follow it with the path rule above: its
authority order, PM Start Protocol and Hard Rules apply to this instance. When
the owner says `start {{PROJECT_NAME | localized at bootstrap}}` or
`start team`, begin at its PM Start Protocol. When `profiles/team-mode.json`
says the team is live in Router/Worker mode, each cycle is a batch: run
`kit/scripts/rw-batch.mjs` in the order of `kit/docs/design/router-worker/batch.md`.
Open every cycle by telling the owner "this is a batch" or "this is attended
work, no batch"; work done outside `rw-batch.mjs` is never a batch.
