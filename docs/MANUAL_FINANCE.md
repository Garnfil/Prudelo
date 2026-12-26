# Phase 2: manual finance

Implemented November 22, 2026. Real Google sign-in testing remains deferred at the owner's request. Automated tests use isolated PostgreSQL databases and browser API fixtures; production authentication has no bypass.

## Available workflows

- Transactions: add income, expenses, refunds, transfers, loan disbursements, and debt-principal repayments; correct or void posted records.
- History: filter by date range, account, type, category, description, and posted/voided status; paginate 50 records at a time.
- Accounts: add accounts, inspect movement-derived recorded balances, and correct opening details with an explicit warning.
- Categories: create categories and rename existing ones. Income/expense type is immutable after creation.
- Budget: view a Monday–Sunday week, net expenses, income, category totals, remaining allowance, and a week-specific limit override.
- Chat home: retain setup and display the current calculated weekly allowance. AI chat is still disabled.

Saving a manual form is the owner's explicit action to post the record. AI/email proposals and their review queue belong to later phases.

## Posting model

All API money fields use integer centavos. Amounts are positive principal/purchase values; account movements carry signs.

| Type           | Account rules                       | Movements                                               | Spending / income   |
| -------------- | ----------------------------------- | ------------------------------------------------------- | ------------------- |
| income         | Asset account                       | Asset + amount                                          | Income + amount     |
| expense        | Asset or liability                  | Selected account - amount                               | Spending + amount   |
| refund         | Asset or liability                  | Selected account + amount                               | Spending - amount   |
| transfer       | Two distinct asset accounts         | Source - amount - fee; destination + amount             | Fee only            |
| loan_received  | Liability source, asset destination | Liability - principal; asset + principal - withheld fee | Fee only; no income |
| loan_repayment | Asset source, liability destination | Asset - principal - fee/interest; liability + principal | Fee/interest only   |

Use expense on a liability account for a credit purchase and debt repayment for its later settlement. Do not record that settlement as another purchase. The app does not infer unknown principal/interest splits; the owner enters them explicitly.

Asset balances can be negative for overdrafts. Liability balances are signed: negative means owed, positive means a credit balance. The account screen labels the distinction and displays the owed/credit magnitude.

## Dates, refunds, and categories

- Records use an effective local date, not an email timestamp or UTC transaction timestamp.
- No posting may precede the user's import start or either participating account's opening date. Future transactions are excluded; upcoming obligations belong to Phase 3.
- Opening balances represent the beginning of their date; transactions on that date are included.
- A linked refund must refer to an active owned expense, use its account/category, and occur on or after it. Active linked refunds cannot exceed its amount.
- Unlinked refunds are supported when the owner cannot link a recorded original purchase; they still reduce spending rather than creating income.
- Refunds affect the week of receipt. A later refund does not rewrite the original week's expense total.
- Correct or void linked refunds before materially changing or voiding their original expense. Description-only corrections remain possible.
- Standard categories are seeded during setup and backfilled by the Phase 2 migration for existing users. No GET request creates categories or financial records.
- A paired financing/transfer record's category classifies its fee, not its principal. Uncategorized is supported.

## Balances and budgets

Recorded balance = opening balance + active posted account movements. These are not bank-verified balances. Missing manual entries still mean incomplete financial data.

Weekly spending = approved/manual posted expense contributions, including explicit fees and negative refunds. Weekly remaining = limit - weekly spending. A negative remaining amount is shown as overspending; a net refund week may increase allowance. Transfers and debt principal do not inflate spending or income.

The budget screen accepts a date within the chosen week. Weeks use the owner's timezone to select the current local date, then Monday–Sunday date boundaries. A saved limit is an override for that specific Monday; other weeks use their own override or the original setup limit. The original default is not retroactively rewritten.

## Corrections and concurrency

- Each financial mutation locks the owner's row and performs validations and writes in one PostgreSQL transaction.
- Creation requires a client-generated UUID request key. Repeating the same request returns the existing record; changing its payload under the same key returns a conflict.
- Corrections and voids require the version displayed by the client. Stale or already voided records return a conflict.
- A voided transaction can be permanently deleted from the explicit Voided history filter using its expected version. This removes the transaction, its account movements, and transaction audit entries. Deletion is blocked while any transaction or obligation payment still references it; void and delete linked refunds first. Review, email, and chat records are separate and remain. Creation request ID deduplication only applies while its transaction record is retained.
- Correction replaces the record's movements atomically. Void removes its active movements and excludes it from summary calculations while retaining the transaction.
- Audit entries retain before/after snapshots for transaction, account, category, and weekly-limit mutations. The UI shows transaction versions and voided history; a detailed audit viewer is not included.
- Financial reads use repeatable-read snapshots. SQL aggregates use PostgreSQL integers, with explicit safe-integer conversion; unsupported totals cause errors rather than rounded results.
- Opening/type edits cannot invalidate active transactions. Account balances are bounded to the supported range; a posting that exceeds it rolls back fully.
- Composite ownership foreign keys prevent transactions/movements from referencing another user's accounts, categories, or original expenses. Session authentication and CSRF checks apply to writes.

## API surfaces

| Endpoint                                        | Purpose                                                                                                         |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| GET /api/finance?date=YYYY-MM-DD                | Accounts with computed balances, categories, and the selected weekly budget; date defaults to current local day |
| GET /api/transactions                           | Filtered history with from, to, accountId, categoryId, type, q, status, page                                    |
| POST /api/transactions                          | Post a manual record with clientRequestId                                                                       |
| PATCH /api/transactions/:id                     | Full financial-field correction with expectedVersion                                                            |
| POST /api/transactions/:id/void                 | Void using expectedVersion                                                                                      |
| DELETE /api/transactions/:id                    | Permanently delete a voided transaction using expectedVersion; removes transaction audit history                |
| POST /api/accounts; PATCH /api/accounts/:id     | Add/correct opening account details                                                                             |
| POST /api/categories; PATCH /api/categories/:id | Add/rename a category                                                                                           |
| PATCH /api/budget                               | Set weekStart (Monday) and limitCentavos                                                                        |

Transaction financial fields: type, description, effectiveDate, amountCentavos, feeCentavos, accountId, counterAccountId, categoryId, refundOfId. Unused references are null. Single-account events cannot include a counter-account or bundled fee. No request accepts a client-supplied owner or derived spending/income totals.

The posting service and shared input schemas also power Phase 3's [confirmed proposals and payment links](REVIEW_AND_OBLIGATIONS.md). Later email/chat integrations must use these services rather than writing movements independently. Financial corrections and voids require unlinking obligation payments first; description-only corrections remain allowed.

## Verification and remaining work

- Real PostgreSQL fixture reconciles salary, cash and credit expenses, transfers, withheld fees, debt repayments, and refunds against exact account balances and weekly totals.
- Coverage includes duplicate/concurrent requests, stale corrections, voids, linked-refund limits, opening/date boundaries, category validation, SQL ownership constraints, zero budgets, cross-week refunds, and rollback on unsupported balances.
- Browser fixtures verify form submission/retry, transfer fees, correction/version changes, account display, void confirmation, categories, and negative remaining allowance. Responsive checks cover 1440, 768, 390, and 320 pixels.
- Real Google login remains deferred. No Gmail/OpenAI calls are part of Phase 2. Review proposals and obligations are implemented in Phase 3; import matching and AI remain future work.

See the root README for startup, migration, and test commands.
