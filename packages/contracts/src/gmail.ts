import { z } from 'zod';
export const syncJobSchema = z.object({
  id: z.uuid(),
  status: z.enum(['queued', 'running', 'paused', 'completed', 'failed', 'cancelled']),
  scanned: z.number(),
  staged: z.number(),
  skipped: z.number(),
  failed: z.number(),
  errorCode: z.string().nullable(),
  createdAt: z.string(),
});
export type SyncJob = z.infer<typeof syncJobSchema>;
export const gmailStatusSchema = z.object({
  available: z.boolean(),
  status: z.enum(['disconnected', 'connected', 'reconnect_required']),
  labelId: z.string().nullable(),
  labelName: z.string().nullable(),
  accountId: z.uuid().nullable(),
  job: syncJobSchema.nullable(),
});
export type GmailStatus = z.infer<typeof gmailStatusSchema>;
export const gmailSettingsSchema = z
  .object({ labelId: z.string().min(1).max(255), accountId: z.uuid().nullable() })
  .strict();
export const gmailLabelsSchema = z.object({
  labels: z.array(z.object({ id: z.string(), name: z.string() })),
});
export const importListSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      gmailMessageId: z.string(),
      status: z.string(),
      reason: z.string(),
      subject: z.string(),
      excerpt: z.string(),
      proposalId: z.uuid().nullable(),
      parserVersion: z.string(),
    }),
  ),
  total: z.number(),
  page: z.number(),
});
