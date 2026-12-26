# Prudelo

Prudelo is a personal finance application that combines income and expense tracking, reviewed Gmail imports, basic obligations, and an AI chat interface. It starts as a locally hosted, single-user application, with data ownership designed for additional users later.

## Project documentation

Read these documents in order before implementing:

1. [Project description, agreed scope, and acceptance criteria](docs/PROJECT.md)
2. [Frontend-to-backend architecture](docs/ARCHITECTURE.md)
3. [Frontend interface and design plan](docs/FRONTEND.md)
4. [Phased implementation and verification plan](docs/IMPLEMENTATION.md)
5. [Implemented manual finance rules and API](docs/MANUAL_FINANCE.md)
6. [Implemented review and obligation rules and API](docs/REVIEW_AND_OBLIGATIONS.md)
7. [Personal release operations, backups, and recovery](docs/OPERATIONS.md)

## Status

Phases 1–3 cover sign-in, manual finance, Review, and obligations. Phase 4 adds selected-label Gmail import and the supplied MariBank and BPI formats. Phase 5 adds opt-in AI extraction and usage controls. Phase 6 adds conversational finance, transaction proposals in Chat, and on-demand weekly budget advice. Phase 7 adds workspace export, deletion, retention controls, and manual encrypted backup and recovery. The owner’s weekly workflow, live Gmail smoke check, OpenAI project spending check, and live extraction benchmark remain pending. Google sign-in must be configured locally before use. Real Google exchange and creation of an authenticated PostgreSQL session were verified on November 22, 2026. Browser-refresh confirmation remains pending.

The product decisions in PROJECT.md were agreed with the owner. Architecture choices are the implementation baseline. Transactions, Accounts, Budget, Review, Obligations, and Gmail import settings are available after setup. Gmail import requires separate authorization and a selected label. Chat and budget advice require AI configuration. Imports and chat proposals enter the same review flow before affecting the ledger.

## Directory structure

```text
apps/
  web/src/
    app/                 # Router and React providers
    components/ui/       # Shared interface primitives
    features/            # Auth, setup, manual finance, review, obligations, budgets
    lib/                 # API client helpers
    styles/              # Calm Ledger tokens and global styles
  api/
    src/
      config/            # Validated backend environment
      db/                # Identity, ledger, review, obligations, budget, audit schema
      lib/               # Logging and infrastructure helpers
      modules/           # Auth, finance, proposals, Gmail, budgets, chat, AI
      jobs/              # Future durable import processing
    drizzle/             # Versioned SQL migrations and metadata
    test/                # PostgreSQL integration/security tests
    drizzle.config.ts
packages/
  contracts/src/         # Shared runtime schemas and TypeScript types
docs/
```

Remaining empty feature/module directories are intentional placeholders, not implemented functionality. Browser tests are in apps/web/e2e.

## Local development

Prerequisites: Node.js 22.12+ on the supported 22.x line (or Node 24+), npm 10+, and Docker Desktop with Linux containers for local PostgreSQL.

```powershell
npm ci
npm run setup:local
docker compose up -d --wait db
npm run db:migrate
npm run dev
```

Open [Prudelo](http://localhost:5173), using localhost consistently rather than mixing it with 127.0.0.1. Login cookies are host-bound. The API health endpoint is [localhost:3001/api/health](http://localhost:3001/api/health); [localhost:3001/api/ready](http://localhost:3001/api/ready) checks database tables and session configuration. Without Google credentials, the login page explains that sign-in is unavailable; there is no development login bypass.

The root dev command builds shared contracts once, then watches contracts, API, and frontend together. All services bind to localhost by default. The setup command creates .env if needed and generates SESSION_SECRET only when absent/blank; existing credentials are preserved. Keep .env private. Sample database credentials are local-only. Once PostgreSQL has initialized its volume, changing a password in .env alone does not update the stored database role.

To start only PostgreSQL for host-based development:

```powershell
docker compose up -d db
```

To run the entire development stack in Docker instead, prepare .env first and apply migrations before using login:

```powershell
npm run setup:local
docker compose up -d --wait db
docker compose build
docker compose run --rm --no-deps api npm run db:migrate
docker compose up api web
```

Do not run the host dev servers and full Docker stack on the same ports simultaneously. Frontend/API source directories are mounted for hot reload. Rebuild Docker after dependency, configuration, or shared-contract changes. Database data persists in a named volume; it is not a backup. Docker images must be downloaded on first use.

## Checks and builds

```powershell
npm run typecheck
npm run lint
npm run format:check
npm run build
npm test
```

Use npm run format to apply formatting. The frontend builds to apps/web/dist and the API builds to apps/api/dist. Build the whole workspace before starting the compiled API with npm run start -w @prudelo/api. In production, Express also serves the compiled frontend. See [Deploy Prudelo on Railway](docs/RAILWAY.md).

The API integration tests need PostgreSQL and a role with CREATEDB. They create a uniquely named disposable prudelo_test_* database, apply real migrations, then remove only that database. They use TEST_DATABASE_URL when provided, otherwise a localhost DATABASE_URL. Google exchange is mocked in tests; no live Google or OpenAI requests occur.

For browser tests, either install Playwright Chromium once:

```powershell
npm exec -w @prudelo/web -- playwright install chromium
npm run test:e2e
```

Or use installed Chrome on Windows:

```powershell
$env:PLAYWRIGHT_CHANNEL = 'chrome'
npm run test:e2e
```

Browser tests start Vite when needed and mock API responses to verify UI behavior. Actual persistence and security are verified separately by PostgreSQL tests. Screenshots and traces are ignored under apps/web/test-results.

## Configure Google login

1. Create/select a Google Cloud project and configure its OAuth consent screen. For a testing app, add your owner account as a test user.
2. Create an OAuth client of type Web application. Register exactly http://localhost:3001/api/auth/google/callback as an authorized redirect URI.
3. In local .env, set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and OWNER_EMAIL. Keep the generated SESSION_SECRET. Do not paste credentials into chat or commit .env.
4. Restart the backend and open http://localhost:5173. Continue with Google using the configured owner account.
5. Complete the chat-home setup card. Enter balances at the beginning of the selected date. Credit/loan amounts are entered as amounts owed and stored as negative liability balances.

Only openid/email/profile are requested in this phase. No Gmail scopes or Google access/refresh tokens are persisted. The first verified permitted identity is bound by its stable Google subject; another subject cannot replace it just by matching the configured email. OWNER_GOOGLE_SUB can optionally pin the allowed subject explicitly.

Google sign-in is implemented, including readable recovery for expired/reused sign-in attempts. Real Google exchange and authenticated session creation were verified before Phase 4; browser-refresh confirmation remains pending. Automated tests alone do not establish that a Cloud OAuth client is configured correctly. If Google shows redirect_uri_mismatch, register the exact GOOGLE_REDIRECT_URI above in the Web application client. After editing .env, restart the backend; dotenv does not hot-reload credentials.

The backend needs outbound HTTPS access to Google's token and signing-key endpoints. When starting Prudelo through Codex, allow network access for npm run dev; a restricted process can serve the local login page and redirect to Google but still fail on the callback's server-side exchange. Running npm run dev in your normal terminal is also supported. Keep TLS verification enabled. A network restriction is an operating-environment issue and is not covered by the mocked Google exchange tests.

References: [Google web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect), and [Express sessions](https://expressjs.com/en/resources/middleware/session/).

## Verify Gmail imports locally

1. Enable the Gmail API in the Google Cloud project and register `http://localhost:3001/api/gmail/callback` on the same OAuth web client. If you set `GOOGLE_GMAIL_REDIRECT_URI`, register that exact URI instead. Run `npm run setup:local` to generate the local token encryption key if needed.
2. Sign in and open [Gmail import settings](http://localhost:5173/gmail). Use **Connect Gmail** or **Reconnect Gmail** if prompted. Create a dedicated Gmail label and apply it to a small set of eligible bank notifications for the smoke check. Select and save that label in Prudelo.
3. Run **Sync emails**. Check the outcomes and compare the pending drafts in [Review](http://localhost:5173/review) against the original notifications. Verify that importing alone leaves account balances and budgets unchanged.
4. Run sync again and confirm that the same emails create no new proposals. Label an eligible, previously received email and verify that the next sync finds it. If the job pauses, use **Resume sync** and check that the same job advances.

Recognized notifications prefill supported PHP amounts and explicit transaction dates. Confirm the ledger account and any unresolved classification in Review. A missing date or a USD-only amount requires manual entry. If two notifications share a bank reference, check both sources before acknowledging the duplicate warning. Messages imported before deterministic parsing keep their existing proposals and review decisions.

## Database tooling

Set `DATABASE_URL` in `.env` before database commands. Apply all checked-in migrations, including the chat and budget advice tables. Existing user categories are backfilled and existing opening balances are preserved.

```powershell
npm run db:generate
npm run db:migrate
```

Use existing migrations on startup; generate a new migration only after an intentional schema change. Do not edit an already applied migration or use a destructive schema reset on personal data.

## AI extraction and spending controls

AI extraction is off by default. Use a dedicated project key. In the OpenAI API Platform, open **Organization settings → Prudelo project → Limits**, set a monthly spend limit such as US$7, and turn on **Enforce a hard limit**. A threshold below the US$10 project budget leaves room for provider enforcement delays. Keep optional provider data sharing off. [Managing projects in the API platform](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform)

Apply the database migrations and set `AI_ENABLED=true` and `OPENAI_API_KEY` in the backend `.env` to enable chat, on-demand budget advice, and extraction fallback for eligible Gmail imports. The default model is `gpt-5.4-mini`. Keep `AI_INPUT_RATE_USD_PER_MILLION` and `AI_OUTPUT_RATE_USD_PER_MILLION` at or above current provider pricing. The standard rates are US$0.75 and US$4.50 per million input and output tokens, respectively. The shared application allowance defaults to US$5 per UTC month. PostgreSQL reserves the estimated maximum cost before each request and holds the reservation when billing is uncertain. [Model pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini)

Gmail extraction sends validated amount, date, and event-type candidates and uses strict structured output with tools disabled. Extracted values are matched against source evidence and stay pending in Review. AI requests use `store:false`, a 12-second timeout, bounded input and output, and zero automatic SDK retries. Provider abuse monitoring may still apply. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)

The Gmail page shows the current month's usage and fallback status. When AI defers an import, finish its draft in Review or use **Retry missing details with AI** on the original import before editing it. To evaluate the model, run the paid benchmark on the included sanitized fixtures after enabling AI and applying migrations. In PowerShell, run these commands.

```powershell
$env:RUN_SANITIZED_AI_BENCHMARK = 'true'
npm run ai:benchmark -w @prudelo/api
Remove-Item Env:RUN_SANITIZED_AI_BENCHMARK
```

### Chat and budget advice

In **Chat**, ask what you spent this week or which payments are coming up. The figures come from your recorded ledger and obligations. Pending proposals stay out of ledger totals. A refund offsets spending, a transfer or repayment principal moves balances, and explicit fees and interest can count toward spending. Upcoming payments appear separately from the weekly spending total.

Ask Chat to record an expense or correct an existing transaction. Supply the account, date, and what the transaction represents. Open the proposal, verify its details, and approve it to update the ledger. You can edit or cancel it before approval, or open it again from **Review**.

On **Budget**, request an explanation of the current week. Check the generated time and request a fresh explanation if the inputs change. Save weekly limit changes with the regular budget form. If AI is unavailable or capped, you can keep using the budget totals, ledger, and manual transaction forms.

Chat sends a bounded portion of recent messages and relevant financial results to OpenAI. Budget advice sends the relevant weekly figures and obligations. Keep credentials and full account numbers out of chat messages. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)

## Dependency notes

Direct dependencies are pinned to exact versions and package-lock.json records the resolved workspace tree. A scoped override replaces the legacy @esbuild-kit/core-utils dependency on esbuild 0.18 with patched esbuild 0.25.12, also used by the installed Drizzle CLI. Both synchronous and asynchronous loader transforms were checked. Reassess this override when upgrading Drizzle; do not remove it without checking the dependency audit.

## Verification

Verified on November 22, 2026:

- TypeScript checks, ESLint, Prettier checks, and frontend/backend builds.
- Owner allowlist, OAuth state/nonce/PKCE, verified email, session rotation/restoration/expiry/logout, CSRF, ownership, atomic setup, local dates, and integer-centavo parsing.
- Browser login/setup/accounts/logout behavior at desktop and mobile widths down to 320px, with mocked API responses.
- PostgreSQL manual-finance reconciliation, principal-versus-spending semantics, linked refunds, idempotency, correction/void behavior, ownership, filtering, opening/date boundaries, weekly limits, and range-error rollback.
- Browser manual transfer/retry/edit/void/category and budget flows, including negative remaining allowance, with mocked API responses. See docs/MANUAL_FINANCE.md for financial conventions.
- Valid dependency tree and zero reported npm audit vulnerabilities after the scoped override.
- PostgreSQL container startup and real migrations from an empty disposable database. Full web/API container images have not been built or run in this phase.

No live Google or OpenAI API calls were made. Phase 2 proceeds under explicit owner authorization while Phase 1's real Google sign-in acceptance check remains deferred; see docs/IMPLEMENTATION.md.

## Core constraints

- React/TypeScript frontend; Express/TypeScript backend; PostgreSQL; Docker.
- Google login; Gmail API; OpenAI SDK/API.
- Personal use initially, PHP only, separate financial accounts.
- Local Docker operation and a US$10 monthly ceiling; target a US$5 application allowance for AI with US$5 contingency.
- AI changes require explicit confirmation. Pending proposals do not affect balances or budgets.
- Deterministic backend calculations; AI interprets and explains.

## Guidance for implementation agents

- Preserve the agreed MVP boundary and document changes to it.
- Follow the phase order and completion criteria in IMPLEMENTATION.md.
- Distinguish confirmed product requirements from proposed implementation/design defaults.
- Never fabricate provider email formats, API credentials, live financial data, or completed verification.
- Keep unresolved imports editable; do not invent missing financial facts.
- Recheck provider documentation, model availability, pricing, and OAuth requirements before integrating live services.
- See [the phase checklist](docs/IMPLEMENTATION.md) for live acceptance checks that remain open.
