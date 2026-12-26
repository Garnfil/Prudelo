import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import type { FoundationRuntime } from './runtime.js';
import { csrfProtection, requireAuthentication, tokenMatches } from './security.js';
import { currentUser, loginOwner, randomToken } from './service.js';

const save = (req: Request) =>
  new Promise<void>((resolve, reject) =>
    req.session.save((error) => (error ? reject(error) : resolve())),
  );
const regenerate = (req: Request) =>
  new Promise<void>((resolve, reject) =>
    req.session.regenerate((error) => (error ? reject(error) : resolve())),
  );

export function authRoutes(runtime: FoundationRuntime) {
  const router = Router();
  router.get('/me', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.session.userId) {
      res.json({
        authenticated: false,
        user: null,
        accounts: [],
        csrfToken: null,
        googleLoginAvailable: runtime.googleLoginAvailable,
      });
      return;
    }
    if (!req.session.csrfToken) {
      req.session.csrfToken = randomToken();
      await save(req);
    }
    res.json(await currentUser(runtime, req.session.userId, req.session.csrfToken));
  });
  router.get('/auth/google', async (req, res) => {
    if (!runtime.googleLoginAvailable || !runtime.google)
      throw new AppError(503, 'AUTH_NOT_CONFIGURED', 'Google sign-in is not configured yet.');
    await regenerate(req);
    req.session.oauth = {
      state: randomToken(),
      nonce: randomToken(),
      codeVerifier: randomToken(),
      expiresAt: Date.now() + 10 * 60 * 1000,
    };
    const url = runtime.google.authorizationUrl(req.session.oauth);
    await save(req);
    res.set('Cache-Control', 'no-store').redirect(url);
  });
  router.get('/auth/google/callback', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const attempt = req.session.oauth;
    if (
      !attempt ||
      attempt.expiresAt < Date.now() ||
      !tokenMatches(req.query.state, attempt.state)
    ) {
      res.redirect(`${runtime.config.webOrigin}/login?error=sign_in_expired`);
      return;
    }
    delete req.session.oauth;
    await save(req);
    if (req.query.error) {
      res.redirect(`${runtime.config.webOrigin}/login?error=access_denied`);
      return;
    }
    const code = z.string().min(1).max(4096).safeParse(req.query.code);
    if (!code.success || !runtime.google) {
      res.redirect(`${runtime.config.webOrigin}/login?error=login_failed`);
      return;
    }
    try {
      const identity = await runtime.google.exchange(code.data, attempt.codeVerifier);
      if (!tokenMatches(identity.nonce, attempt.nonce))
        throw new AppError(400, 'OAUTH_NONCE_INVALID', 'Invalid identity response.');
      const user = await loginOwner(runtime, identity);
      await regenerate(req);
      req.session.userId = user.id;
      req.session.csrfToken = randomToken();
      await save(req);
      res.set('Cache-Control', 'no-store').redirect(`${runtime.config.webOrigin}/budget`);
    } catch (error) {
      const reason =
        error instanceof AppError && error.code === 'OWNER_NOT_ALLOWED'
          ? 'owner_not_allowed'
          : 'login_failed';
      // Never log Google token/exchange errors: they may contain codes or secrets.
      req.log.warn({ event: 'google_login_failed', reason }, 'Google sign-in failed');
      res.redirect(`${runtime.config.webOrigin}/login?error=${reason}`);
    }
  });
  router.post(
    '/logout',
    requireAuthentication,
    csrfProtection(runtime.config.webOrigin),
    async (req, res) => {
      await new Promise<void>((resolve, reject) =>
        req.session.destroy((error) => (error ? reject(error) : resolve())),
      );
      res.clearCookie('prudelo.sid', {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: runtime.config.secureCookies,
      });
      res.status(204).end();
    },
  );
  return router;
}
