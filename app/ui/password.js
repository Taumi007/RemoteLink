// Vorschlag für ein Passwort: vier Gruppen ohne verwechselbare Zeichen, rund 99 Bit
const Z = 'abcdefghjkmnpqrstuvwxyz23456789'; export const MIN = 14;
export function suggest() { let o = ''; while (o.length < 23) { if (o.length % 6 === 5) o += '-'; const b = crypto.getRandomValues(new Uint8Array(1))[0]; if (b < Z.length * 8) o += Z[b % Z.length]; } return o; }
