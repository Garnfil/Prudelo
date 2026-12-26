import { healthResponseSchema, meResponseSchema, apiErrorSchema } from '@prudelo/contracts';
import type { SetupInput } from '@prudelo/contracts';
import {
  financeResponseSchema,
  transactionListSchema,
  transactionSchema,
  categorySchema,
  budgetSchema,
} from '@prudelo/contracts';
import type { TransactionInput, AccountMutation } from '@prudelo/contracts';

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
  }
}

async function checkResponse(response: Response) {
  if (response.ok) return;
  const error = apiErrorSchema.safeParse(await response.json().catch(() => null));
  throw new ApiRequestError(
    error.success ? error.data.error.message : 'Could not reach Prudelo. Try again.',
    error.success ? error.data.error.code : 'NETWORK_ERROR',
  );
}

export async function getMe(signal?: AbortSignal) {
  const response = await fetch('/api/me', {
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
  });
  await checkResponse(response);
  return meResponseSchema.parse(await response.json());
}

export async function saveSetup(input: SetupInput, csrfToken: string) {
  const response = await fetch('/api/setup', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify(input),
  });
  await checkResponse(response);
  return meResponseSchema.parse(await response.json());
}

export async function logout(csrfToken: string) {
  const response = await fetch('/api/logout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'X-CSRF-Token': csrfToken },
  });
  await checkResponse(response);
}

export async function getHealth(signal?: AbortSignal) {
  const response = await fetch('/api/health', signal ? { signal } : {});
  if (!response.ok) throw new Error('The API is unavailable.');
  return healthResponseSchema.parse(await response.json());
}

export async function getFinance(date?: string) {
  const response = await fetch(`/api/finance${date ? `?date=${date}` : ''}`);
  await checkResponse(response);
  return financeResponseSchema.parse(await response.json());
}
export async function getTransactions(filters: Record<string, string>) {
  const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
  const response = await fetch(`/api/transactions?${params}`);
  await checkResponse(response);
  return transactionListSchema.parse(await response.json());
}
async function mutate(path: string, method: string, input: unknown, csrf: string) {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify(input),
  });
  await checkResponse(response);
  return response.status === 204 ? null : response.json();
}
export async function saveTransaction(
  input: TransactionInput,
  csrf: string,
  operation: { clientRequestId: string } | { id: string; expectedVersion: number },
) {
  return transactionSchema.parse(
    await mutate(
      'id' in operation ? `/api/transactions/${operation.id}` : '/api/transactions',
      'id' in operation ? 'PATCH' : 'POST',
      {
        ...input,
        ...('id' in operation ? { expectedVersion: operation.expectedVersion } : operation),
      },
      csrf,
    ),
  );
}
export async function voidTransaction(id: string, expectedVersion: number, csrf: string) {
  return transactionSchema.parse(
    await mutate(`/api/transactions/${id}/void`, 'POST', { expectedVersion }, csrf),
  );
}
export async function deleteVoidedTransaction(id: string, expectedVersion: number, csrf: string) {
  await mutate(`/api/transactions/${id}`, 'DELETE', { expectedVersion }, csrf);
}
export async function saveAccount(input: AccountMutation, csrf: string, id?: string) {
  return financeResponseSchema.parse(
    await mutate(id ? `/api/accounts/${id}` : '/api/accounts', id ? 'PATCH' : 'POST', input, csrf),
  );
}
export async function saveCategory(
  input: { name: string; type: 'income' | 'expense' },
  csrf: string,
  id?: string,
) {
  return categorySchema.parse(
    await mutate(
      id ? `/api/categories/${id}` : '/api/categories',
      id ? 'PATCH' : 'POST',
      input,
      csrf,
    ),
  );
}
export async function saveBudget(weekStart: string, limitCentavos: number, csrf: string) {
  return budgetSchema.parse(
    await mutate('/api/budget', 'PATCH', { weekStart, limitCentavos }, csrf),
  );
}
