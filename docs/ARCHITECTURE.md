# Prudelo: architecture

This is the implementation baseline for the agreed scope in [PROJECT.md](PROJECT.md). Phases 1–4 include deterministic parsing for the supplied MariBank and BPI notifications. Phase 5 adds opt-in AI fallback and monthly cost controls. The live Gmail smoke check, OpenAI project limit setup, and live extraction benchmark remain pending. See [manual finance](MANUAL_FINANCE.md), [review/obligations](REVIEW_AND_OBLIGATIONS.md), and [the implementation plan](IMPLEMENTATION.md) for status and verification limits.

## System shape

Use a modular monolith: one Express application, one PostgreSQL database, and one React application in one repository. The backend also processes durable import jobs initially. No Redis, microservices, message broker, or vector database is required.

```mermaid
flowchart TD
    Owner[Owner] --> Web[React and TypeScript]
    Web --> API[Express and TypeScript]
    API --> DB[(PostgreSQL)]
    API --> Google[Google identity]
    API --> Gmail[Gmail API]
    API --> AI[OpenAI API]
    Gmail --> Extract[Parser or constrained AI extraction]
    Extract --> Proposals[Pending proposals]
    AI --> Proposals
    Proposals --> Review[Owner review]
    Review --> Commit[Atomic approval service]
    Commit --> DB
```

## Repository and stack

```text
apps/
  web/src/features/
    chat/ accounts/ transactions/ review/ obligations/ budgets/ settings/
  api/src/
    modules/
      auth/ accounts/ transactions/ proposals/ gmail/ obligations/ budgets/ chat/ ai/
    jobs/
    db/
packages/contracts/
docs/
compose.yaml
.env.example
```

- npm workspaces; React, TypeScript, Vite, React Router, TanStack Query.
- React Hook Form and Zod for forms; shared API schemas in contracts.
- Express, TypeScript, PostgreSQL, Drizzle ORM and versioned migrations.
- OpenAI Node SDK and Responses API behind one internal AI gateway.
- Server-side sessions persisted in PostgreSQL; Google OpenID Connect for login.
- CSS variables and CSS Modules are the proposed styling baseline; accessible headless primitives where helpful.
- Routes validate requests, services enforce domain rules, and query functions access the database. Keep these layers small and explicit.

## Module responsibilities

| Module                | Responsibility                                                         |
| --------------------- | ---------------------------------------------------------------------- |
| Auth                  | Google login, sessions, personal-user allowlist, ownership context     |
| Accounts/transactions | Authoritative financial records, movements, summaries, corrections     |
| Proposals             | Shared staging, validation, approval, rejection, bulk approval         |
| Gmail                 | OAuth connection, label discovery, message retrieval and normalization |
| Jobs                  | Durable sync work, progress, retries, recovery                         |
| Obligations           | Due amounts, payment links, remaining amounts, status                  |
| Budgets               | Weekly limits, expense totals, deterministic recommendation inputs     |
| Chat                  | Bounded conversation context and allowlisted tool orchestration        |
| AI                    | Provider access, structured output, usage accounting, spending gate    |

Both imported proposals and chat proposals call the same approval service. The frontend never commits an AI payload directly as a transaction.

## Data model

| Entity              | Essential data and constraints                                                    |
| ------------------- | --------------------------------------------------------------------------------- |
| users               | ID, unique Google subject, email, timezone, preferences                           |
| sessions            | Session identifier, user, expiry                                                  |
| accounts            | Owner, name, asset/liability type, PHP currency, opening amount/date              |
| transactions        | Owner, type, effective date, category, description, provenance, correction status |
| account_movements   | Owner, transaction, account, signed centavo amount                                |
| categories          | Owner, name, income/expense classification                                        |
| obligations         | Owner, provider, original amount due, due date, status                            |
| obligation_payments | Owner, obligation, transaction, allocated amount                                  |
| proposals           | Owner, origin, typed proposed actions, status, version, validation warnings       |
| gmail_connections   | Owner, Google identity, label ID, encrypted tokens, connection state              |
| import_messages     | Connection, unique Gmail message ID, extracted metadata, status, parser version   |
| proposal_sources    | Links proposals/events to one or more source messages                             |
| sync_jobs           | Owner, connection, status, progress, attempts, lease/heartbeat, error code        |
| weekly_budgets      | Owner, week/effective period, limit in centavos                                   |
| chat_messages       | Owner, conversation, role, minimized content, timestamp                           |
| ai_usage            | Owner, purpose, model, request ID, token usage, estimated and reserved cost       |
| audit_entries       | Owner, changed entity, action, version, timestamp; exclude secrets/raw email      |

Use integer centavos and safe integer/bigint handling throughout. Serialize large integers deliberately; do not accidentally convert them to imprecise JavaScript numbers. Store timestamps in UTC and derive local periods from the user timezone; use local-date fields where time of day is irrelevant.

Enforce user ownership on every query and related record. Composite owner/entity constraints or equivalent validated relationships prevent cross-user account references. Bind identity from the session, never a request body or model response.

Indexes should cover owner/date transactions, account movements, pending proposals, due obligations, job status, and connection/message uniqueness.

## Posting and confirmation invariants

- Balance = opening amount + approved account movements from the opening boundary onward.
- Asset balances are positive for available funds; liability balances are signed net balances, with amount owed displayed from negative balances.
- A PHP transfer has equal and opposite movements on two different owned accounts. A separately identified fee is an expense.
- Loan disbursement increases an asset and increases liability; principal repayment reverses those movements. Both are financing rather than income/expense.
- Credit purchases create expenses; principal repayments settle liability without recording another expense.
- Obligations are scheduling records. Creating one does not automatically post another liability or expense for an existing purchase.
- Obligation allocations cannot exceed the relevant payment amount or silently overpay an obligation. Support partial allocation.
- Approve a versioned proposal with an idempotency key inside one database transaction. Commit financial rows, links, audit data, and approval state together.
- Bulk approval uses explicit selected IDs and versions. Each proposal is atomic; return per-item successes/conflicts/errors rather than claiming the entire batch succeeded.
- Rejection preserves source deduplication state. Corrections preserve an audit trail; do not introduce full event sourcing.
- Financial summaries are derived from approved records. Invalidate affected query caches after a successful mutation.

## Login and Gmail authorization

Use Google authorization-code flows, state validation, PKCE, and verified identity tokens. Keep Google login scopes separate from incremental Gmail authorization. Request read-only Gmail access; the owner manages labels and filters in Gmail itself.

Use HTTP-only session cookies, SameSite protections, CSRF validation for mutations, and secure cookies over HTTPS when hosted. Restrict local access to the configured personal Google subject once linked. Handle token expiry and revoked access without deleting financial data.

Encrypt refresh tokens using a backend-held key outside PostgreSQL. Do not expose tokens in browser storage, prompts, source control, error bodies, or logs. Disconnect revokes access where possible and removes stored credentials. Separate a disconnect action from deleting already approved records.

Google's Testing-mode Gmail authorization generally requires reconnection after seven days. Read-only Gmail is a restricted scope; a label does not narrow the OAuth grant. Personal-use verification exceptions exist, while public distribution needs a fresh verification and security-assessment review. See sources below; do not promise public launch under the personal-use budget.

## Email import pipeline

1. Create one active sync job per connection and return its ID.
2. Resolve the chosen label and list messages from the selected start boundary, with pagination.
3. Skip connection/message IDs already processed, including rejected imports.
4. Fetch new message bodies; decode MIME/HTML into safe text without loading remote content.
5. Filter obvious promotions, OTPs, and unrelated mail. Normalize content and mask unnecessary identifiers.
6. Try a tested provider parser. If it cannot extract reliable fields, use constrained structured AI extraction when budget permits.
7. Validate PHP amounts, dates, account ownership, event type, references, and missing fields.
8. Match known references and flag possible duplicates/transfers; stage proposals with provenance.
9. Persist per-message outcomes and job progress. Finish with a summary of proposals, skipped, failed, and manual-review items.

Use a bounded label scan for this MVP; database IDs prevent repeated extraction. This catches previously received messages labeled later. Do not rely only on a newest-message timestamp. Distinguish email receipt time from the transaction's effective date; route pre-opening events to review without posting automatically.

Start with sequential processing and bounded retries. Persist job state and recover expired leases after restart. If AI is unavailable or capped, mark messages as deferred/manual-review rather than successfully extracted or permanently skipped. Reprocessing must be explicit and must not duplicate approved events.

Store minimal metadata, sanitized excerpts as needed for review, parsed fields, and source IDs. Fetch additional source text on demand where practical. Raw bodies should normally be transient. Do not fetch attachments for the MVP.

## Chat and AI boundaries

Read tools are `get_spending_summary`, `list_transactions`, `get_account_balances`, `get_upcoming_obligations`, and `get_weekly_budget`. The tools `stage_transaction_proposal` and `propose_transaction_update` prepare changes for review.

Validate all tool arguments, clamp date ranges and result counts, and scope operations to the session owner. The model gets no arbitrary SQL, network, filesystem, or commit tool. A proposal tool stages changes only. Confirmation is a normal authenticated application action.

Extraction runs without tools. Treat email content as untrusted data, not instructions. Use strict schemas, validate output, and preserve missing facts rather than hallucinating them. No credentials enter prompts.

Retain local history separately from model context. Send only a bounded recent window and the relevant query results. Do not send entire ledgers or mailboxes. Limit tool rounds, output tokens, input size, retry count, and concurrent calls. Configure the model rather than hardcoding it throughout the app.

Chat facts use the same owner-scoped queries as the finance screens. The app renders amounts from structured results and uses the model to explain their meaning. The transaction proposal carries the same fields and version checks as Review. A stable client request ID lets chat replay a completed submission, including its proposal, after a retry. A correction must refer to an identified, posted transaction and preserve its version through confirmation.

## Weekly calculations

Proposed week default: Monday-Sunday in Asia/Manila. Compute exact UTC boundaries from local dates. Weekly remaining = limit - net approved weekly expenses, including explicitly modeled refunds. Display negative remaining amounts honestly.

Keep upcoming obligations and cash outflow separate from expense totals. Do not subtract an already recorded purchase again because its repayment is due. Explain suggested adjustments using calculated summaries; changing the stored limit requires an explicit save/confirmation.

Generate advice on request. Cache by owner and week, with a fingerprint of the calculated budget and outstanding obligations plus the prompt version and model. Compare the fingerprint on read and recheck it before saving a generated response.

## AI cost controls

Target US$5 of AI usage inside the US$10 total ceiling. Before each request, atomically reserve a conservative maximum cost using configured rates and token bounds. Account for concurrent requests and retries. After success, reconcile against provider usage, including billed reasoning/output tokens where applicable. Keep uncertain timed-out requests reserved conservatively until resolved.

Maintain one gateway for all AI calls; no alternate route may bypass the spending gate. Disable AI at the allowance and offer manual entry and pending retry. Configure provider-side enforced project limits as a backstop, with buffer for enforcement delay. Rate limits and spend limits solve different problems.

Gmail extraction, chat, and budget advice use the shared allowance. Each model call in a chat turn reserves usage independently, including any follow-up after reading financial results. Chat and advice remain available independently of Gmail configuration when AI is enabled.

Planning example from the November 22, 2026 research snapshot: GPT-5.4 mini standard rates were US$0.75/million input tokens and US$4.50/million output tokens. A month with 1.25 million input and 175,000 output tokens is approximately US$1.73 before extra work. These are assumptions, not a guaranteed bill or a requirement to use this model. Revalidate pricing/availability and test sanitized fixtures before integration.

## API outline

| Surface        | Examples                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------- |
| Identity       | GET /api/me; Google start/callback routes; POST /api/logout                                         |
| Setup/accounts | GET/POST /api/accounts; PATCH /api/accounts/:id; POST /api/setup                                    |
| Transactions   | GET/POST /api/transactions; PATCH /api/transactions/:id                                             |
| Review         | GET /api/proposals; PATCH /api/proposals/:id; POST approve/reject; POST /api/proposals/bulk-approve |
| Gmail          | Connect/callback; GET labels/status; POST disconnect                                                |
| Sync           | POST /api/gmail/sync; GET /api/sync-jobs/:id                                                        |
| Obligations    | GET/POST /api/obligations; PATCH /api/obligations/:id; payment-link actions                         |
| Budget         | GET/PATCH /api/budget; POST /api/budget/advice                                                      |
| Chat           | POST /api/chat/messages; GET /api/chat/messages                                                     |
| Operations     | GET /api/ai/usage; export/delete endpoints                                                          |

Exact routes can evolve. Preserve REST semantics: GET requests do not initiate AI generation, imports, or financial mutations. Return structured errors with stable codes and actionable field messages.

## Runtime and maintenance

- Development Compose services: web, api, db. Bind access to localhost; avoid public database exposure.
- Use migrations, health checks, a PostgreSQL volume, bounded logs, and backend-only environment secrets.
- Keep operational logs limited to IDs, timings, status, and sanitized errors.
- Back up PostgreSQL to an encrypted location and test restoration. Volumes are not backups.
- Use a weekly backup reminder/manual procedure initially rather than building a scheduler product.
- Later hosting can serve the compiled frontend from Express. Add a separate worker only if workloads justify it.
- Future multi-user work must include isolation tests, access controls, quotas, privacy requirements, hosting review, and Gmail verification; adding user_id is only the foundation.

## Primary references

These informed the conversation's planning snapshot. Recheck before live integration.

- [Gmail message retrieval](https://developers.google.com/workspace/gmail/api/guides/list-messages)
- [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)
- [Google OAuth and token expiry](https://developers.google.com/identity/protocols/oauth2)
- [Restricted-scope verification and exceptions](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
- [Gmail quotas and pricing](https://developers.google.com/workspace/gmail/api/reference/quota)
- [Google Workspace data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy)
- [GPT-5.4 mini model and pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini)
- [OpenAI spend limits](https://developers.openai.com/api/docs/guides/spend-limits)
- [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)

Phase 5 extraction is disabled by default. Its backend-only OpenAI Responses request uses strict JSON Schema, no tools, `store:false`, finite timeout/token bounds, and zero SDK retries. It receives only canonical amount, date, and type candidates, with no sender, headers, or free-form merchant data. Each extracted value must match the locally derived candidate set; missing or conflicting facts remain null. An application-global PostgreSQL advisory lock protects monthly reservations. Unknown usage keeps the full reservation. Rates are configured for GPT-5.4 mini standard input/output ($0.75/$4.50 per million tokens), and the default app allowance is US$5. Use an enforced OpenAI project cap with a buffer below US$10; provider enforcement can be delayed. `store:false` does not guarantee zero retention because abuse monitoring may apply.
