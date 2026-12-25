const { verifyAccessToken } = require('../services/authService');
const { prisma } = require('../db/prisma');
const { AppError } = require('../utils/errors');

/**
 * Requires `Authorization: Bearer <access token>`.
 * Sets req.user = { id, username }.
 */
function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Missing Authorization: Bearer <token> header'));
  }
  try {
    const { userId, username } = verifyAccessToken(token);
    req.user = { id: userId, username };
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * After requireAuth: only admins get through. The role is read from the
 * database, not the access token, so revoking admin takes effect at once
 * rather than when the token expires.
 */
async function requireAdmin(req, res, next) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { role: true } });
    if (user?.role !== 'ADMIN') return next(new AppError(403, 'FORBIDDEN', 'Only admins can do this'));
    req.user.role = 'ADMIN';
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { requireAuth, requireAdmin };
