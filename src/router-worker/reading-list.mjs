// What a wrapper names to read: shared by staging, the review brief and scripts/measure-context.sh.
const MENTION = /(?<![A-Za-z0-9_./-])((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.md)(?![A-Za-z0-9_/-])/g;
export const mentions = text => [...new Set([...text.matchAll(MENTION)].map(m => m[1]).filter(path => !path.startsWith('kit/') && !path.includes('..')))].sort();

const LISTED = /(?<![A-Za-z0-9_./-])(\/?(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.md)(?![A-Za-z0-9_/-])/g;
// A seed-made wrapper lists its reads as the bullets under "Read before work"; the files it names elsewhere (the roster, the PM's
// rules) are not its reading. A wrapper without that list, a Router/Worker draft, names only what it reads.
export const readingListOf = text => {
  const rows = text.split('\n'), from = rows.findIndex(row => row.startsWith('Read before work'));
  if (from === -1) return mentions(text);
  const first = rows.findIndex((row, i) => i > from && row.startsWith('- ')), bullets = [];
  for (let i = first; i !== -1 && i < rows.length && (rows[i].startsWith('- ') || /^\s+\S/.test(rows[i])); i++) bullets.push(rows[i]);
  return [...new Set([...bullets.join('\n').matchAll(LISTED)].map(m => m[1]))];
};
// What a wrapper has its worker read, for scripts/measure-context.sh: the "Read before work" bullets, or else the files named in the
// sentences that start with "Read" (a Router/Worker draft); a file only mentioned ("copied from agents/roster.md") is not read.
// A kit/ path is the same file, found under kit/.
export const readsOf = text => {
  const listed = text.split('\n').some(row => row.startsWith('Read before work')) ? readingListOf(text)
    : text.split(/(?<=[.!?])\s+|\n+/).filter(sentence => /^Read\s/.test(sentence.trim())).flatMap(sentence => [...sentence.matchAll(LISTED)].map(m => m[1]));
  return [...new Set(listed.map(path => path.replace(/^kit\//, '')))];
};
