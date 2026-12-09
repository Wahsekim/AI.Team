#!/usr/bin/env node
// UserPromptSubmit hook: closes an owner to-do from a message that is only its line ("todo 3: done", "todo 15: accept"),
// otherwise reminds the PM of the open numbers. Always exits 0: it never blocks the prompt.
// What it prints is one line, added to the model's context. Contract: docs/dashboard.md, "Owner to-do".
import { readFileSync } from 'node:fs';
import { answerPrompt } from '../../src/dashboard/todo-answer.mjs';

let line;
try {
  const prompt = JSON.parse(readFileSync(0, 'utf8'))?.prompt;
  line = typeof prompt === 'string' ? answerPrompt(process.env.CLAUDE_PROJECT_DIR ?? '', prompt) : 'owner-todo hook: the input holds no prompt';
} catch (error) { line = `owner-todo hook: could not read its input (${error.message})`; }
if (line) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: line } }) + '\n');
