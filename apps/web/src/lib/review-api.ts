import { z } from 'zod';
import {
  proposalSchema,
  proposalListSchema,
  obligationListSchema,
  paymentCandidatesSchema,
  bulkApprovalResponseSchema,
} from '@prudelo/contracts';
import type { StageProposal, ProposalAction, ObligationInput } from '@prudelo/contracts';
import { apiErrorSchema } from '@prudelo/contracts';
import { ApiRequestError } from './api';

export async function request(path: string, csrf?: string, body?: unknown, method = 'POST') {
  const response = await fetch(
    '/api' + path,
    body === undefined
      ? {}
      : {
          method,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf! },
          body: JSON.stringify(body),
        },
  );
  if (!response.ok) {
    const error = apiErrorSchema.safeParse(await response.json().catch(() => null));
    throw new ApiRequestError(
      error.success ? error.data.error.message : 'Could not complete this action.',
      error.success ? error.data.error.code : 'REQUEST_FAILED',
    );
  }
  return response.status === 204 ? null : response.json();
}
export async function getProposals(status = 'pending', page = 1) {
  return proposalListSchema.parse(await request(`/proposals?status=${status}&page=${page}`));
}
export async function getProposal(id: string) {
  return proposalSchema.parse(await request(`/proposals/${id}`));
}
export async function stageProposal(input: StageProposal, csrf: string) {
  return proposalSchema.parse(await request('/proposals', csrf, input));
}
export async function editProposal(
  id: string,
  expectedVersion: number,
  action: ProposalAction,
  csrf: string,
) {
  return proposalSchema.parse(
    await request(`/proposals/${id}`, csrf, { expectedVersion, action }, 'PATCH'),
  );
}
export async function changeProposal(
  id: string,
  expectedVersion: number,
  change: 'reject' | 'reopen',
  csrf: string,
) {
  return proposalSchema.parse(
    await request(`/proposals/${id}/${change}`, csrf, { expectedVersion }),
  );
}
export type Approval = {
  id: string;
  expectedVersion: number;
  clientRequestId: string;
  acknowledgeWarnings: boolean;
};
export async function approveProposal(input: Approval, csrf: string) {
  const { id, ...body } = input;
  return proposalSchema.parse(await request(`/proposals/${id}/approve`, csrf, body));
}
export async function bulkApprove(items: Approval[], csrf: string) {
  return bulkApprovalResponseSchema.parse(
    await request('/proposals/bulk-approve', csrf, { items }),
  );
}
export async function getObligations(status = 'all', page = 1) {
  return obligationListSchema.parse(await request(`/obligations?status=${status}&page=${page}`));
}
export async function getPaymentCandidates(q = '', page = 1) {
  return paymentCandidatesSchema.parse(
    await request(`/payment-candidates?q=${encodeURIComponent(q)}&page=${page}`),
  );
}
export async function saveObligation(
  input: ObligationInput,
  csrf: string,
  operation: { clientRequestId: string } | { id: string; expectedVersion: number },
) {
  const { id, ...metadata } = 'id' in operation ? operation : { ...operation, id: undefined };
  return z
    .object({ id: z.uuid() })
    .parse(
      await request(
        id ? `/obligations/${id}` : '/obligations',
        csrf,
        { ...input, ...metadata },
        id ? 'PATCH' : 'POST',
      ),
    );
}
export async function cancelObligation(id: string, expectedVersion: number, csrf: string) {
  return request(`/obligations/${id}/cancel`, csrf, { expectedVersion });
}
export async function linkPayment(
  id: string,
  input: {
    transactionId: string;
    expectedVersion: number;
    amountCentavos: number;
    clientRequestId: string;
  },
  csrf: string,
) {
  return request(`/obligations/${id}/payments`, csrf, input);
}
export async function unlinkPayment(
  id: string,
  paymentId: string,
  expectedVersion: number,
  csrf: string,
) {
  return request(`/obligations/${id}/payments/${paymentId}/unlink`, csrf, { expectedVersion });
}
