/**
 * Idempotency-Key support (same semantics as Stripe's API).
 *
 *  - First request with a key: runs normally; its response is stored.
 *  - Retry with the same key and same body: the stored response is replayed
 *    (header Idempotent-Replayed: true). Nothing runs twice.
 *  - Same key while the first request is still running: 409.
 *  - Same key with a different body or endpoint: 422.
 *  - 5xx responses are not stored, so the client can retry with the same key.
 *
 * Keys are scoped per user.
 */
const { createHash } = require('crypto');
const { prisma } = require('../db/prisma');
const config = require('../config');
const { AppError, badRequest } = require('../utils/errors');

function idempotency({ required = true } = {}) {
  return async function idempotencyMiddleware(req, res, next) {
    const key = req.get('Idempotency-Key');
    if (!key) {
      return required ? next(badRequest('Idempotency-Key header is required')) : next();
    }
    if (key.length > 255) return next(badRequest('Idempotency-Key must be at most 255 characters'));

    const userId = req.userId;
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ method: req.method, path: req.originalUrl, body: req.body ?? {} }))
      .digest('hex');

    const inserted = await prisma.$executeRaw`
      INSERT INTO idempotency_keys (user_id, key, request_hash, status)
      VALUES (${userId}, ${key}, ${requestHash}, 'IN_PROGRESS')
      ON CONFLICT DO NOTHING`;

    if (inserted === 0) {
      const existing = await prisma.idempotencyKey.findUnique({ where: { userId_key: { userId, key } } });

      if (existing.requestHash !== requestHash) {
        return next(new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used for a different request'));
      }
      if (existing.status === 'COMPLETED') {
        res.set('Idempotent-Replayed', 'true');
        return res.status(existing.responseCode).json(existing.responseBody);
      }

      // IN_PROGRESS: either a concurrent duplicate, or a request that crashed.
      const staleBefore = new Date(Date.now() - config.idempotencyStaleSeconds * 1000);
      const { count } = await prisma.idempotencyKey.updateMany({
        where: { userId, key, status: 'IN_PROGRESS', createdAt: { lt: staleBefore } },
        data: { createdAt: new Date() },
      });
      if (count === 0) {
        return next(new AppError(409, 'REQUEST_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed'));
      }
      // Took over a stale key: fall through and process.
    }

    // Store the response before it is sent, so an immediate retry sees it.
    const sendJson = res.json.bind(res);
    res.json = (body) => {
      const status = res.statusCode;
      const save =
        status >= 500
          ? prisma.idempotencyKey.deleteMany({ where: { userId, key } })
          : prisma.idempotencyKey.update({
              where: { userId_key: { userId, key } },
              data: { status: 'COMPLETED', responseCode: status, responseBody: body },
            });
      save
        .catch((err) => console.error('[idempotency] failed to store response', err))
        .finally(() => sendJson(body));
      return res;
    };

    next();
  };
}

module.exports = { idempotency };
