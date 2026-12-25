/**
 * Admin API (phase 7). Every route here needs a logged-in admin: app.js mounts
 * this router behind requireAuth and requireAdmin.
 */
const express = require('express');
const { AppError } = require('../utils/errors');
const authService = require('../services/authService');
const config = require('../config');
const { uploadShowImage } = require('../storage/showImages');

const router = express.Router();

// GET /api/admin  -> { user }: confirms the caller is an admin (the admin page checks this).
router.get('/', async (req, res) => {
  res.json({ user: await authService.getUser(req.user.id) });
});

// POST /api/admin/show-images  (body: the photo's bytes, Content-Type image/jpeg, png or webp)
// -> 201 { url, path }. The URL is then saved on a show (create or edit).
router.post(
  '/show-images',
  express.raw({ type: () => true, limit: config.storage.maxImageBytes }),
  async (req, res) => {
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!bytes.length) throw new AppError(400, 'BAD_REQUEST', 'Send the photo as the request body');
    res.status(201).json(await uploadShowImage(bytes));
  },
);

module.exports = router;
