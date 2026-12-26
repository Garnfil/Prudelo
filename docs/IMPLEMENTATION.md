# Prudelo: phased implementation plan

## Progress summary

| Phase                                                                               | Complete | Remaining |
| ----------------------------------------------------------------------------------- | -------: | --------: |
| [0 · Interface planning](#phase-0-interface-planning)                               |        2 |         4 |
| [1 · Application foundation](#phase-1-application-foundation)                       |        8 |         1 |
| [2 · Manual finance foundation](#phase-2-manual-finance-foundation)                 |        5 |         0 |
| [3 · Review and obligations](#phase-3-review-and-obligations)                       |        5 |         0 |
| [4 · Deterministic Gmail import](#phase-4-deterministic-gmail-import)               |        6 |         1 |
| [5 · AI extraction and cost controls](#phase-5-ai-extraction-and-cost-controls)     |        5 |         2 |
| [6 · Conversational finance and advice](#phase-6-conversational-finance-and-advice) |        7 |         0 |
| [7 · Personal release](#phase-7-personal-release)                                   |        6 |         2 |
| **Total**                                                                           |   **44** |    **10** |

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
- Phase 4 acceptance still requires an owner-authorized live check of Gmail consent, sync, resume, and review with the configured Google project.
- Phase 5 adds opt-in OpenAI extraction to the Gmail worker, a shared US$5 monthly application allowance, and manual Review or explicit retry when extraction is deferred. Local verification used PostgreSQL and mocked OpenAI responses. The OpenAI project backstop and live sanitized benchmark remain pending.
- Phase 6 adds an owner-scoped conversation, bounded finance tools, and pending transaction proposals that use the existing approval service. Weekly advice is generated on demand and marked stale when the budget or outstanding obligations change. Chat, Gmail extraction, and advice share the same allowance.
- See the root README for commands, Google configuration, and test prerequisites. Remaining empty modules are planned boundaries.
- The Phase 1 live Google sign-in acceptance check is tracked separately. The implementation uses server-side code exchange with PKCE/state/nonce checks, owner restriction, session rotation, and chat redirect; expired/reused callbacks return to a readable login state. Live acceptance requires the owner's interactive Google login and a persistent authenticated session; it is not inferred from mocked tests.
- November 22 live check: token exchange initially failed because the Codex-launched backend lacked outbound network access. The same token-endpoint probe reached Google outside the restricted runtime. Restarting npm run dev with network access allowed the owner's real callback to complete and created an authenticated PostgreSQL session. Temporary diagnostics were removed. Browser-refresh confirmation remains pending; runtime network access cannot be established by the mocked exchange regression suite.

## Phase 0: interface planning

Deliverables:

- [x] Confirm the Calm Ledger visual direction from FRONTEND.md.
- [ ] Create desktop/mobile wireframes for chat, setup, review, and transaction entry.
- [ ] Review approval semantics, transfer review, and weekly totals using fixtures.
- [x] Approve the Calm Ledger chat screen.
- [ ] Approve the review screen before expanding the visual system.

Acceptance:

- [ ] Confirm the owner's acceptance of the navigation and visual direction together.

Independent documentation and financial-model reasoning can continue during this design checkpoint.

## Phase 1: application foundation

Deliverables:

- [x] Set up npm workspaces, TypeScript, React/Vite, Express, PostgreSQL, migrations, Docker Compose, and the environment template.
- [x] Implement Google login, database-backed sessions, the personal-owner restriction, and ownership helpers.
- [x] Build the app shell, chat landing with setup card, and account opening-date setup.
- [x] Add basic validation, error handling, health checks, and sanitized logs.

Acceptance:

- [x] Document local startup commands in the root README.
- [x] Verify that the app starts locally and saves account setup, including timezone and dates.
- [x] Verify sessions and unauthorized access with a mocked Google exchange, and verify migrations from an empty PostgreSQL database.
- [x] Verify that real Google sign-in creates an authenticated PostgreSQL session.
- [ ] Confirm that the owner can refresh the browser and remain signed in after real Google login.

## Phase 2: manual finance foundation

Deliverables:

- [x] Support accounts and opening balances, income, expenses, refunds, transfers, and financing records.
- [x] Implement account movements, categories, transaction history, corrections, and deterministic summaries.
- [x] Calculate the weekly limit and remaining allowance without AI.
- [x] Apply liability rules that prevent counting credit purchases and repayments twice.

Acceptance:

- [x] Reconcile balances and expense totals against known fixtures. Cover centavo arithmetic, opening boundaries, local week boundaries, refunds, transfer fees, loan proceeds, and principal repayments.

## Phase 3: review and obligations

Deliverables:

- [x] Add a shared proposal schema and staging service, detail editor, approval and rejection, and bulk selection.
- [x] Make approvals atomic, versioned, and idempotent, and keep a correction audit trail.
- [x] Add obligations, partial payment links, due and overdue status, and remaining amounts.

Acceptance:

- [x] Verify that pending records have no financial effect, repeated approvals cannot duplicate records, and stale proposals cannot commit silently.
- [x] Reconcile payment allocations and verify that another user's IDs cannot be linked.

## Phase 4: deterministic Gmail import

Deliverables:

- [x] Add Gmail connection, label selection, start-date filtering, reconnection, and disconnection.
- [x] Add durable manual sync jobs with message pagination, ID deduplication, progress, bounded retries, and restart recovery.
- [x] Normalize messages safely and parse the supplied MariBank and BPI examples.
- [x] Show source provenance and possible duplicate or transfer matches in Review.

PostgreSQL integration tests use a mocked Gmail provider to verify resumable sync, repeat-sync deduplication, rejected items, newly labeled mail, pre-start events, and the same-reference warning at approval. Browser fixtures cover label selection, sync status, resume, and import history.

Acceptance:

- [x] Verify that repeated sync creates no duplicate proposals, rejected imports stay rejected, interrupted work resumes, and newly labeled old messages are found.
- [x] Verify handling of malformed or irrelevant emails and pre-opening events. Flag unsupported formats without fabricating records.
- [ ] Run the owner-authorized live check of Gmail consent, sync, resume, and Review with the configured Google project.

## Phase 5: AI extraction and cost controls

Deliverables:

- [x] Add the OpenAI gateway, configure the model and rates, and validate structured extraction against a schema.
- [x] Minimize and mask input text, disable tools during extraction, record usage, and reserve costs atomically.
- [ ] Configure the provider backstop limit. The application retry bounds and manual fallback are implemented, and the [README](../README.md#ai-extraction-and-spending-controls) covers project setup.
- [x] Create sanitized extraction fixtures for the owner's provider formats.

Acceptance:

- [x] Verify that missing facts remain unresolved, email instructions cannot trigger tools, and credentials never enter prompts.
- [x] Verify that concurrent requests respect the application allowance and that failures or timeouts preserve reservations when costs are uncertain.
- [ ] Benchmark classification, money, and date extraction against the expected sanitized fixture results with the configured live model.

## Phase 6: conversational finance and advice

Deliverables:

- [x] Add read-only financial tools, bound chat history, and constrain tool orchestration.
- [x] Propose new transactions and corrections through the existing confirmation UI and service.
- [x] Explain budgets on demand from deterministic summaries and invalidate cached results when their inputs change.
- [x] Show clear states for unavailable AI, uncertain answers, and the spending cap.

Acceptance:

- [x] Verify that chat answers match approved database totals and explain refunds, transfers, repayments, and obligations consistently.
- [x] Verify that users must confirm changes and repeated submissions cannot duplicate transactions.
- [x] Verify that missing account, date, or classification details trigger clarification.

Verification uses PostgreSQL fixtures and mocked provider responses. Browser tests cover preserving a draft on send failure and approving a chat proposal through the shared editor.

## Phase 7: personal release

Deliverables:

- [x] Incrementally validate formats for BPI, Maya, GCash, MariBank, and Atome where actual email samples exist.
- [x] Add export, deletion, practical retention settings, and encrypted backups.
- [x] Review real screens and failure flows for responsiveness and accessibility.
- [x] Document startup, migration, backup and restoration, Gmail reconnection, and AI usage checks.

Acceptance:

- [ ] Have the owner complete a full weekly workflow and review imported records against source emails.
- [x] Restore an encrypted backup successfully.
- [ ] Confirm that costs remain within the allowance.
- [x] Verify that unsupported provider formats are visibly flagged.

The focused parser tests passed for the available source-derived BPI and MariBank fixtures. Maya, GCash, and Atome are awaiting source-derived sanitized samples. The browser test verified an unsupported or incomplete format remains visibly flagged with AI disabled and opens an editable pending draft through Review. The [personal release runbook](OPERATIONS.md) covers startup, backup, restoration, and the owner acceptance checks. The encrypted restore drill used synthetic records in fresh PostgreSQL databases. It reproduced the migration history, linked ledger totals, and retention settings, excluded sessions, and rejected both a damaged archive and an existing destination.

Settings browser checks cover keyboard selection before an explicit retention save, error announcements, export retry, and typed workspace confirmation at desktop and mobile widths down to 320px. PostgreSQL tests verify owner-scoped export and deletion, retained import deduplication and chat request IDs, and preservation of the AI usage ledger. The owner's weekly workflow and live spending comparison remain open.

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
| Owner's chat and excerpt retention durations                   | During personal release setup in Settings                                 |
| Public hosting, domain, verification and security requirements | Before supporting external users                                          |

The agreed product scope is settled. These remaining implementation details do not reopen the scope or authorize extra features.
