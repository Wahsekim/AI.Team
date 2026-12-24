// What a sentence of a ticket deletes, renames or moves, in English and in French. The patterns ask for the paths themselves as the
// object of the verb: a sentence they do not know gives nothing, since a false hint costs the PM more trust than a missed one.
// A sentence is read as tokens, each after one space: @<n> a path of the ticket, @x any other path, a mark, or a word in lower case.
const FILL = '(?: (?:the|a|an|this|these|those|both|all|two|three|four|old|legacy|unused|obsolete|dead|stale|deprecated|empty|redundant|duplicated?|temporary|whole|entire|existing|files?|modules?|scripts?|pages?|documents?|le|la|les|ce|cette|ces|un|une|deux|trois|quatre|ancien(?:ne)?s?|vides?|inutiles?|obsolètes?|fichiers?))*';
const SEP = '(?: ,)?(?: (?:and|or|et|ou|&))?', LIST = `(?<list> @\\w+(?:${SEP}${FILL} @\\w+)*)(?!\\w)(?!${SEP}${FILL} @)`;
const HOME = '(?:from(?: the| this| our)? (?:repository|repo|project|product|codebase|(?:work |source )?tree)|du (?:dépôt|projet|produit|code))(?= (?:[.,:;!?()]|and|et|then|puis)(?: |$)|$)';
// What may follow the paths: "delete @0 imports" and "remove @0 from the list" speak of content.
const END = `(?=$| (?:[.,:;!?()]|and|et|then|puis|entirely|completely|altogether|too|aussi|entièrement|since|because|car|after|après|so|which|with|avec|${HOME})(?: |$))`;
const TARGET = `(?:(?: from @\\w+)? (?:to|into|under|as|en|vers|dans|sous)${FILL} (?:@\\w+|\\S+ (?:folder|directory)|(?:folder|directory|dossier) \\S+)|${END})`;
const TICKET = '(?:(?:this|the|ce|le|cette|la) (?:ticket|change|task|goal|worker|changement|tâche)|we|you)', MUST = '(?:must|should|will|has to|needs to|is to|doit)';
const ORDER = `(?:^| (?:[,:(]|and|et|then|puis|also|please|finally|first|next|now|enfin|files? to|fichiers? à|${TICKET}(?: ${MUST})?))(?: (?:also|then|now|completely|entirely|aussi))?`;
const STATE = '(?:^| (?:[,:(]|and|et|but|mais|then|(?:check|ensure|verify|confirm|make sure|so) that|que))';
const BE = '(?:is|are|gets?|has been|have been|(?:must|should|will|shall) be|is to be|est|sont|a été|ont été|sera|seront|doit être|doivent être)(?: (?:now|also|both|then|all|completely|entirely|aussi|entièrement|donc))*';
const VERBS = {
  deletes: { order: 'deletes?|removes?|supprime[rz]?|efface[rz]?|retire[rz]?|enl[eè]ve[rz]?', by: 'deleting|removing|supprimant|effaçant|retirant|enlevant', done: 'deleted|removed|supprimée?s?|effacée?s?|retirée?s?|enlevée?s?', after: END },
  moves: { order: 'renames?|moves?|renomme[rz]?|déplace[rz]?', by: 'renaming|moving|renommant|déplaçant', done: 'renamed|moved|renommée?s?|déplacée?s?', after: TARGET },
};
const PATTERNS = Object.entries(VERBS).flatMap(([field, { order, by, done, after }]) => [
  `${ORDER} (?:${order})${FILL}(?: :)?(?: ,)?${LIST}${after}`,
  ` (?:by (?:${by})|en (?:${by}))${FILL}${LIST}${after}`,
  `${STATE}${FILL}(?<!@\\w+${SEP}${FILL})${LIST}(?: [,)])?(?: ${BE} (?:${done})${after}| (?:${done})(?=$| [.;,)]))`,
].map(source => ({ field, pattern: new RegExp(source, 'gu') })));

// A negation or another place for the work anywhere before the paths, or a condition in their own clause.
const NOT_HERE = / (?:not|never|cannot|\S+n't|neither|nor|avoid|without|instead|rather|ne|pas|jamais|ni|sans|éviter|scope|hors|later|another)(?= |$)/u;
const ELSEWHERE = / (?:later|another|separate|follow-up|autre) (?:ticket|change|batch|step|pr|lot)(?= |$)/u;
const CONDITION = / (?:if|when|whenever|unless|while|until|before|si|quand|lorsque|avant)(?= [^,:(]*$|$)/u;

// Quoted text of several words, and a command in code marks, is what the product shows or runs.
const QUOTED = /"[^"\n]{0,4000}"|“[^”\n]{0,4000}”|«[^»\n]{0,4000}»|`[^`\n]{0,4000}`/gu, unquoted = span => (/\s/u.test(span.slice(1, -1).trim()) ? ' " ' : span);
// Names written like a path that are none.
const NO_PATH = /^(?:(?:node|next|nuxt|vue|react|express|three|d3|nest|ember)\.js|async\/await|ci\/cd|and\/or|et\/ou|client\/server|i\/o|tcp\/ip)$/iu;
const PATH_LIKE = /\/|\.[a-z]\w*$/iu, BULLET = /\n[ \t]{0,20}(?:[-*]|\d{1,3}[.)])[ \t]{1,20}(?=\S{1,300}[ \t]{0,20}(?:\n|$))/gu;
// The patterns cost more than the length of what they read, and a longer sentence is no instruction to delete a file.
const SENTENCE_MAX = 600;
const sentencesOf = text => text.normalize('NFC').replace(/’/gu, "'").replace(QUOTED, unquoted).replace(BULLET, ' , ').split(/(?<=[.!?])\s+|[;\n]+/u).filter(sentence => sentence.length <= SENTENCE_MAX);

function tokensOf(sentence, pathOf, paths) {
  return sentence.replace(/(?<!\S)([ldn])'(?=[\p{L}`"])/giu, '$1e ').split(/\s+/u).filter(Boolean).flatMap(raw => {
    if (/^[-–—]+$/u.test(raw)) return [','];
    const [, open, word, close] = /^([("'`[*“«]*)(.*?)([)"'`\]*”».,:;!?]*)$/su.exec(raw), marks = close.replace(/[^).,:;!?]/gu, '');
    const path = word && pathOf(word), said = path ? `@${paths.push(path) - 1}` : PATH_LIKE.test(word) && !NO_PATH.test(word) ? '@x' : word.toLowerCase().replace(/^@+/u, '');
    return [...(open.includes('(') ? ['('] : []), ...(said ? [said] : raw === '"' ? ['"'] : []), ...marks];
  });
}

// `[{ field: 'deletes'|'moves', path }]`: the paths the text says are deleted, or moved or renamed. `pathOf`: the path of the ticket a word names, or null.
export function goneIn(text, pathOf) {
  return sentencesOf(text).flatMap(sentence => {
    const paths = [], read = tokensOf(sentence, pathOf, paths).map(token => ` ${token}`).join('');
    return paths.length && !ELSEWHERE.test(read) ? PATTERNS.flatMap(({ field, pattern }) => [...read.matchAll(pattern)].flatMap(match => {
      const before = read.slice(0, match.index + match[0].lastIndexOf(match.groups.list));
      return NOT_HERE.test(before) || CONDITION.test(before) ? [] : [...match.groups.list.matchAll(/@(\d+)/gu)].map(([, i]) => ({ field, path: paths[i] }));
    })) : [];
  });
}
