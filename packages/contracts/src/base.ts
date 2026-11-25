import { z } from 'zod';

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('prudelo-api'),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export type ApiError = z.infer<typeof apiErrorSchema>;

export const timezoneSchema = z
  .string()
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Choose a valid timezone.');

export const centavosSchema = z.number().int().min(-9_000_000_000_000).max(9_000_000_000_000);
export const openingAccountSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter an account name.').max(80),
    type: z.enum(['asset', 'liability']),
    openingBalanceCentavos: centavosSchema,
  })
  .strict()
  .refine((account) => account.type !== 'liability' || account.openingBalanceCentavos <= 0, {
    message: 'Liability balances must be zero or negative (amount owed).',
    path: ['openingBalanceCentavos'],
  });

export const setupSchema = z
  .object({
    timezone: timezoneSchema,
    importStartDate: z.iso.date(),
    weeklyLimitCentavos: centavosSchema.refine(
      (value) => value >= 0,
      'The weekly limit cannot be negative.',
    ),
    accounts: z.array(openingAccountSchema).min(1).max(20),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.accounts.map((account) => account.name.toLowerCase())).size ===
      value.accounts.length,
    {
      message: 'Use a different name for each account.',
      path: ['accounts'],
    },
  );
export type SetupInput = z.infer<typeof setupSchema>;

export const accountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(['asset', 'liability']),
  currency: z.literal('PHP'),
  openingBalanceCentavos: centavosSchema,
  openingDate: z.iso.date(),
});
export type Account = z.infer<typeof accountSchema>;

export const userSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  displayName: z.string(),
  timezone: timezoneSchema,
  importStartDate: z.iso.date().nullable(),
  weeklyLimitCentavos: centavosSchema.nullable(),
  setupCompleted: z.boolean(),
});
export const meResponseSchema = z.object({
  authenticated: z.boolean(),
  user: userSchema.nullable(),
  accounts: z.array(accountSchema),
  csrfToken: z.string().nullable(),
  googleLoginAvailable: z.boolean(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export function localDate(timezone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function defaultImportStartDate(timezone: string, now = new Date()) {
  return `${localDate(timezone, now).slice(0, 7)}-01`;
}

// Parse decimal input without multiplying floating-point pesos.
export function pesosToCentavos(value: string): number | null {
  if (!/^-?\d{1,11}(\.\d{1,2})?$/.test(value.trim())) return null;
  const normalized = value.trim();
  const [whole = '', fraction = ''] = normalized.replace('-', '').split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  const signed = normalized.startsWith('-') ? -amount : amount;
  return centavosSchema.safeParse(signed).success ? signed : null;
}
