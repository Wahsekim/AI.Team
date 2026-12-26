# Staffing (hiring / retirement phase)

Idle roles cost bootstrap tokens,
wrapper maintenance, and validation surface — and an 11-role team on a 2-week
CLI tool is theater. Staffing is a bootstrap STEP (before wrapper
instantiation) plus a standing expand/retire loop owned by the Coach
(RECRUITER mission — `agents/coach.md`) with owner ratification.

Roster mechanics: every role row carries `status: active | dormant |
not-hired` (`agents/roster.md`). Wrappers exist ONLY for `active`
rows; `scripts/validate-team.sh` enforces exactly that (non-active rows are
skipped by the wrapper check).

## Expansion triggers (mechanical — evidence, not vibes)

The Coach proposes a hire when a trigger fires; the owner ratifies. Triggers:

1. **Standing-trigger fire on a dormant role** — e.g. first auth-touching
   change while `security` is dormant (standing trigger: any
   auth/session/cookie/payment-touching change): activate it for that ticket and keep it
   active.

## Retirement triggers

1. **Idle** — a role with no dispatch for `{{IDLE_CYCLES_N | default:15}}`
   lifecycle entries → mark `dormant` (wrapper may stay on disk; roster status
   governs).
2. **Long-dormant** — dormant for `{{DORMANT_CYCLES_M | default:30}}` further
   entries → mark `not-hired`; delete or archive the wrapper.
3. Event-triggered roles (`coach`, `auditor`, `chaos`, `security`) are exempt
   from idle-retirement while their triggering workflows are enabled — they
   are meant to be quiet.

## Hire/retire protocol

Every staffing change, both directions:

1. Coach states the trigger + evidence (lifecycle entries).
2. Owner acks (hire/retire is an owner-ratified change — `docs/owner-contract.md`).
3. **One-line ADR** in `decisions/` (e.g. `NNNN-hire-security-role.md`: trigger,
   evidence, status change) + index in `decisions/README.md`.
4. PM updates `agents/roster.md` status column; creates the wrapper (hire) or
   archives it (retire → not-hired); creates `agents/<role_id>.md` if absent
   (two-root instance: the PM copies the kit role file into the instance and
   fills it).
5. Run `scripts/validate-team.sh` — it must exit 0 after the change.

## Anti-patterns

- Instantiating all wrappers "to be safe" — validation surface without
  evidence of need.
- Hiring on one failure (single occurrence ≠ class; see FC-10 — second
  occurrence is the line).
- Retiring the verifier. `worker-check` is never retired while any code-shipping work
  exists; the verification gate is unconditional.
- Fire/replace theater — improving a role's brief/overlay beats replacing the
  role (`agents/self-improvement.md` Anti-Pattern).

## Router/Worker mode

A new team is a Router/Worker team
([ADR 0010](../decisions/0010-router-worker-second-mode.md)): no role is hired
by hand. The instance is
bootstrapped with `kit/scripts/bootstrap-team.sh`, which seeds no roster; its
verdict is `INSTANTIATED-PENDING-INSTALL` once the interview is done. Then:

1. The PM drafts the request from the project profile:
   `node kit/scripts/team-mode.mjs request --instance . > REQUEST.json`
   (`--model <id>` for another model than `opus`, `--ui` for a UI project). It
   carries the three workers and the four governance roles with their model,
   effort, turn limit and tools, and the limits. It is refused while
   `profiles/project.md` leaves the name, slug, product repository or a
   workflow status unanswered.
2. The PM shows the request to the owner and edits it as the owner asks.
3. **The owner** runs the install in a terminal and types the code it asks for:
   `node kit/scripts/team-mode.mjs install REQUEST.json` from the instance root.
   A PM session cannot confirm it. The proposal on screen is what is confirmed:
   staffing, limits, the files that are put in place. After it,
   `scripts/validate-team.sh --mode deployment` exits 0.

A team of an earlier kit changes mode with
`team-mode.mjs switch rw` instead (`docs/design/router-worker/mode-switch.md`). The limits of a Router/Worker
team are changed later with `team-mode.mjs limits LIMITS.json --instance .`,
confirmed the same way.
