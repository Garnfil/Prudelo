# Prudelo: phased implementation plan

The owner authorized directory structure and dependency scaffolding on November 22, 2026, after approving the Calm Ledger chat mockup. Read [PROJECT.md](PROJECT.md), [ARCHITECTURE.md](ARCHITECTURE.md), and [FRONTEND.md](FRONTEND.md) first. Ship one working milestone at a time; avoid building all integrations simultaneously.

## Current milestone

- Approved: Calm Ledger visual direction and chat mockup.
- Scaffold milestone complete: npm workspaces, installed/pinned dependencies, toolchain, initial web/API startup, shared contracts, theme tokens, database tooling, environment template, and Docker development configuration.
- Phase 1 implemented: owner-restricted Google OAuth flow, PostgreSQL-backed sessions, users/accounts/sessions migration, authenticated Calm Ledger shell, first-use setup, saved opening balances/start date/timezone/weekly preference, logout, CSRF, readiness checks, and sanitized errors.
- Verified with real PostgreSQL and mocked Google exchange; browser tests use mocked API responses. Real Google sign-in remains pending at the owner's explicit request to test it later. Phase 1 is not marked fully accepted until that live check succeeds.
- Phase 2 implemented under explicit owner authorization while real Google verification remains deferred: manual income/expense/refund/transfer/loan/debt-payment posting, movement-derived balances, account/opening corrections, editable category names, filtered/versioned history, idempotent saves, audited corrections/voids, and deterministic weekly budgets with per-week overrides.
- Verified against real PostgreSQL reconciliation fixtures and browser UI fixtures, including transfers, credit settlement, loan proceeds/principal/fees, refunds, date/week boundaries, stale/duplicate requests, tenant ownership, and rollback on unsupported balances. See [manual finance rules](MANUAL_FINANCE.md).
- Phase 3 implemented under explicit owner authorization: shared typed proposals, source deduplication, detail editing, reject/reopen, versioned/idempotent approval, per-item bulk results, audited changes, basic obligations, partial payment allocation, and due/overdue/remaining summaries. Review and Obligations extend the approved Calm Ledger tokens and navigation.
- Verified with real PostgreSQL and browser fixtures, including approval retries, stale proposals/targets, ownership, partial/global allocations, and complete rollback of a newly posted payment when allocation fails. See [review and obligation rules](REVIEW_AND_OBLIGATIONS.md).
- Phase 4 Gmail import foundation implemented: separate read-only Gmail OAuth, encrypted refresh-token storage, user-created label selection, start-date filtering, durable paginated sync jobs, bounded retries and lease recovery, message-ID deduplication, sanitized source provenance, unsupported-format review proposals, and duplicate/transfer warnings in Review.
- Phase 4 deterministic parsing uses the owner's sanitized MariBank and BPI templates. Imported drafts retain unresolved details for Review, including missing transaction dates, USD-only amounts, and classifications that depend on account ownership or transaction purpose.
- Phase 4 acceptance still requires an owner-authorized live check of Gmail consent, sync, resume, and review with the configured Google project. Phase 5 AI work remains out of scope.
- See the root README for commands, Google configuration, and test prerequisites. Remaining empty modules are planned boundaries.
- The Phase 1 live Google sign-in acceptance check is tracked separately. The implementation uses server-side code exchange with PKCE/state/nonce checks, owner restriction, session rotation, and chat redirect; expired/reused callbacks return to a readable login state. Live acceptance requires the owner's interactive Google login and a persistent authenticated session; it is not inferred from mocked tests.
- November 22 live check: token exchange initially failed because the Codex-launched backend lacked outbound network access. The same token-endpoint probe reached Google outside the restricted runtime. Restarting npm run dev with network access allowed the owner's real callback to complete and created an authenticated PostgreSQL session. Temporary diagnostics were removed. Browser-refresh confirmation remains pending; runtime network access cannot be established by the mocked exchange regression suite.

## Phase 0: interface planning

Deliverables:

- Confirm a visual direction from FRONTEND.md.
- Create desktop/mobile wireframes for chat, setup, review, and transaction entry.
- Review approval semantics, transfer review, and weekly totals using fixtures.
- Approve one chat and one review screen before expanding the visual system.

Complete when the owner accepts the navigation and visual direction. This design checkpoint does not block independent documentation or financial-model reasoning.

## Phase 1: application foundation

Deliverables:

- npm workspaces, TypeScript configuration, React/Vite, Express, PostgreSQL, migrations, Docker Compose, environment template.
- Google login, database-backed sessions, personal-owner restriction, ownership helpers.
- App shell, chat landing with setup card, account opening-date setup.
- Basic validation, error handling, health checks, and sanitized logs.

Complete when the owner can start locally, sign in, and save account setup. Verify sessions, unauthorized access, timezone/date setup, and migrations from an empty database. Document actual startup commands once they exist.

## Phase 2: manual finance foundation

Deliverables:

- Accounts and opening balances; income, expenses, refunds, transfers, and financing records.
- Account movements, categories, transaction history, corrections, and deterministic summaries.
- Weekly limit and remaining allowance without AI.
- Liability semantics sufficient to prevent counting credit purchases and repayments twice.

Complete when a known fixture set reconciles balances and expense totals. Test centavo arithmetic, opening boundaries, local week boundaries, refunds, transfer fees, loan proceeds, and principal repayments. Manual tracking must already be useful.

## Phase 3: review and obligations

Deliverables:

- Shared proposal schema and staging service, detail editor, approval/rejection, bulk selection.
- Atomic/versioned/idempotent approval and correction audit trail.
- Obligations, partial payment links, due/overdue status, and remaining amounts.

Complete when pending records have no financial effect, repeated approval cannot duplicate records, stale proposals cannot commit silently, and payment allocations reconcile. Verify another user's IDs cannot be linked even though public signup is disabled.

## Phase 4: deterministic Gmail import

Deliverables:

- Gmail connection, label selection, start-date filtering, reconnect/disconnect.
- Durable manual sync jobs, message pagination, ID deduplication, progress, bounded retries, and restart recovery.
- Sanitized message normalization and provider parsers based on real examples. The supplied MariBank and BPI examples are implemented.
- Source provenance and possible duplicate/transfer matching in review.

PostgreSQL integration tests use a mocked Gmail provider to verify resumable sync, repeat-sync deduplication, rejected items, newly labeled mail, pre-start events, and the same-reference warning at approval. Browser fixtures cover label selection, sync status, resume, and import history.

Complete when repeated sync creates no duplicate proposals, rejected imports stay rejected, interrupted work resumes, and newly labeled old messages are found. Verify malformed/irrelevant emails and pre-opening events. Unsupported formats are flagged without fabricated records.

## Phase 5: AI extraction and cost controls

Deliverables:

- OpenAI gateway, configured model/rates, structured extraction schema and validation.
- Text minimization/masking, no-tool extraction, usage records, atomic cost reservation.
- Provider backstop limit configuration, bounded retries, AI-disabled/manual fallback.
- Sanitized extraction fixtures for the owner's provider formats.

Complete when missing facts remain unresolved, email instructions cannot trigger tools, credentials never enter prompts, and concurrent requests respect the application allowance. Test failures/timeouts without releasing uncertain cost reservations unsafely. Benchmark classification and money/date extraction; do not treat model confidence as proof.

## Phase 6: conversational finance and advice

Deliverables:

- Read-only financial tools, bounded chat history, constrained tool orchestration.
- Proposed transaction creation/correction with the existing confirmation UI/service.
- On-demand budget explanation from deterministic summaries, with cache invalidation.
- Clear AI unavailable, uncertain-answer, and spending-cap states.

Complete when chat answers match approved database totals, users must confirm mutations, duplicate submissions cannot duplicate transactions, and missing account/date/classification triggers clarification. Verify refunds, transfers, repayments, and obligations are explained consistently.

## Phase 7: personal release

Deliverables:

- Incremental validated formats for BPI, Maya, GCash, MariBank, and Atome where actual email samples exist.
- Export/deletion, practical retention settings, encrypted backup and tested restoration.
- Responsive/accessibility review of real screens and failure flows.
- Operating instructions: startup, migration, backup/restore, Gmail reconnection, AI usage checks.

Complete when the owner uses a full weekly workflow, reviews imported records against source emails, restores a backup successfully, and confirms costs remain within the allowance. Unsupported provider formats must remain visibly unsupported rather than falsely advertised as reliable.

## Verification priorities

Use focused unit tests for financial/date logic and parser fixtures; database integration tests for ownership, approval, allocations, deduplication, and concurrent cost reservations. Add a small number of end-to-end tests for sign-in/setup, manual transfer, import review, and chat confirmation. External APIs can be mocked in automated tests; run limited owner-authorized smoke checks for real OAuth and model behavior.

Do not spend effort on snapshot tests that merely mirror markup or broad test scaffolding before the corresponding feature exists. Use meaningful acceptance criteria rather than arbitrary coverage targets.

## One-developer operating rules

- One active phase and one provider format at a time.
- Reuse finance services, proposal contracts, and UI forms across manual, email, and chat paths.
- Keep application functionality usable when external services fail.
- Inspect actual usage before adding caching infrastructure or workers.
- Update these documents when a confirmed scope decision changes.
- Recheck live API prices and policies before integration; record the chosen model/rates.
- Do not commit secrets, real emails, or personal financial fixtures.
- Do not add public hosting, automated synchronization, multi-currency, or amortization under the existing MVP scope.

## Decisions still to settle before their dependent work

| Decision                                                       | When                                                                      |
| -------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Review-screen design and secondary-screen details              | Before implementing those screens; Calm Ledger chat direction is approved |
| Real sanitized provider fixtures and first format              | Before deterministic email parsers                                        |
| Model choice, token bounds, batch limits, price configuration  | Before live AI requests                                                   |
| Exact chat/excerpt retention duration                          | Before personal release                                                   |
| Public hosting, domain, verification and security requirements | Before supporting external users                                          |

The agreed product scope is settled. These remaining implementation details do not reopen the scope or authorize extra features.
