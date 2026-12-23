// Whether two path grants meet.

// Compared without case: on a case-insensitive file system src/A.js and src/a.js are one file. Only for whether two claims meet;
// whether a path lies inside a ticket's grant is `within`, exact, as after and the hook judge it.
export const covers = (grant, other) => { const [g, o] = [grant.toLowerCase(), other.toLowerCase()]; return g.endsWith('/**') ? o === g || o.startsWith(g.slice(0, -2)) : o === g; };
export const overlap = (a, b) => covers(a, b) || covers(b, a);
// A sensitive entry written as a bare folder guards everything under it.
export const guards = (guarded, path) => overlap(path, guarded) || (!guarded.endsWith('/**') && overlap(path, `${guarded}/**`));
