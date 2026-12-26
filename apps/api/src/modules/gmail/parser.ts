import { createHash } from 'node:crypto';
import { pesosToCentavos, type TransactionDraft } from '@prudelo/contracts';
import { minimize } from './normalize.js';
export const PARSER_VERSION = 'deterministic-v1';
export type ParsedMail = {
  status: 'manual_review' | 'staged' | 'skipped';
  reason: string;
  draft: TransactionDraft | null;
  referenceHash?: string;
  useDefaultAccount?: boolean;
};
const unsupported = (subject: string): ParsedMail => ({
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
  useDefaultAccount: true,
});
function amount(raw?: string, allowZero = false) {
  if (!raw) return null;
  const match = raw.trim().match(/^(?:PHP|P|₱)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)$/i);
  if (!match) return null;
  const value = match[1]!;
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(value)) return null;
  const cents = pesosToCentavos(value.replace(/,/g, ''));
  return cents !== null && (cents > 0 || (allowZero && cents === 0)) ? cents : null;
}
export function parseProviderDate(raw?: string) {
  if (!raw) return null;
  const value = raw.trim();
  let iso: string | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) iso = value;
  else {
    const m = value.match(/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})/);
    if (m) {
      const months = [
        'Jan',
        'Feb',
        'Mar',
        'Apr',
        'May',
        'Jun',
        'Jul',
        'Aug',
        'Sep',
        'Oct',
        'Nov',
        'Dec',
      ];
      const month = months.findIndex((x) => x.toLowerCase() === m[2]!.toLowerCase()) + 1;
      if (month) iso = `${m[3]}-${String(month).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
    }
    const b = value.match(/^[A-Za-z]+, ([A-Za-z]{3}) (\d{1,2}) (\d{4})/);
    if (b) {
      const months = [
        'Jan',
        'Feb',
        'Mar',
        'Apr',
        'May',
        'Jun',
        'Jul',
        'Aug',
        'Sep',
        'Oct',
        'Nov',
        'Dec',
      ];
      const month = months.findIndex((x) => x.toLowerCase() === b[1]!.toLowerCase()) + 1;
      if (month) iso = `${b[3]}-${String(month).padStart(2, '0')}-${b[2]!.padStart(2, '0')}`;
    }
  }
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}
function field(text: string, label: string) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(
    new RegExp(`(?:^|\\n)\\s*${escaped}\\s*:?[ \\t]*(?:\\n\\s*)?([^\\n]+)`, 'i'),
  );
  return match?.[1]?.trim().replace(/,$/, '') ?? null;
}
function reference(text: string, provider: string) {
  const labels = [
    ['transaction_ref', /Transaction Ref No\.?/i],
    ['reference_number', /Reference Number/i],
    ['reference_no', /Reference No\.?/i],
    ['instruction_id', /Instruction ID/i],
    ['confirmation_number', /Confirmation Number/i],
  ] as const;
  let raw: string | undefined;
  let kind: string | undefined;
  for (const [name, label] of labels) {
    const match = text.match(
      new RegExp(`(?:^|\\n)\\s*${label.source}\\s*:?[ \\t]*(?:\\n\\s*)?([^\\n]+)`, 'i'),
    );
    if (match?.[1]?.trim()) {
      kind = name;
      raw = match[1].trim().replace(/,$/, '');
      break;
    }
  }
  if (!raw || /^\[identifier masked\]$/i.test(raw)) return undefined;
  return createHash('sha256').update(`${provider.toLowerCase()}:${kind}:${raw}`).digest('hex');
}
function result(
  subject: string,
  text: string,
  type: TransactionDraft['type'],
  amountRaw: string | null,
  dateRaw: string | null,
  feeRaw: string | null,
  provider: string,
): ParsedMail {
  const amountCentavos = amount(amountRaw ?? undefined),
    effectiveDate = parseProviderDate(dateRaw ?? undefined),
    feeCentavos = feeRaw ? amount(feeRaw, true) : 0;
  const incomplete =
    amountCentavos === null || effectiveDate === null || (feeRaw !== null && feeCentavos === null);
  return {
    status: incomplete ? 'manual_review' : 'staged',
    reason: incomplete ? 'malformed_fields' : 'parsed_provider_template',
    ...(reference(text, provider) ? { referenceHash: reference(text, provider)! } : {}),
    draft: {
      description: minimize(subject).slice(0, 160),
      type,
      amountCentavos,
      effectiveDate,
      accountId: null,
      categoryId: null,
      counterAccountId: null,
      refundOfId: null,
      feeCentavos: feeCentavos ?? 0,
    },
  };
}
function exactSubject(subject: string, values: string[]) {
  return values.some((v) => subject.trim().toLowerCase() === v.toLowerCase());
}
export function parseMail(
  subject: string,
  text: string,
  from = '',
  mimeUnsupported = false,
): ParsedMail {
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
  if (mimeUnsupported) return { ...unsupported(subject), reason: 'unsupported_mime' };
  const mailbox = from
    .trim()
    .match(/^(?:[^<>]*<([^<>]+)>|([^<>\s]+))$/)
    ?.slice(1)
    .find(Boolean);
  const sender = mailbox?.trim().toLowerCase() ?? '';
  const mar = sender === 'alerts@maribank.com.ph',
    bpi = sender === 'onlinebanking@bpi.com.ph' || sender === 'bpiinstapay@bpi.com.ph';
  if (mar) {
    if (
      exactSubject(subject, [
        'Successful Credit Card Transaction',
        'Successful Debit Card Transaction',
      ])
    ) {
      const raw = field(text, 'Transaction Amount');
      if (/\bUSD\b/i.test(raw ?? ''))
        return {
          ...result(
            subject,
            text,
            'expense',
            null,
            field(text, 'Transaction Time'),
            null,
            'maribank',
          ),
          reason: 'unsupported_currency',
        };
      const merchant = field(text, 'Merchant');
      if (!/successful/i.test(text) || !merchant)
        return { ...unsupported(subject), useDefaultAccount: false };
      return result(
        `Card purchase — ${minimize(merchant).slice(0, 100)}`,
        text,
        'expense',
        raw,
        field(text, 'Transaction Time'),
        null,
        'maribank',
      );
    }
    if (
      exactSubject(subject, ['Successful Shopee Payment']) &&
      /payment was successfully completed/i.test(text) &&
      /Paid to:\s*Shopee/i.test(text)
    )
      return result(
        'Shopee payment',
        text,
        'expense',
        field(text, 'Amount'),
        field(text, 'Transaction Time'),
        field(text, 'Payment fee'),
        'maribank',
      );
    if (exactSubject(subject, ['Successful Refund']) && /refund of/i.test(text))
      return result(
        'Refund',
        text,
        'refund',
        field(text, 'Amount') ?? text.match(/refund of\s*₱\s*([\d,.]+)/i)?.[1] ?? null,
        text.match(/account on (\d{1,2} [A-Za-z]{3} \d{4})/i)?.[1] ?? null,
        null,
        'maribank',
      );
    if (
      exactSubject(subject, [
        'Successful MariBank Transfer',
        'MariBank Transfer Notification',
        'Successful Incoming Transfer',
        'Successful ATM Withdrawal',
        'Successful Transaction via ShopeePay',
        'Successful MariCard Credit Bill Repayment',
        'MariCard Credit Bill Full Repayment',
        'Successful Withdrawal',
        'Successful MariBank Cash-in',
      ])
    ) {
      const signatures: Record<string, RegExp> = {
        'Successful MariBank Transfer': /transfer of PHP[\d,.]+ is successful/i,
        'MariBank Transfer Notification': /received a funds? transfer to your account/i,
        'Successful Incoming Transfer': /received a funds? transfer to your account/i,
        'Successful ATM Withdrawal': /ATM withdrawal was successful/i,
        'Successful Transaction via ShopeePay': /transaction via ShopeePay/i,
        'Successful MariCard Credit Bill Repayment': /received your repayment of PHP/i,
        'MariCard Credit Bill Full Repayment': /fully repaid your MariCard Credit Bill/i,
        'Successful Withdrawal': /successfully received a .*withdrawal of/i,
        'Successful MariBank Cash-in': /successfully received a .*cash-in of/i,
      };
      if (!signatures[subject.trim()]?.test(text)) return unsupported(subject);
      const time =
        field(text, 'Transaction Time') ??
        text.match(/account on (\d{1,2} [A-Za-z]{3} \d{4})/i)?.[1] ??
        null;
      const raw =
        field(text, 'Transfer amount') ??
        field(text, 'Transaction Amount') ??
        text.match(/(?:repayment of|amounting to)\s*PHP\s*([\d,.]+)/i)?.[1] ??
        null;
      const fee = field(text, 'Transfer fee');
      const parsed = result(
        subject,
        text,
        null,
        raw && !/^(?:PHP|P|₱)/i.test(raw) ? `PHP ${raw}` : raw,
        time,
        fee,
        'maribank',
      );
      return {
        ...parsed,
        reason:
          parsed.reason === 'malformed_fields' ? parsed.reason : 'unclassified_provider_activity',
        useDefaultAccount: false,
      };
    }
  }
  if (bpi) {
    const incoming =
      subject.trim() === 'Incoming Interbank Funds Transfer Confirmation' &&
      sender === 'bpiinstapay@bpi.com.ph';
    if (subject.trim() === 'Incoming Interbank Funds Transfer Confirmation' && !incoming)
      return unsupported(subject);
    if (
      subject.trim() !== 'Incoming Interbank Funds Transfer Confirmation' &&
      sender !== 'onlinebanking@bpi.com.ph'
    )
      return unsupported(subject);
    const generic = [
      'Interbank Funds Transfer Confirmation',
      'Fund Transfer Confirmation',
      'Incoming Interbank Funds Transfer Confirmation',
    ];
    const qr = /^Pay .+ via QR$/.test(subject.trim());
    const cash =
      /^(?:G-Xchange Inc\.|MariBank Philippines) Cash-in Confirmation$/.test(subject.trim()) ||
      /^(?:XENDIT Transaction Confirmation|XENDIT Cash in Confirmation|TikTok BNPL Cash in Confirmation|ShopeePay and Shopee Cash in Confirmation)$/.test(
        subject.trim(),
      );
    if (generic.includes(subject.trim()) && !/Transfer (?:Money|Transaction) Details/i.test(text))
      return unsupported(subject);
    if (qr && !/Pay via QR Details/i.test(text)) return unsupported(subject);
    if (cash && !/(?:Cash-in|Transaction) Details/i.test(text)) return unsupported(subject);
    if (incoming && /Interbank Funds Transfer Transaction Details/i.test(text))
      return {
        ...result(
          subject,
          text,
          null,
          field(text, 'Transfer Amount'),
          field(text, 'Transaction Date and Time'),
          null,
          'bpi',
        ),
        reason: 'unclassified_provider_activity',
        useDefaultAccount: false,
      };
    if (generic.includes(subject.trim()) || qr || cash) {
      const amountLabel = qr
        ? 'Amount'
        : /^(?:G-Xchange Inc\.|MariBank Philippines) Cash-in Confirmation$/.test(subject.trim())
          ? 'Transaction Amount'
          : generic.includes(subject.trim()) && subject.startsWith('Interbank')
            ? 'Transfer Amount'
            : 'Amount';
      return {
        ...result(
          subject,
          text,
          null,
          field(text, amountLabel),
          field(
            text,
            generic.includes(subject.trim()) || cash
              ? 'Transaction Date and Time'
              : 'Date and Time',
          ),
          field(text, 'Service Fee'),
          'bpi',
        ),
        reason: 'unclassified_provider_activity',
        useDefaultAccount: false,
      };
    }
    if (
      subject.trim() === 'Load Prepaid Phone Confirmation' &&
      /Load Prepaid Phone Details/i.test(text)
    )
      return result(
        'Prepaid phone load',
        text,
        'expense',
        field(text, 'Amount'),
        field(text, 'Transaction Date and Time'),
        null,
        'bpi',
      );
  }
  return unsupported(subject);
}
