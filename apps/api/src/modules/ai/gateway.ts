import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import OpenAI from 'openai';
import type {
  Response,
  ResponseCreateParamsNonStreaming,
} from 'openai/resources/responses/responses';
import type { Database } from '../../db/client.js';
import { aiUsage } from '../../db/schema.js';

export type AiRuntime = {
  database: Database;
  client: OpenAI;
  model: string;
  budgetMicros: number;
  inputRate: number;
  outputRate: number;
};

export function createAiRuntime(
  database: Database,
  key: string,
  model: string,
  budgetUsd: number,
  inputRate = 0.75,
  outputRate = 4.5,
  fetchImpl?: typeof fetch,
): AiRuntime {
  return {
    database,
    client: new OpenAI({
      apiKey: key,
      maxRetries: 0,
      timeout: 12000,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    }),
    model,
    budgetMicros: budgetUsd * 1_000_000,
    inputRate,
    outputRate,
  };
}

type AiOutcome =
  { status: 'capped' } | { status: 'uncertain' } | { status: 'complete'; response: Response };

function cost(runtime: AiRuntime, input: number, output: number) {
  return Math.ceil(input * runtime.inputRate + output * runtime.outputRate);
}

export async function runReservedResponse(
  runtime: AiRuntime,
  userId: string,
  purpose: 'gmail_extract' | 'chat' | 'budget_advice',
  input: ResponseCreateParamsNonStreaming & { max_output_tokens: number },
): Promise<AiOutcome> {
  const request = { ...input, model: runtime.model, store: false, stream: false } as const;
  const outputBound = request.max_output_tokens;
  // UTF-8 byte length plus overhead covers tokenization and provider message framing.
  const inputBound = Buffer.byteLength(JSON.stringify(request)) + 2048;
  if (
    inputBound > 32_768 ||
    !Number.isSafeInteger(outputBound) ||
    outputBound < 1 ||
    outputBound > 1200
  ) {
    return { status: 'uncertain' };
  }

  const requestId = randomUUID();
  const month = new Date().toISOString().slice(0, 7) + '-01';
  const reservedMicros = cost(runtime, inputBound, outputBound);
  const reserved = await runtime.database.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('prudelo-ai-monthly-budget'))`);
    const [sum] = await tx
      .select({
        amount: sql<string>`coalesce(sum(coalesce(${aiUsage.actualMicros}, ${aiUsage.reservedMicros})), 0)::text`,
      })
      .from(aiUsage)
      .where(eq(aiUsage.month, month));
    if (Number(sum?.amount ?? 0) + reservedMicros > runtime.budgetMicros) return false;
    await tx.insert(aiUsage).values({
      requestId,
      userId,
      purpose,
      model: runtime.model,
      month,
      reservedMicros,
      status: 'reserved',
    });
    return true;
  });
  if (!reserved) return { status: 'capped' };

  const retainUnknownReservation = async (): Promise<AiOutcome> => {
    await runtime.database.db
      .update(aiUsage)
      .set({ status: 'uncertain' })
      .where(eq(aiUsage.requestId, requestId));
    return { status: 'uncertain' };
  };

  let response: Response;
  try {
    response = await runtime.client.responses.create(request);
  } catch {
    return retainUnknownReservation();
  }

  const usage = response.usage;
  if (
    !usage ||
    !Number.isSafeInteger(usage.input_tokens) ||
    !Number.isSafeInteger(usage.output_tokens) ||
    !Number.isSafeInteger(usage.total_tokens) ||
    usage.input_tokens < 0 ||
    usage.input_tokens > inputBound ||
    usage.output_tokens < 0 ||
    usage.output_tokens > outputBound ||
    usage.total_tokens !== usage.input_tokens + usage.output_tokens
  ) {
    return retainUnknownReservation();
  }

  try {
    await runtime.database.db
      .update(aiUsage)
      .set({
        actualMicros: cost(runtime, usage.input_tokens, usage.output_tokens),
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        status: 'complete',
      })
      .where(eq(aiUsage.requestId, requestId));
  } catch {
    return retainUnknownReservation();
  }
  return { status: 'complete', response };
}
