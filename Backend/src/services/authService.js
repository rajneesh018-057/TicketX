/**
 * Authentication
 *
 *   Access token  - JWT (HS256), short-lived (15 min). Sent as `Authorization: Bearer <token>`.
 *                   Stateless: verified by signature only, never stored.
 *   Refresh token - 32 random bytes, long-lived (7 days). Sent only as an httpOnly cookie.
 *                   Only its SHA-256 hash is stored, so a database leak does not leak sessions.
 *
 * Refresh tokens are rotated: each use revokes the old token and issues a new one.
 * If a revoked token is ever presented again, someone is replaying a stolen
 * token, so all of that user's sessions are revoked.
 */
const crypto = require('crypto');
const argon2 = require('argon2');
const jwt = require('jsonwebtoken');
const { prisma, isUniqueViolation } = require('../db/prisma');
const config = require('../config');
const { AppError, notFound } = require('../utils/errors');

const JWT_ISSUER = 'ticketx';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

const invalidCredentials = () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid login or password');
const invalidRefresh = (message = 'Please log in again') => new AppError(401, 'INVALID_REFRESH_TOKEN', message);

function toUserView(user) {
  return { id: user.id, email: user.email, username: user.username, createdAt: user.createdAt };
}

// Used when a login names a user that does not exist, so the response takes
// as long as a real password check and does not reveal which accounts exist.
let dummyHashPromise = null;
const dummyHash = () => (dummyHashPromise ??= argon2.hash(crypto.randomBytes(16).toString('hex')));

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

function signAccessToken(user) {
  return jwt.sign({ username: user.username }, config.auth.accessTokenSecret, {
    algorithm: 'HS256',
    subject: user.id,
    issuer: JWT_ISSUER,
    expiresIn: config.auth.accessTokenTtl,
  });
}

/** @returns {{ userId: string, username: string }} */
function verifyAccessToken(token) {
  try {
    const payload = jwt.verify(token, config.auth.accessTokenSecret, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
    });
    return { userId: payload.sub, username: payload.username };
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw new AppError(401, 'TOKEN_EXPIRED', 'Access token expired. Call /api/auth/refresh.');
    }
    throw new AppError(401, 'INVALID_TOKEN', 'Access token is invalid');
  }
}

function newRefreshToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + config.auth.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
  return { token, tokenHash: sha256(token), expiresAt };
}

async function issueSession(user, userAgent, db = prisma) {
  const refresh = newRefreshToken();
  const row = await db.refreshToken.create({
    data: { userId: user.id, tokenHash: refresh.tokenHash, expiresAt: refresh.expiresAt, userAgent },
    select: { id: true },
  });
  return {
    refreshTokenId: row.id,
    user: toUserView(user),
    accessToken: signAccessToken(user),
    refreshToken: refresh.token,
    refreshTokenExpiresAt: refresh.expiresAt,
  };
}

// ---------------------------------------------------------------------------
// Use cases
// ---------------------------------------------------------------------------

async function register({ email, username, password, userAgent }) {
  const taken = await prisma.user.findFirst({
    where: { OR: [{ email }, { username }] },
    select: { email: true },
  });
  if (taken) {
    throw taken.email === email
      ? new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists')
      : new AppError(409, 'USERNAME_TAKEN', 'This username is already taken');
  }

  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });

  try {
    const user = await prisma.user.create({ data: { email, username, passwordHash } });
    return issueSession(user, userAgent);
  } catch (err) {
    // Two sign-ups with the same email/username at the same moment.
    if (isUniqueViolation(err)) throw new AppError(409, 'ACCOUNT_EXISTS', 'Email or username already taken');
    throw err;
  }
}

async function login({ identifier, password, userAgent }) {
  const user = await prisma.user.findUnique({ where: identifier });
  if (!user) {
    await argon2.verify(await dummyHash(), password).catch(() => {});
    throw invalidCredentials();
  }
  // A malformed stored hash (e.g. a disabled account) counts as a wrong password.
  const ok = await argon2.verify(user.passwordHash, password).catch(() => false);
  if (!ok) throw invalidCredentials();
  return issueSession(user, userAgent);
}

async function refresh({ token, userAgent }) {
  if (!token) throw invalidRefresh('No refresh token');

  const existing = await prisma.refreshToken.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: true },
  });
  if (!existing) throw invalidRefresh();

  if (existing.revokedAt) {
    // Reuse of a rotated token: treat as theft and end every session.
    await prisma.refreshToken.updateMany({
      where: { userId: existing.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Session invalidated for security. Please log in again.');
  }
  if (existing.expiresAt <= new Date()) throw invalidRefresh('Session expired. Please log in again.');

  return prisma.$transaction(async (tx) => {
    const session = await issueSession(existing.user, userAgent, tx);
    // Conditional revoke: if two refreshes race with the same token, only one wins.
    const { count } = await tx.refreshToken.updateMany({
      where: { id: existing.id, revokedAt: null },
      data: { revokedAt: new Date(), replacedById: session.refreshTokenId },
    });
    if (count === 0) throw invalidRefresh(); // rolls back the new token
    return session;
  });
}

async function logout({ token }) {
  if (!token) return;
  await prisma.refreshToken.updateMany({
    where: { tokenHash: sha256(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

async function getUser(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User');
  return toUserView(user);
}

module.exports = { register, login, refresh, logout, getUser, verifyAccessToken };
