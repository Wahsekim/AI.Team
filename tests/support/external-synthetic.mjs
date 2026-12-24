// Texts that look like secrets and personal data, built at run time so no line of the repository looks like a real
// credential.
export const at = (...parts) => parts.join('');
export const SECRET_LIKE = [
  at('const CREDENTIAL', '_FILE = "fixtures/', 'w'.repeat(12), '.json";'),
  at('API_', 'TOKEN', '=', 'v'.repeat(16)),
  at('gh', 'p_', 'a1'.repeat(18)),
  at('-----BEGIN ', 'OPENSSH PRIVATE KEY-----\n', 'A'.repeat(60), '\n-----END OPENSSH PRIVATE KEY-----'),
  at('// owner jo.doe', '@', 'mailhost.dev, +33 6 12 34 56 78'),
].join('\n');
