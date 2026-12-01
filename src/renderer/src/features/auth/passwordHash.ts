/**
 * Checks a password against the license admin hash the license server sends on activation:
 *   pbkdf2$sha256$<iterations>$<salt base64>$<hash base64>
 * (same format as omnipos-server src/common/password.ts). The server never sends or stores the
 * plain password; WebCrypto runs the same PBKDF2 here.
 */
export function isPasswordHash(v: unknown): v is string {
  return typeof v === 'string' && /^pbkdf2\$sha256\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/.test(v);
}

const fromBase64 = (b64: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export async function verifyPasswordHash(password: string, stored: string): Promise<boolean> {
  if (!isPasswordHash(stored)) return false;
  if (!globalThis.crypto?.subtle) throw new Error('This computer cannot check the admin password (WebCrypto unavailable).');
  const [, , iter, saltB64, hashB64] = stored.split('$');
  const expected = fromBase64(hashB64);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(saltB64), iterations: Number(iter) },
    key,
    expected.length * 8
  );
  const actual = new Uint8Array(bits);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

const toBase64 = (bytes: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
};

/**
 * Hashes a password on this device (used by the owner's admin PC for staff passwords), so only
 * the hash travels through the cloud. Same format as the till and the license server.
 */
export async function hashPassword(password: string, iterations = 120_000): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('This computer cannot hash passwords (WebCrypto unavailable).');
  const salt = new Uint8Array(new ArrayBuffer(16));
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return `pbkdf2$sha256$${iterations}$${toBase64(salt)}$${toBase64(new Uint8Array(bits))}`;
}
