const { Router } = require('express');
const authService = require('../services/authService');
const { requireAuth } = require('../middleware/auth');
const { loginLimiter, registerLimiter } = require('../middleware/rateLimit');
const validate = require('../utils/validate');
const config = require('../config');

const router = Router();

// The refresh token lives only in this httpOnly cookie: page JavaScript cannot
// read it, and it is sent only to /api/auth/* routes.
const REFRESH_COOKIE = 'ticketx_rt';
const cookieOptions = {
  httpOnly: true,
  secure: config.auth.cookieSecure,
  // 'lax' works when the frontend and API share a site (e.g. localhost:5173 -> localhost:4000).
  // Hosting them on different domains needs sameSite 'none' and secure true.
  sameSite: 'lax',
  path: '/api/auth',
};

function sendSession(res, status, session) {
  res.cookie(REFRESH_COOKIE, session.refreshToken, { ...cookieOptions, expires: session.refreshTokenExpiresAt });
  res.status(status).json({ user: session.user, accessToken: session.accessToken });
}

// POST /api/auth/register  { email, username, password }
router.post('/register', registerLimiter, async (req, res) => {
  const session = await authService.register({
    email: validate.email(req.body?.email),
    username: validate.username(req.body?.username),
    password: validate.password(req.body?.password),
    userAgent: req.get('user-agent'),
  });
  sendSession(res, 201, session);
});

// POST /api/auth/login  { login: <email or username>, password }
router.post('/login', loginLimiter, async (req, res) => {
  const session = await authService.login({
    identifier: validate.loginIdentifier(req.body?.login),
    password: typeof req.body?.password === 'string' ? req.body.password : '',
    userAgent: req.get('user-agent'),
  });
  sendSession(res, 200, session);
});

// POST /api/auth/refresh  (uses the cookie) -> new access token + rotated cookie
router.post('/refresh', async (req, res) => {
  try {
    const session = await authService.refresh({
      token: req.cookies[REFRESH_COOKIE],
      userAgent: req.get('user-agent'),
    });
    sendSession(res, 200, session);
  } catch (err) {
    // Only when the session is really over. A database hiccup must not log the user out.
    if (err.status === 401) res.clearCookie(REFRESH_COOKIE, cookieOptions);
    throw err;
  }
});

// POST /api/auth/logout  (uses the cookie)
router.post('/logout', async (req, res) => {
  await authService.logout({ token: req.cookies[REFRESH_COOKIE] });
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  res.status(204).end();
});

// GET /api/auth/me  (Authorization: Bearer <access token>)
router.get('/me', requireAuth, async (req, res) => {
  res.json({ user: await authService.getUser(req.user.id) });
});

module.exports = router;
