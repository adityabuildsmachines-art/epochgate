'use strict';

const crypto = require('node:crypto');

const SESSION_COOKIE_NAME = 'eg_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const SCRYPT_KEYLEN = 64;

/**
 * Hash a plaintext password using per-user random salt and Node's scrypt.
 * Format: "<salt_hex>:<derived_hex>"
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verify a plaintext password against a stored "<salt_hex>:<derived_hex>" hash
 * using constant-time comparison.
 */
function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;

  let expected;
  try {
    expected = Buffer.from(keyHex, 'hex');
  } catch {
    return false;
  }
  if (expected.length !== SCRYPT_KEYLEN) return false;

  const actual = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Generate a cryptographically strong opaque session token.
 */
function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Hash a session token with SHA-256 before storing or querying in SQLite.
 */
function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Minimal cookie header parser.
 */
function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawVal);
    } catch {
      cookies[name] = rawVal;
    }
  }
  return cookies;
}

/**
 * Build Set-Cookie string for a session token.
 */
function buildSessionCookie(token, { secure = false, maxAge = SESSION_TTL_SECONDS } = {}) {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

/**
 * Build Set-Cookie string that immediately clears the session cookie.
 */
function buildClearSessionCookie({ secure = false } = {}) {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

module.exports = {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  hashPassword,
  verifyPassword,
  generateSessionToken,
  hashSessionToken,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie,
};
