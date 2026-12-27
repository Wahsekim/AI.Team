import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { oneCommand, byPerson, AT_TERMINAL } from './switch.mjs';
import { givenOf } from './batch-files.mjs';

// ADR 0010, amendment of 2026-12-01: a setup ticket runs one-off commands that are not among the team's confirmed commands
// (a project generator, a dependency addition). The owner confirms them by typing the code of their proposal at an
// interactive terminal; the first batch that runs them uses the confirmation up, so it covers that batch only.
const LEDGER = 'pm-decisions.md', MODE_FILE = 'profiles/team-mode.json';
export const MAX_SETUP = 10;
export const CONFIRMED = new RegExp(`^\\d{4}-\\d{2}-\\d{2} SETUP COMMANDS CONFIRMED: .*; proposal (sha256:[a-f0-9]{64}) was confirmed ${AT_TERMINAL}; commands (sha256:[a-f0-9]{64})\\.$`);
export const USED = /^\d{4}-\d{2}-\d{2} BATCH \S+ RUNS SETUP COMMANDS .*; confirmed by the owner for this batch only, proposal (sha256:[a-f0-9]{64})\.$/;
export const OWNER_COMMAND = 'node kit/scripts/team-mode.mjs setup <SETUP.json> --instance <instance-root>   (SETUP.json: {"commands": [...every setup command of the batch]})';

class Refusal extends Error {}
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const refuse = error => ({ errors: [{ code: 'SETUP_REFUSED', field: 'setup', reason: error instanceof Refusal ? error.message : `The setup commands could not be confirmed: ${error?.code ?? error?.message}` }] });
export const setupDigest = commands => digest([...new Set(commands)].sort());
export const setupProblem = commands => Array.isArray(commands) && commands.length >= 1 && commands.length <= MAX_SETUP && commands.every(oneCommand) && new Set(commands).size === commands.length ? null
  : `setupCommands must list 1 to ${MAX_SETUP} distinct commands, each printable ASCII on one line, at most 300 characters, with single spaces${Array.isArray(commands) ? givenOf(commands.map((command, n) => [`command ${n + 1}`, command]), 300) : ''}`;

function proposal({ teamRoot, instanceRoot, commands }) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  const profile = readJSON(join(instance, MODE_FILE));
  need(profile?.mode === 'router-worker' && profile.status === 'live', 'The team is not live in Router/Worker mode');
  const problem = setupProblem(commands);
  need(!problem, problem);
  return { instance, body: proposalOf(commands) };
}
const proposalOf = commands => {
  const listed = [...commands].sort(), body = { schemaVersion: 1, stage: 'setup-proposed', commands: listed, covers: 'the next batch that runs these commands, and no other', commandsDigest: setupDigest(listed) };
  return { ...body, digest: digest(body) };
};
export function proposeSetup(options) { try { return proposal(options).body; } catch (error) { return refuse(error); } }

export function confirmSetup({ confirm, atTerminal, ...options }) {
  try {
    const { instance, body } = proposal(options);
    need(confirm === body.digest, 'The code does not confirm these setup commands; nothing was changed');
    need(byPerson(atTerminal), `Setup commands are confirmed only when the owner types their code at an interactive terminal, with: ${OWNER_COMMAND}; nothing was changed`);
    const at = new Date().toISOString();
    appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} SETUP COMMANDS CONFIRMED: ${body.commands.length} command(s) for the next batch that runs them (${body.commands.join(' | ')}); proposal ${body.digest} was confirmed ${AT_TERMINAL}; commands ${body.commandsDigest}.\n`);
    const record = { schemaVersion: 1, stage: 'setup-confirmed', commands: body.commands, commandsDigest: body.commandsDigest, proposal: body.digest, confirmedAt: at };
    return { ...record, digest: digest(record) };
  } catch (error) { return refuse(error); }
}

// The digest of the owner's latest confirmation of exactly these commands that no batch has used, or null. A line counts only
// when it names the proposal these commands make, so a line written by hand must also carry that proposal's digest.
export function unusedSetup(instance, commands) {
  const { commandsDigest: wanted, digest: proposed } = proposalOf(commands);
  let text; try { text = readFileSync(join(instance, LEDGER), 'utf8'); } catch { return null; }
  return unusedIn(text, { wanted, proposed });
}
export const unusedIn = (text, { wanted, proposed }) => text.split(/\r?\n/).reduce((open, line) => {
  const confirmed = CONFIRMED.exec(line);
  if (confirmed) return confirmed[2] === wanted && confirmed[1] === proposed ? confirmed[1] : open;
  return USED.exec(line)?.[1] === open ? null : open;
}, null);
// The ledger line by which a batch uses a confirmation up; `unusedSetup` reads it.
export const usedLine = (at, runId, tickets, proposalDigest) => `${at.slice(0, 10)} BATCH ${runId} RUNS SETUP COMMANDS for ${tickets.map(ticket => `${ticket.id} (${ticket.setupCommands.join(' | ')})`).join(', ')}; confirmed by the owner for this batch only, proposal ${proposalDigest}.\n`;
