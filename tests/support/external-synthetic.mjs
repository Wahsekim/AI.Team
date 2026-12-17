// Synthetic secrets and personal data for the external reviewer's disclosure tests, built at run time so no line of
// the repository looks like a real credential.
export const at = (...parts) => parts.join('');
export const SYNTHETIC = {
  'private-key': at('-----BEGIN ', 'OPENSSH PRIVATE KEY-----\n', 'b3Blbn', 'A'.repeat(60), '\n-----END OPENSSH PRIVATE KEY-----'),
  'access-token': at('AKI', 'A', 'Q'.repeat(16)),
  'access-token#github': at('gh', 'p_', 'a1'.repeat(18)),
  'access-token#slack': at('xo', 'xb-', '1234567890-abcdefghij'),
  'access-token#jwt': at('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiJ4In0', '.', 'c2lnbmF0dXJlc2lnbmF0dXJl'),
  'authorization-header': at('Authorization: ', 'Bearer ', 'z'.repeat(24)),
  'cookie-header': at('Cookie: ', 'session=', 'q'.repeat(20)),
  'credential-assignment': at('const password = ', '"', 'w'.repeat(12), '"'),
  'credential-assignment#env': at('API_TOKEN', '=', 'v'.repeat(16)),
  email: at('jo.doe', '@', 'mailhost.dev'),
  phone: '+33 6 12 34 56 78',
  'phone#nanp': '(555) 123-4567',
  'postal-address': '221 Baker Street',
  'postal-address#fr': '12 rue des Lilas',
  'identity-number': '123-45-6789',
  'identity-number#iban': 'GB82 WEST 1234 5698 7654 32',
  'payment-card': '4111 1111 1111 1111',
};
