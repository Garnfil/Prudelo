import { createHash } from 'node:crypto';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { z } from 'zod';

export type OAuthAttempt = {
  state: string;
  nonce: string;
  codeVerifier: string;
  expiresAt: number;
};
export type GoogleIdentity = {
  subject: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  nonce: string;
};
export interface GoogleProvider {
  authorizationUrl(attempt: OAuthAttempt): string;
  exchange(code: string, codeVerifier: string): Promise<GoogleIdentity>;
}

export function createGoogleProvider(
  clientId: string,
  clientSecret: string,
  redirectUri: string,
): GoogleProvider {
  const client = new OAuth2Client({ clientId, clientSecret, redirectUri });
  return {
    authorizationUrl(attempt) {
      const url = new URL(
        client.generateAuthUrl({
          scope: ['openid', 'email', 'profile'],
          state: attempt.state,
          code_challenge: createHash('sha256').update(attempt.codeVerifier).digest('base64url'),
          code_challenge_method: CodeChallengeMethod.S256,
          prompt: 'select_account',
        }),
      );
      url.searchParams.set('nonce', attempt.nonce);
      return url.toString();
    },
    async exchange(code, codeVerifier) {
      const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: redirectUri });
      if (!tokens.id_token) throw new Error('Missing identity token.');
      const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: clientId });
      const payload = z
        .object({
          sub: z.string().min(1).max(255),
          email: z.email(),
          email_verified: z.boolean(),
          name: z.string().optional(),
          nonce: z.string(),
        })
        .parse(ticket.getPayload());
      // Login does not retain Google access/refresh tokens. Gmail is a later, separate grant.
      return {
        subject: payload.sub,
        email: payload.email,
        emailVerified: payload.email_verified,
        displayName: (payload.name ?? payload.email).slice(0, 120),
        nonce: payload.nonce,
      };
    },
  };
}
