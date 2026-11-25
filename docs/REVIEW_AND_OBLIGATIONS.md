# Implemented review and obligations

Phase 3 extends the manual ledger. Gmail ingestion and AI remain later phases; staging and approving proposals makes no external API calls. Real Google sign-in testing remains explicitly deferred. There is no development authentication bypass.

## Review workflow

Review is available after account setup. Create a transaction or obligation proposal manually, or use **Propose correction** in transaction history. These entry points exercise the same staging service that later imports and chat will use. Creating a manual obligation directly from Obligations remains an explicit manual save.

Each proposal contains one typed action: transaction creation/correction, obligation creation/correction, or linking an existing payment. Creating a payment can additionally allocate part of that payment to one existing obligation in the same atomic approval. Larger action graphs and transfer matching are outside this phase.

- Pending proposals, edits, rejections, and reopening have no effect on account balances, spending, or obligation payments.
- Missing information stays unresolved. The editor requires complete, valid posting details before approval. Source excerpts are bounded plain text; HTML and remote images are not rendered.
- Details show the current target and proposed change. Changes use an explicit proposal version and, for corrections/allocations, the target's expected version. Existing-payment proposals bind the payment version as well as the obligation version.
- A stale action cannot commit silently. Refresh, inspect the current record, and explicitly choose **Use current record version** before approving against a changed target.
- Possible duplicates are flagged using owner/type/account/date/amount for transactions and provider/date/amount for obligations. This is a warning heuristic, not automatic matching. Individual acknowledgement is required before approval.
- Bulk selection covers ready items on the visible page only, up to 50. Each selection binds the displayed version; editing invalidates that selection. Warnings require individual review. Each approval is its own atomic transaction and the response preserves each item's success or failure.
- Approval commits the posting, optional allocation, audit entries, and proposal status together. An error rolls everything back. Retrying the same approval key and original proposal version returns the existing result without posting again.
- Origin/source keys and request hashes deduplicate staging. Retries preserve edited or rejected records; conflicting source contents do not replace the existing proposal. Rejected records require an explicit reopen.

There is no inbox importer yet. The stored origin, source key, label, and excerpt are the provenance foundation; Gmail message tables and multi-message matching belong to Phase 4. Audit snapshots are persisted for proposal and financial changes; an audit-history screen is not included.

## Obligation and payment rules

An obligation is a reminder containing provider, amount due, and due date. It does not create an expense, a liability balance, or an income posting. Status is derived from linked payments and the owner's local date: unpaid, partially paid, overdue, paid, or cancelled. Overdue takes precedence over partial when money remains after the due date. Due today is not overdue.

Payments link existing posted **asset-account expenses or debt repayments**. Credit purchases, internal transfers, income, refunds, loan proceeds, and voided transactions cannot settle an obligation. The available amount is the payment amount plus an explicitly posted fee, less allocations to every obligation. Allocation cannot exceed that capacity or the obligation's remaining amount. One payment can cover multiple obligations, with one link per payment/obligation pair.

Linking or unlinking a posted payment only changes allocation records; it never posts money again. A new payment proposal posts money only on approval, with its allocation committed atomically. Use debt repayment when settling a credit purchase already recorded in the ledger, so the principal is not counted as an expense twice.

Manual corrections cannot reduce the amount due below payments already linked. Unlink payments before cancelling an obligation or changing/voiding the linked transaction's financial fields. Description-only transaction corrections remain allowed. Unlinking preserves the original transaction and its financial effect. Cancellation preserves the obligation and audit history.

All writes use authenticated ownership, CSRF checks, and a per-owner database lock; composite foreign keys prevent cross-owner links. Money remains integer centavos and PHP only. Read lists use bounded pages; the personal-use obligation summary currently loads the owner's obligation/link set before deriving statuses, a deliberate small-MVP tradeoff.

## API

| Endpoint                                             | Behavior                                                                                        |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| GET /api/proposals?status=pending&page=1             | Paginated proposals, live issues/warnings, pending count                                        |
| POST /api/proposals                                  | Stage with clientRequestId, origin, sourceLabel, optional sourceKey/sourceExcerpt, typed action |
| PATCH /api/proposals/:id                             | Edit pending action with expectedVersion                                                        |
| POST /api/proposals/:id/reject or /reopen            | Versioned state change                                                                          |
| POST /api/proposals/:id/approve                      | expectedVersion, clientRequestId, acknowledgeWarnings                                           |
| POST /api/proposals/bulk-approve                     | Explicit items with IDs, versions, and approval keys; per-item results                          |
| GET /api/obligations?status=upcoming&page=1          | Outstanding including overdue; also all/unpaid/partial/overdue/paid/cancelled                   |
| POST /api/obligations                                | Manual creation with clientRequestId                                                            |
| PATCH /api/obligations/:id                           | Manual correction with expectedVersion                                                          |
| POST /api/obligations/:id/cancel                     | Cancel unlinked obligation with expectedVersion                                                 |
| GET /api/payment-candidates?q=&page=1                | Eligible posted payments and globally unallocated amounts                                       |
| POST /api/obligations/:id/payments                   | Link transactionId and amountCentavos using expectedVersion/clientRequestId                     |
| POST /api/obligations/:id/payments/:paymentId/unlink | Remove allocation using expectedVersion                                                         |

Shared request/response schemas live in packages/contracts/src/review.ts. Backend routes never accept an owner ID from the caller. Correction actions carry expectedVersion for the target; payment.link also requires expectedTransactionVersion.

## Verification

Real PostgreSQL integration fixtures exercise pending zero-effect behavior, incomplete edits, duplicate acknowledgement, concurrent/idempotent approvals, stale target versions, per-item bulk failures, rejected-source deduplication, ownership and SQL constraints, partial/global payment capacity, cancellation, correction guards, and rollback after a posting succeeds but its allocation fails. Tests use disposable databases and session fixtures without live Google or OpenAI requests.

Browser fixtures exercise editing and explicit approval, invalidated bulk selections, mixed bulk results, duplicate acknowledgement, reject/reopen, manual obligations, existing-payment link/unlink, and a new payment proposal approved through Review. Screens are checked at desktop, tablet, and mobile widths down to 320px. These fixtures verify interface behavior independently of real Google sign-in; they do not claim live provider acceptance.
