# Prudelo: frontend interface plan

This document defines the design process and screen behavior. Product behavior follows [PROJECT.md](PROJECT.md). On November 22, 2026, the owner approved the Calm Ledger chat home mockup and requested application scaffolding. Use that direction for implementation. Secondary screens and detailed review interactions still need design validation.

## Design goal

Make financial facts readable and AI actions reviewable. The owner should immediately understand what is recorded, what is pending, how much remains in the weekly allowance, and what needs attention. Chat is the home screen, with ordinary screens for inspecting and editing records.

Avoid an oversized marketing dashboard, decorative AI branding, and charts that compete with the owner's tasks. Use a small component set consistently across chat and finance screens.

## Proposed visual directions

| Direction                 | Appearance                                                                           | Fit                                          |
| ------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------- |
| Calm ledger — recommended | Warm off-white canvas, deep green accents, fine ledger rules, strong tabular numbers | Calm daily use and clear financial hierarchy |
| Crisp utility             | Cool white/slate, blue accent, compact tables, squared panels                        | Higher-density record review                 |
| Warm journal              | Cream, restrained clay accents, editorial headings, spacious lists                   | More personal and reflective tone            |

Selected direction: Calm ledger. Signature detail: a narrow ruled weekly-allowance strip beside the conversation, echoed in financial totals and confirmation cards. Use brand accents for actions and separate semantic styles for warnings/errors. The alternatives above are retained as historical options, not unresolved choices.

## Proposed design tokens

| Token                 | Initial proposal                                             |
| --------------------- | ------------------------------------------------------------ |
| Canvas / surface      | #F7F8F3 / #FFFFFF                                            |
| Text / secondary text | #17251F / #526259                                            |
| Primary action        | #245C43 with white text                                      |
| Border                | #DCE2D9                                                      |
| Attention / error     | Dark amber / deep red, always with a text label or icon      |
| Typography            | Self-hosted Manrope if available; system sans-serif fallback |
| Numbers               | Tabular numerals; right-align amount columns                 |
| Spacing               | 4, 8, 12, 16, 24, 32, 48px                                   |
| Radius                | 8px controls, 12px panels                                    |
| Motion                | 120-180ms status/focus transitions; reduced-motion support   |

Check contrast on actual text/background combinations before accepting tokens. Light theme first; dark theme is deferred. Keep dependencies small: CSS variables, CSS Modules, and accessible primitives for dialogs/menus are sufficient.

## Navigation and routes

| Route         | Main job                                                     |
| ------------- | ------------------------------------------------------------ |
| /login        | Google sign-in and concise data-use explanation              |
| /chat         | Ask questions, inspect answers, confirm proposed changes     |
| /review       | Review pending imports and chat proposals; bulk approve      |
| /transactions | Search/filter and manually add or correct records            |
| /accounts     | Inspect recorded balances and edit account setup             |
| /obligations  | Inspect due items and link payments                          |
| /budget       | Set the weekly limit and inspect spending/advice             |
| /settings     | Gmail, start date, timezone, AI usage/privacy, export/delete |

Desktop: persistent sidebar with text labels, review count, and settings. Header: current screen, connection/sync status, and Sync emails action. Mobile: Chat, Review, Transactions, and More navigation; More contains accounts, obligations, budget, and settings. Keep all routes directly linkable.

## Chat home layout

```text
+-------------+----------------------------------+--------------------+
| Prudelo     | Chat                  Sync emails| This week          |
|             |                                  | Limit / Spent      |
| Chat        | Welcome or setup card            | Remaining          |
| Review (4)  |                                  |                    |
| Transactions| Conversation                     | Upcoming due       |
| Accounts    | Answer + period + source summary |                    |
| Obligations | Proposed change card             | Review queue       |
| Budget      | [Approve] [Edit] [Cancel]         |                    |
|             |                                  | Last sync status   |
| Settings    | Message input             [Send] |                    |
+-------------+----------------------------------+--------------------+
```

This is a low-fidelity structure, not a finished visual design. The conversation remains dominant. Desktop context rail contains no more than weekly allowance, upcoming obligations, and review/sync summary. On mobile, use compact expandable summaries above the conversation; avoid shrinking the three-column layout.

Initial suggested prompts: spending this week, upcoming payments, and add an expense. Use clearly labeled demo data only in design mocks. Real empty states must not show invented balances or AI-generated greetings presented as financial facts.

## Screen specifications

### Login and first-use setup

- One clear Google sign-in action and an explanation of the personal-use app.
- After login, open /chat with a setup card: start date/timezone, accounts/opening balances, weekly limit, optional Gmail connection.
- Show that opening balances represent the beginning of the chosen date.
- Gmail connection is separate and can be completed later; manual tracking remains available.
- Provide a readable reconnect state when access expires.

### Chat and confirmation cards

- Answers display the relevant date range and distinguish approved records from pending items.
- Show a compact totals panel or transaction list from structured backend results alongside AI explanations.
- A proposal card shows action, account, amount, category, date, source, and missing fields.
- Corrections show before/after values. Transfers show source and destination; liability settlements state their classification.
- Buttons: Approve, Edit, Cancel. After confirmation, show the final status and a link to the record.
- Disable approval during submission and handle stale versions with a refresh/review message.
- Keep typed input on recoverable failure. Handle unavailable AI with a link to manual entry.
- Streaming is optional; a clear loading state is sufficient initially.

### Review queue

- Desktop table: selection, provider/source, event type, account, amount, effective/due date, warning/status.
- Detail drawer: proposed fields, sanitized source excerpt, missing information, duplicate/transfer candidates, and edit controls.
- Mobile: readable cards opening the same detail editor, with selection mode for bulk review.
- Bulk approval has a sticky selected-count bar. Distinguish selecting this page from all results; default to explicit visible selection.
- Invalid rows cannot be approved. Uncertain warnings need deliberate review; do not silently resolve them during bulk approval.
- Show per-item outcomes for mixed bulk results. Preserve unresolved items and scroll position.
- Rejected and approved tabs/history make processing understandable without cluttering the pending list.

### Transactions and accounts

- Transactions: date/account/type/category filters, amount search where useful, add action, detail editor, and source links.
- Account screen: name, type, recorded balance, opening boundary, last related import information, and transaction shortcut.
- Add/edit form changes fields by type; transfer requires two accounts and clearly separates any fee.
- Format PHP amounts consistently using locale-aware formatting. Do not rely on red/green alone for direction.
- Warn before changing an opening balance or import boundary because derived totals can change.
- Show recorded totals and explain incomplete data; never label them as bank-verified balances.

### Obligations

- Group upcoming, overdue, and paid items. Show provider, due date, total due, paid, and remaining.
- Add/edit uses a compact form. Link payment opens an existing-approved-transaction picker.
- Clearly distinguish marking a link from creating a new payment transaction.
- Partial payments update remaining due; an overdue status must not imply an extra fee.
- A reminder proposal should be labeled Obligation, not Expense.

### Weekly budget

- Display limit, approved net spending, and remaining allowance for an explicit date range.
- A simple progress bar and category list are sufficient; no chart library is required initially.
- Show overspending as a negative amount with a readable status, not a clipped zero.
- Upcoming obligations appear separately from spending and link to their details.
- Generate advice only on explicit request; show generated time and stale state after relevant changes.
- Editing the weekly limit is a normal form save; AI suggestions do not update it automatically.

### Settings

- Gmail: connection, selected label, start date, reconnect/disconnect, last sync result.
- AI: usage versus application allowance, capped/unavailable state, data-use explanation.
- Preferences: timezone, weekly limit defaults, available account settings.
- Data: export, delete chat history, delete app data with deliberate confirmation.
- Keep raw token totals, request IDs, and parser diagnostics in an optional diagnostics area rather than primary product flows.

## Shared interaction and state requirements

| State                 | Required behavior                                                         |
| --------------------- | ------------------------------------------------------------------------- |
| Loading               | Stable placeholders; avoid implying zero balance before loading completes |
| Empty                 | Explain the next useful action, such as add account or import emails      |
| Sync running          | Count/progress and a navigable job summary; prevent duplicate active jobs |
| Partial sync failure  | Show successes and failures separately, with bounded explicit retry       |
| Missing Gmail label   | Explain how to create/select it and retry                                 |
| Gmail expired         | Reconnect action; existing records remain accessible                      |
| AI allowance reached  | Explain AI is paused; manual workflows remain usable                      |
| Invalid extraction    | Highlight missing/contradictory fields; preserve editable source context  |
| Duplicate candidate   | Show the possible existing record and require a classification decision   |
| Confirmation conflict | Refresh the latest proposal and require review before approval            |
| Network error         | Preserve edits and offer retry without duplicate posting                  |
| Uncertain answer      | Explain missing data instead of inventing an amount                       |

Use explicit labels such as Pending review, Approved, Rejected, Deferred, and Needs information. Keep transaction status separate from payment/obligation status. Announce asynchronous outcomes accessibly without moving focus unexpectedly.

## Components to design first

AppShell, Sidebar/MobileNavigation, PageHeader, MoneyAmount, StatusBadge, EmptyState, ErrorState, AccountPicker, TransactionForm, ProposalCard, ProposalEditor, ReviewSelectionBar, BudgetSummary, ObligationRow, SyncStatus, ChatComposer, and ConfirmationDialog.

Use the same money formatting, form fields, proposal editor, and status vocabulary across screens. Avoid a custom component framework or global state library until actual shared state requires one. TanStack Query owns server state; local component/form state owns drafts.

## Responsive and accessibility requirements

- Design reference widths: 1440px desktop, 768px tablet, 390px mobile; verify down to 320px.
- Sidebar collapses on smaller screens; context rail becomes stacked/expandable content.
- Tables may use a labeled horizontal region or card view; primary actions and amounts stay discoverable.
- Keyboard-accessible navigation, dialogs, selection, forms, and confirmation flows.
- Visible focus, semantic headings/landmarks, labeled fields, textual errors, and no color-only statuses.
- Target WCAG AA contrast and approximately 44px touch targets.
- Respect reduced motion, browser zoom, and mobile keyboards; the composer must not hide navigation or content.
- Test screen-reader status announcements for sync and approval results.

## Design execution plan

1. Review these screen requirements and choose one visual direction with the owner.
2. Produce low-fidelity desktop/mobile wireframes for chat, onboarding, and review first.
3. Walk through four tasks: add an expense, approve an email import, pair a transfer, inspect weekly allowance and due payments.
4. Resolve navigation, confirmation, and missing-data problems before styling secondary screens.
5. Create one high-fidelity chat screen and one review screen with proposed tokens; confirm the direction.
6. Define reusable components and their empty/loading/error/disabled states.
7. Implement the frontend in the financial phase order using clearly labeled fixtures until APIs are available.
8. Connect real endpoints and verify responsive, accessibility, and failure states.

Design deliverables should include wireframes, approved tokens, key screen mocks, a component/state inventory, and a short review record. The Calm Ledger chat home has been approved. Phase 1 implements its shell, login, setup card, and session settings. Phase 2 adds manual transaction forms, corrected/voided history, computed account balances and opening edits, categories, weekly budget screens, and the live remaining-allowance rail. Phase 3 adds Review and Obligations under the owner's implementation authorization, using the same approved tokens. Review uses selectable rows that become cards on mobile, inline details/source text, reusable proposal editors, duplicate acknowledgement, and persistent per-item bulk outcomes. Obligations shows due/paid/remaining amounts, partial payment links, and explicit unlink/cancel confirmations. The context rail shows outstanding and overdue obligations. These interfaces were checked down to 320px and browser fixtures cover their approval and allocation flows. Phase 4 connects the Gmail action to manual sync.

Phase 6 activates the composer after setup and displays recorded financial figures alongside each answer. Chat uses the Review editor for transaction proposals and corrections. A failed send keeps the draft available for retry. Budget shows outstanding obligations separately and marks saved AI observations stale when their inputs change.
