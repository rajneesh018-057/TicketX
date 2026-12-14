const { verifyAccessToken } = require('../services/authService');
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

module.exports = { requireAuth };
