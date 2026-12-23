import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { projectsOf } from './review-judge.mjs';
import { plain } from './batch-files.mjs';

const AGENT_ID = /^[A-Za-z0-9_-]+$/;
const foldersOf = dir => { try { return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(dir, entry.name)); } catch { return []; } };

// The transcript of the Agent-tool subagent `id`, where the review judge requires it: <projects>/<project>/<session>/subagents/agent-<id>.jsonl.
export function agentTranscript(id, projectsRoot = projectsOf()) {
  const searched = `${projectsRoot}/*/*/subagents/agent-${plain(String(id))}.jsonl`;
  if (typeof id !== 'string' || !AGENT_ID.test(id)) return { problem: `The agent id ${plain(String(id))} is not one Claude Code gives: letters, digits, - and _ only. Nothing was judged` };
  const found = foldersOf(projectsRoot).flatMap(foldersOf).map(session => join(session, 'subagents', `agent-${id}.jsonl`)).filter(file => existsSync(file)).sort();
  if (found.length === 1) return { file: found[0] };
  return { problem: found.length ? `${found.length} transcripts match ${searched}: ${found.join(', ')}. Name one with --transcript. Nothing was judged` : `No transcript matches ${searched}. Nothing was judged` };
}
