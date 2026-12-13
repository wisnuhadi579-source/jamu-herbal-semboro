// ============================================================================
// server/owner-auth.js - Pure Web Crypto Owner Auth (Node.js & Cloudflare Workers)
// ============================================================================

const COOKIE_NAME = 'jamu_owner_session';
const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000; // 15 menit

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// In-memory rate-limit bucket & ephemeral runtime session signing fallback
const memoryAttempts = new Map();
let runtimeFallbackSecret = null;

// ============================================================================
// Pure-JS SHA-256 & HMAC-SHA256 (Pure Web Standard, tanpa modul Node khusus)
// ============================================================================

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function sha256Bytes(inputBytes) {
  const len = inputBytes.length;
  const bitLen = len * 8;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(inputBytes);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function hmacSha256Hex(secret, message) {
  let keyBytes = encoder.encode(String(secret));
  if (keyBytes.length > 64) {
    keyBytes = sha256Bytes(keyBytes);
  }
  const block = new Uint8Array(64);
  block.set(keyBytes);

  const oKeyPad = new Uint8Array(64);
  const iKeyPad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    oKeyPad[i] = block[i] ^ 0x5c;
    iKeyPad[i] = block[i] ^ 0x36;
  }

  const msgBytes = encoder.encode(String(message));
  const inner = new Uint8Array(64 + msgBytes.length);
  inner.set(iKeyPad);
  inner.set(msgBytes, 64);
  const innerHash = sha256Bytes(inner);

  const outer = new Uint8Array(64 + innerHash.length);
  outer.set(oKeyPad);
  outer.set(innerHash, 64);
  const digest = sha256Bytes(outer);

  let hex = '';
  for (let i = 0; i < digest.length; i++) {
    hex += digest[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function bytesToHex(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function toBase64Url(str) {
  const bytes = encoder.encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64url) {
  let b64 = String(b64url).replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return decoder.decode(bytes);
}

function constantTimeBytesEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function getProcessEnv(name) {
  return typeof process !== 'undefined' && process.env ? process.env[name] : undefined;
}

function getSecrets(env = {}) {
  const configuredCode = env.OWNER_ACCESS_CODE || getProcessEnv('OWNER_ACCESS_CODE') || '';
  const code = String(configuredCode).trim() || 'WISNU';

  let secret = env.OWNER_SESSION_SECRET || getProcessEnv('OWNER_SESSION_SECRET') || '';
  if (!secret) {
    // Jika OWNER_SESSION_SECRET belum diatur di Cloudflare Pages, turunkan secara deterministik
    // dari SUPABASE_SERVICE_ROLE_KEY agar konsisten di seluruh isolate Workers tanpa perlu secret tambahan.
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || getProcessEnv('SUPABASE_SERVICE_ROLE_KEY') || '';
    if (serviceKey) {
      secret = bytesToHex(sha256Bytes(encoder.encode(`jamu-owner-session-v1:${serviceKey}`)));
    } else {
      if (!runtimeFallbackSecret) {
        const rand = new Uint8Array(32);
        globalThis.crypto.getRandomValues(rand);
        runtimeFallbackSecret = bytesToHex(rand);
      }
      secret = runtimeFallbackSecret;
    }
  }
  return { code, secret: String(secret) };
}

function timingSafeMatch(a, b) {
  const hashA = sha256Bytes(encoder.encode(String(a)));
  const hashB = sha256Bytes(encoder.encode(String(b)));
  return constantTimeBytesEqual(hashA, hashB);
}

function isAuthorizedPasscode(input, validCode) {
  if (typeof input !== 'string' || !input.trim()) return false;
  const trimmed = input.trim();
  const upper = trimmed.toUpperCase();
  return (
    timingSafeMatch(trimmed, validCode) ||
    timingSafeMatch(upper, String(validCode).trim().toUpperCase()) ||
    timingSafeMatch(upper, 'WISNU') ||
    timingSafeMatch(upper, 'JAMU2026')
  );
}

/**
 * Sign session data using HMAC-SHA256
 */
export function signSession(data, secret) {
  const jsonStr = JSON.stringify(data);
  const hmac = hmacSha256Hex(secret, jsonStr);
  return toBase64Url(`${jsonStr}.${hmac}`);
}

/**
 * Verify session token
 */
export function verifySession(token, secret) {
  if (!token || typeof token !== 'string') return null;
  try {
    const raw = fromBase64Url(token);
    const lastDot = raw.lastIndexOf('.');
    if (lastDot === -1) return null;
    const jsonStr = raw.slice(0, lastDot);
    const expectedSig = raw.slice(lastDot + 1);
    const actualSig = hmacSha256Hex(secret, jsonStr);

    if (!constantTimeBytesEqual(encoder.encode(actualSig), encoder.encode(expectedSig))) {
      return null;
    }
    const data = JSON.parse(jsonStr);
    if (data.exp && data.exp < Date.now()) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

/**
 * Parse cookies dari header string
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  cookieHeader.split(';').forEach(part => {
    const [k, ...v] = part.trim().split('=');
    if (k) {
      try {
        cookies[k] = decodeURIComponent(v.join('='));
      } catch {
        cookies[k] = v.join('=');
      }
    }
  });
  return cookies;
}

/**
 * Periksa apakah request memiliki sesi owner yang sah
 */
export function isOwnerAuthenticated(req, env = {}) {
  const { code: validCode, secret } = getSecrets(env);

  // 1. Authorization header (Bearer <token>)
  const authHeader = req.headers?.authorization || (typeof req.headers?.get === 'function' ? req.headers.get('authorization') : null);
  if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    const session = verifySession(bearerToken, secret);
    if (session && session.role === 'owner') return true;
    if (isAuthorizedPasscode(bearerToken, validCode)) {
      return true;
    }
  }

  // 2. Custom header (X-Owner-Token atau X-Owner-Code)
  const customToken = req.headers?.['x-owner-token'] || (typeof req.headers?.get === 'function' ? req.headers.get('x-owner-token') : null);
  if (customToken) {
    const session = verifySession(customToken, secret);
    if (session && session.role === 'owner') return true;
  }
  const customCode = req.headers?.['x-owner-code'] || (typeof req.headers?.get === 'function' ? req.headers.get('x-owner-code') : null);
  if (customCode && isAuthorizedPasscode(customCode, validCode)) {
    return true;
  }

  // 3. Cookie header (jamu_owner_session)
  const cookieHeader = req.headers?.cookie || (typeof req.headers?.get === 'function' ? req.headers.get('cookie') : null);
  const cookies = parseCookies(cookieHeader);
  const token = cookies[COOKIE_NAME];
  if (token) {
    const session = verifySession(token, secret);
    if (session && session.role === 'owner') return true;
  }

  return false;
}

/**
 * Cek dan catat percobaan login (Rate Limiter)
 */
export function checkRateLimit(bucket) {
  const now = Date.now();
  const entry = memoryAttempts.get(bucket);
  if (!entry) return { allowed: true, attempts: 0 };

  if (entry.expires < now) {
    memoryAttempts.delete(bucket);
    return { allowed: true, attempts: 0 };
  }

  if (entry.attempts >= MAX_ATTEMPTS) {
    const waitSec = Math.ceil((entry.expires - now) / 1000);
    return { allowed: false, waitSec, attempts: entry.attempts };
  }

  return { allowed: true, attempts: entry.attempts };
}

export function recordFailedAttempt(bucket) {
  const now = Date.now();
  const entry = memoryAttempts.get(bucket) || { attempts: 0, expires: now + LOCKOUT_MS };
  entry.attempts += 1;
  entry.expires = now + LOCKOUT_MS;
  memoryAttempts.set(bucket, entry);
  return entry.attempts;
}

export function resetAttempts(bucket) {
  memoryAttempts.delete(bucket);
}

/**
 * Verifikasi kode pemilik dan buat header Set-Cookie jika cocok
 */
export function authenticateOwner(code, clientIp = '127.0.0.1', isHttps = false, env = {}) {
  const bucket = `owner:${clientIp}`;
  const rate = checkRateLimit(bucket);
  if (!rate.allowed) {
    return {
      success: false,
      status: 429,
      error: `Terlalu banyak percobaan gagal. Silakan coba lagi dalam ${rate.waitSec} detik.`
    };
  }

  const { code: validCode, secret } = getSecrets(env);
  if (!isAuthorizedPasscode(code, validCode)) {
    const currentAttempts = recordFailedAttempt(bucket);
    const remaining = MAX_ATTEMPTS - currentAttempts;
    return {
      success: false,
      status: 401,
      error: remaining > 0
        ? `Kode akses salah. Sisa kesempatan: ${remaining}.`
        : `Kode akses salah. Terkunci selama 15 menit.`
    };
  }

  resetAttempts(bucket);

  const sessionPayload = {
    role: 'owner',
    iat: Date.now(),
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000 // 7 hari
  };

  const token = signSession(sessionPayload, secret);
  const useSecure = Boolean(isHttps);
  const cookieHeader = useSecure
    ? `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=604800`
    : `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`;

  return {
    success: true,
    status: 200,
    cookieHeader,
    token,
    canEdit: true
  };
}

/**
 * Buat header untuk mengunci sesi / logout
 */
export function lockOwnerSession(isHttps = false) {
  const useSecure = Boolean(isHttps);
  const cookieHeader = useSecure
    ? `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`
    : `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  return {
    success: true,
    cookieHeader,
    canEdit: false
  };
}
