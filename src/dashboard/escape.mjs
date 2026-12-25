const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = value => String(value === undefined ? 'not recorded' : value).replace(/[&<>"']/g, c => ENTITIES[c])
