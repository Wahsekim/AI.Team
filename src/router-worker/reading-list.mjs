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
// sentences that say read (a Router/Worker draft: "Read X", or an edited "Also read X"); a file only mentioned ("copied from
// agents/roster.md") is not read. A sentence that says not to read counts too: the meter errs on the side of counting.
export const readsOf = text => text.split('\n').some(row => row.startsWith('Read before work')) ? readingListOf(text)
  : [...new Set(text.split(/(?<=[.!?])\s+|\n+/).filter(sentence => /\bread\b/i.test(sentence)).flatMap(sentence => [...sentence.matchAll(LISTED)].map(m => m[1])))];
