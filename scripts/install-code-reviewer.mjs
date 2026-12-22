#!/usr/bin/env node
// Staffs the code reviewer in a live Router/Worker team installed before the kit had one (ADR 0011, amendment of
// 2026-12-22), and records that the commits made outside the kit until now were not reviewed by it. A file that is
// there with other content is never overwritten. pin-kit.sh runs it; run it by hand after a refusal, or after a team
// packed without this reviewer came back from holiday/. A specialist team and a kit checkout are left alone.
//
// Usage: node kit/scripts/install-code-reviewer.mjs [--check] ROOT
//   --check  writes nothing; says what would be written.
import { installCodeReviewer } from '../src/router-worker/code-reviewer.mjs'

const args = process.argv.slice(2), check = args[0] === '--check', rest = check ? args.slice(1) : args
const { code, lines } = rest.length !== 1 || rest[0].startsWith('-') ? { code: 1, lines: ['FAIL - args: usage: install-code-reviewer.mjs [--check] ROOT'] } : installCodeReviewer(rest[0], { check })
console.log(lines.join('\n'))
process.exitCode = code
