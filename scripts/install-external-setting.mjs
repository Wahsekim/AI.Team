#!/usr/bin/env node
// Writes profiles/external-reviewer.json with the defaults when it is missing, never over one, and prints the setting's
// line (ADR 0012, decision 15). bootstrap-team.sh --mode router-worker and pin-kit.sh run it; a specialist team is left alone.
//
// Usage: node kit/scripts/install-external-setting.mjs [--check] ROOT
//   --check  writes nothing; says what would be written.
import { installSetting } from '../src/router-worker/external-setting.mjs'

const args = process.argv.slice(2), check = args[0] === '--check', rest = check ? args.slice(1) : args
if (rest.length !== 1 || rest[0].startsWith('-')) {
  console.log('FAIL - args: usage: install-external-setting.mjs [--check] ROOT')
  process.exitCode = 1
} else {
  console.log(installSetting(rest[0], check))
}
