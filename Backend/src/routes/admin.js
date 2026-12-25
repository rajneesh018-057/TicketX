/**
 * Admin API (phase 7). Every route here needs a logged-in admin: app.js mounts
 * this router behind requireAuth and requireAdmin.
 */
const express = require('express');
const authService = require('../services/authService');

const router = express.Router();

// GET /api/admin  -> { user }: confirms the caller is an admin (the admin page checks this).
router.get('/', async (req, res) => {
  res.json({ user: await authService.getUser(req.user.id) });
});

module.exports = router;
