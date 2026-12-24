import { readFileSync, lstatSync } from 'node:fs';
import { TICKET_ID } from './ticket-id.mjs';

// The files a batch leaves in the team's root, by name, and how their text and ids are read and shown.

export const BATCH_FILE = 'rw-batch.json', LAUNCH_FILE = 'rw-batch-launch.js', AFTER_FILE = 'rw-batch-after.json', PROGRESS_FILE = 'rw-batch-commits.json', RETURN_FILE = 'rw-batch-return.json', SETTLE_FILE = 'rw-batch-settlement.json', ARCHIVE = 'batches';
// What a batch leaves in the team's root, by the name it takes in the archive. The root is cleared in this
// order: the files that name the run go last, so a clearing that died is finished by the next commit.
export const REVIEW_FILE = reviewer => `rw-batch-review-${reviewer}.json`, VERDICTS_FILE = 'rw-batch-reviews.json', RESOLUTION_FILE = 'rw-batch-resolution.json', EXTERNAL_FILE = 'rw-batch-external.json';
export const RECORDS = { 'resolution.json': RESOLUTION_FILE, 'reviews.json': VERDICTS_FILE, 'external.json': EXTERNAL_FILE, 'launch.js': LAUNCH_FILE, 'return.json': RETURN_FILE, 'settlement.json': SETTLE_FILE, 'batch.json': BATCH_FILE, 'after.json': AFTER_FILE, 'commits.json': PROGRESS_FILE };
export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export { TICKET_ID };
// Line and paragraph separators break a line too; bidi controls make a ledger line read other than it is.
export const UNSAFE = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
const MAX_LINE = 200;
export const oneLine = text => typeof text === 'string' && text.length > 0 && text.length <= MAX_LINE && text === text.trim() && !text.match(UNSAFE);
// What a refusal adds for a text over its limit, or for each of several texts by name: the length given; nothing for a text refused for another reason.
export const given = (text, max = MAX_LINE) => typeof text === 'string' && text.length > max ? ` (${text.length} given)` : '';
export const givenOf = (texts, max = MAX_LINE) => { const over = texts.filter(([, text]) => given(text, max)).map(([name, text]) => `${name}: ${text.length} given`); return over.length ? ` (${over.slice(0, 5).join(', ')}${over.length > 5 ? '; ...' : ''})` : ''; };
const MODE_FILE = 'profiles/team-mode.json', JOURNAL = 'holiday/.switch-in-progress.json', LEDGER = 'pm-decisions.md';

const refuse = (reason, code = 'BATCH_REFUSED') => ({ errors: [{ code, field: 'batch', reason }] });
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
export const plain = text => String(text).replace(UNSAFE, '?');

export { MODE_FILE, JOURNAL, LEDGER, refuse, exists, readJSON };
