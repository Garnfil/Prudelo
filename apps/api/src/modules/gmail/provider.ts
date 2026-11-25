import { createHash } from 'node:crypto';
import { OAuth2Client, CodeChallengeMethod } from 'google-auth-library';
import { gmail_v1 } from '@googleapis/gmail';
import type { OAuthAttempt } from '../auth/google.js';
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export type MailMessage = gmail_v1.Schema$Message;
export interface Mailbox {
  labels(): Promise<{ id: string; name: string }[]>;
  list(
    labelId: string,
    afterEpoch: number,
    pageToken: string | null,
  ): Promise<{ ids: string[]; next: string | null }>;
  get(id: string): Promise<MailMessage>;
}
export interface GmailProvider {
  authorizationUrl(attempt: OAuthAttempt): string;
  exchange(
    code: string,
    attempt: OAuthAttempt,
  ): Promise<{ subject: string; nonce: string; refreshToken: string; scopes: string[] }>;
  mailbox(refreshToken: string): Mailbox;
  revoke(refreshToken: string): Promise<void>;
}
export class GmailFault extends Error {
  constructor(public kind: 'reconnect' | 'retry' | 'missing' | 'label' | 'configuration') {
    super(kind);
  }
}
export function mailFault(error: unknown): GmailFault {
  if (error instanceof GmailFault) return error;
  const e = error as { response?: { status?: number; data?: { error?: unknown } }; code?: unknown };
  const status = e?.response?.status ?? Number(e?.code);
  const remote = e?.response?.data?.error;
  if (status === 401 || remote === 'invalid_grant') return new GmailFault('reconnect');
  if (status === 404) return new GmailFault('missing');
  if (status === 403) {
    const reason =
      typeof remote === 'object' && remote !== null
        ? (remote as { errors?: { reason?: string }[] }).errors?.[0]?.reason
        : undefined;
    return new GmailFault(
      reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded'
        ? 'retry'
        : 'configuration',
    );
  }
  return new GmailFault('retry');
}
export function createGmailProvider(
  clientId: string,
  clientSecret: string,
  redirectUri: string,
): GmailProvider {
  const client = () => {
    const auth=new OAuth2Client({
      clientId,
      clientSecret,
      redirectUri,
      transporterOptions: { timeout: 20000, retry: false },
    });
    // Apply after library request defaults, including refresh/exchange requests.
    auth.transporter.interceptors.request.add({resolved:async options=>({...options,timeout:20000,retry:false,retryConfig:{retry:0},maxContentLength:2_000_000})});
    return auth;
  };
  return {
    authorizationUrl(attempt) {
      const url = new URL(
        client().generateAuthUrl({
          scope: ['openid', 'email', GMAIL_SCOPE],
          state: attempt.state,
          access_type: 'offline',
          prompt: 'consent select_account',
          include_granted_scopes: true,
          code_challenge: createHash('sha256').update(attempt.codeVerifier).digest('base64url'),
          code_challenge_method: CodeChallengeMethod.S256,
        }),
      );
      url.searchParams.set('nonce', attempt.nonce);
      return url.toString();
    },
    async exchange(code, attempt) {
      const auth = client();
      const { tokens } = await auth.getToken({
        code,
        codeVerifier: attempt.codeVerifier,
        redirect_uri: redirectUri,
      });
      if (!tokens.id_token || !tokens.refresh_token) throw new GmailFault('reconnect');
      const ticket = await auth.verifyIdToken({ idToken: tokens.id_token, audience: clientId }),
        payload = ticket.getPayload() as
          { sub?: string; nonce?: string; email_verified?: boolean } | undefined;
      if (!payload?.sub || !payload.nonce || !payload.email_verified)
        throw new GmailFault('reconnect');
      return {
        subject: payload.sub,
        nonce: payload.nonce,
        refreshToken: tokens.refresh_token,
        scopes: (tokens.scope ?? '').split(' '),
      };
    },
    mailbox(refreshToken) {
      const auth = client();
      auth.setCredentials({ refresh_token: refreshToken });
      const api = new gmail_v1.Gmail({ auth });
      const options = { timeout: 20000, retry: false };
      return {
        async labels() {
          try {
            const result = await api.users.labels.list({ userId: 'me' }, options);
            return (result.data.labels ?? [])
              .filter((l) => l.type === 'user' && l.id && l.name)
              .map((l) => ({ id: l.id!, name: l.name! }));
          } catch (e) {
            throw mailFault(e);
          }
        },
        async list(labelId, afterEpoch, pageToken) {
          try {
            const r = await api.users.messages.list(
              {
                userId: 'me',
                labelIds: [labelId],
                q: `after:${afterEpoch}`,
                maxResults: 50,
                includeSpamTrash: false,
                ...(pageToken ? { pageToken } : {}),
              },
              options,
            );
            return {
              ids: (r.data.messages ?? []).map((m) => m.id!).filter(Boolean),
              next: r.data.nextPageToken ?? null,
            };
          } catch (e) {
            throw mailFault(e);
          }
        },
        async get(id) {
          try {
            return (await api.users.messages.get({ userId: 'me', id, format: 'full' }, options))
              .data;
          } catch (e) {
            throw mailFault(e);
          }
        },
      };
    },
    async revoke(refreshToken) {
      try {
        await client().revokeToken(refreshToken);
      } catch {
        throw new GmailFault('retry');
      }
    },
  };
}
