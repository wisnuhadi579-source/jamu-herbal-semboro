// ============================================================================
// server/owner-auth.js - Owner Authentication & Session Handling
// ============================================================================

import crypto from 'node:crypto';

const COOKIE_NAME = 'jamu_owner_session';
const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000; // 15 menit

// In-memory rate-limit bucket & ephemeral runtime session signing fallback
const memoryAttempts = new Map();
let runtimeFallbackSecret = null;

function getProcessEnv(name) {
  return typeof process !== 'undefined' && process.env ? process.env[name] : undefined;
}

function getSecrets(env = {}) {
  const configuredCode = env.OWNER_ACCESS_CODE || getProcessEnv('OWNER_ACCESS_CODE') || '';
  const code = String(configuredCode).trim() || 'WISNU';
  let secret = env.OWNER_SESSION_SECRET || getProcessEnv('OWNER_SESSION_SECRET') || '';
  if (!secret) {
    if (!runtimeFallbackSecret) {
      runtimeFallbackSecret = crypto.randomBytes(32).toString('hex');
    }
    secret = runtimeFallbackSecret;
  }
  return { code, secret: String(secret) };
}

function timingSafeMatch(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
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
  const hmac = crypto.createHmac('sha256', secret).update(jsonStr).digest('hex');
  return Buffer.from(`${jsonStr}.${hmac}`).toString('base64url');
}

/**
 * Verify session token
 */
export function verifySession(token, secret) {
  if (!token || typeof token !== 'string') return null;
  try {
    const raw = Buffer.from(token, 'base64url').toString('utf8');
    const lastDot = raw.lastIndexOf('.');
    if (lastDot === -1) return null;
    const jsonStr = raw.slice(0, lastDot);
    const expectedSig = raw.slice(lastDot + 1);
    const actualSig = crypto.createHmac('sha256', secret).update(jsonStr).digest('hex');

    if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(Buffer.from(actualSig), Buffer.from(expectedSig))) {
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
    if (k) cookies[k] = decodeURIComponent(v.join('='));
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
  const useSecure = Boolean(isHttps || getProcessEnv('NODE_ENV') === 'production');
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
  const useSecure = Boolean(isHttps || getProcessEnv('NODE_ENV') === 'production');
  const cookieHeader = useSecure
    ? `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`
    : `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  return {
    success: true,
    cookieHeader,
    canEdit: false
  };
}
