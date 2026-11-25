import type { TransactionDraft } from '@prudelo/contracts';
import { minimize } from './normalize.js';
export const PARSER_VERSION = 'manual-v1';
export type ParsedMail = {
  status: 'manual_review' | 'staged' | 'skipped';
  reason: string;
  draft: TransactionDraft | null;
  referenceHash?: string;
};
// Real provider adapters are added only against owner-supplied sanitized examples.
export function parseMail(subject: string, text: string): ParsedMail {
  if (
    /\b(?:one.time (?:password|pin)|OTP|verification code|security code|password reset)\b/i.test(
      subject,
    ) ||
    /(?:your\s+)?(?:OTP|one.time (?:password|pin)|verification code|security code)\s*(?:is|:|=)\s*\d{4,8}\b/i.test(
      text,
    )
  )
    return { status: 'skipped', reason: 'sensitive_security_message', draft: null };
  if (
    /\b(?:unsubscribe|sale ends|promo code|newsletter)\b/i.test(subject) &&
    !/\b(?:payment|transaction|receipt|amount due)\b/i.test(subject)
  )
    return { status: 'skipped', reason: 'unrelated_promotion', draft: null };
  return {
    status: 'manual_review',
    reason: 'unsupported_format',
    draft: {
      description: minimize(subject).slice(0, 160) || 'Imported email — check details',
      type: null,
      amountCentavos: null,
      effectiveDate: null,
      accountId: null,
      categoryId: null,
      counterAccountId: null,
      refundOfId: null,
      feeCentavos: 0,
    },
  };
}
