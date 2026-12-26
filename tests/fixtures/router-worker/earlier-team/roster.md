# Agent Roster

| Role id | Display | Role file | Wrapper file | Base agent source | Model | Reasoning | Tier | Status |
|---|---|---|---|---|---|---|---|---|
| `pm` | PM | `agents/pm.md` | main session | synthetic | inherits main session | medium | persistent | active |
| `backend` | `{{BACKEND_NAME | default:Backend}}` | `agents/backend.md` | `.claude/agents/tag-list-fixture-backend.md` | synthetic | opus | high | standing | active |
| `coach` | Coach | `agents/coach.md` | none | synthetic | opus | medium | on demand | dormant |
