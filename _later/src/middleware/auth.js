/**
 * Placeholder auth: the caller identifies itself with an `x-user-id` header.
 * Replace with Supabase Auth (verify the JWT from the Authorization header)
 * before going anywhere near production.
 */
const { AppError } = require('../utils/errors');

const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function requireUser(req, res, next) {
  const userId = req.get('x-user-id');
  if (!userId || !USER_ID_RE.test(userId)) {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Send an x-user-id header (letters, digits, _ or -)'));
  }
  req.userId = userId;
  next();
}

module.exports = { requireUser };
