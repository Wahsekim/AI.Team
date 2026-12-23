import { originReason } from './scan-decisions.mjs';
import { guards } from './path-grants.mjs';

// Why a ticket is always reviewed.

// ADR 0011, decision 6: why a ticket is always reviewed by Security. Decision 12 bounds the worker by `paths`,
// so the sensitive paths are judged against `paths`, not against the plan. An origin sends it to the Architect (scan-decisions.mjs).
export const declaredOf = (ticket, sensitivePaths) => [...(ticket.riskFlags ?? []).map(flag => `riskFlag:${flag}`), ...(ticket.setupCommands ? ['setup'] : []),
  ...sensitivePaths.filter(guarded => ticket.paths.some(path => guards(guarded, path))).map(guarded => `sensitivePath:${guarded}`), ...(ticket.origin ? [originReason(ticket.origin)] : [])];
