# Prudelo: project description and MVP scope

Planning baseline: November 22, 2026. Owner timezone: Asia/Manila.

## Product description

Prudelo helps its owner understand income, spending, balances, and upcoming payments through conventional finance screens and a conversational AI home screen. It imports selected financial notification emails, proposes structured records, and requires review before those records affect financial totals.

The MVP serves one person locally. It should provide useful financial tracking even when Gmail or OpenAI is unavailable. User ownership must be present from the start so a later multi-user version does not require redesigning record ownership.

## Goals

- Track income, expenses, and transfers across separate accounts.
- Reduce manual entry by extracting transactions and obligations from selected emails.
- Ask spending questions and propose financial changes through chat.
- Track basic upcoming obligations and their payments.
- Track a user-defined weekly spending limit and explain possible adjustments.
- Remain maintainable by one developer and affordable within a US$10 monthly ceiling.

## Confirmed product decisions

| Area              | Agreed behavior                                                                       |
| ----------------- | ------------------------------------------------------------------------------------- |
| Audience          | Personal use initially; support additional users later through explicit ownership     |
| Runtime           | Start locally with Docker                                                             |
| Spending ceiling  | US$10/month combined service budget                                                   |
| Authentication    | Google account login                                                                  |
| Home              | AI chat is the first screen after login                                               |
| Chat              | Answer questions and propose changes; approve changes before saving financial records |
| Gmail selection   | Dedicated `Prudelo` label populated by owner-controlled Gmail filters                 |
| Sync              | User clicks Sync emails; no automatic synchronization in the MVP                      |
| Import review     | Edit, approve, reject, and bulk-approve proposals                                     |
| Financial effects | Only approved imports affect balances and budgets                                     |
| Accounts          | Separate accounts, including banks, wallets, and cash                                 |
| Currency          | PHP only                                                                              |
| Opening balances  | Enter manually as of the selected import start date                                   |
| Transfers         | Transfers between owned accounts are neither income nor expenses                      |
| Start date        | User chooses; default is the beginning of the current month in their timezone         |
| Obligations       | Provider, amount due, due date, payment status, manual corrections, linked payments   |
| Weekly budget     | User-defined weekly spending limit, remaining allowance, AI suggestions               |
| AI sharing        | Relevant email text and financial summaries may be sent to OpenAI                     |
| Data minimization | Remove unnecessary content, mask account numbers where practical, exclude credentials |

## MVP capabilities and acceptance criteria

### Identity and setup

- Sign in using Google; bind identity to Google's stable subject identifier rather than email alone.
- After sign-in, show the chat screen. First-use setup is presented there before personalized answers are available.
- Collect accounts, opening balances, import start date, and weekly limit.
- Connect Gmail separately from signing in. Show connection and reconnection status.
- A signed-in owner can access only their own records.

### Accounts and financial records

- Create and edit accounts and manually record income, expenses, transfers, refunds, and financing events.
- Review transaction history by date, account, category, and type.
- Derive balances from opening balances and approved account movements.
- Display that balances are recorded balances, dependent on complete data, rather than a live bank feed.
- Use liability accounts when tracking loan or credit principal is needed; basic obligations alone are not an amortization engine.
- Keep corrections auditable and recalculate affected summaries.

### Gmail imports

- Retrieve emails carrying the selected label from the chosen start date onward.
- Support financial emails from BPI, Maya, GCash, MariBank, and Atome as formats are validated against actual examples.
- Do not assume every provider or transaction generates an email.
- Display per-message processing outcomes and resumable sync progress.
- Repeated sync must not create repeated proposals for the same Gmail message.
- Distinct notifications for the same event must be flagged or linked rather than silently posted twice.
- Use known parsers first and AI fallback where useful; unresolved fields remain editable.
- Keep rejected imports rejected unless the owner explicitly reopens them.
- Attachment-only, encrypted, unsupported, and incomplete messages may require manual entry.

### Review queue and confirmation

- Imported records and chat-generated changes enter one shared proposal system.
- Show source, proposed type, account, amount, dates, missing information, and duplicate warnings.
- Allow editing, approval, rejection, and explicit selection for bulk approval.
- Block approval of invalid proposals. Warn about uncertain duplicates and classifications.
- Approve the exact version shown to the owner; prevent duplicate posting on retries or double clicks.
- A proposal can contain related changes, such as a payment and an obligation link, committed atomically.
- Store proposal metadata before confirmation, but do not change financial records until confirmation.

### Chat

- Answer questions about approved spending, balances, transactions, weekly allowance, and upcoming obligations.
- Propose new transactions and corrections to existing records with explicit confirmation cards.
- Ask for missing account, date, or classification information rather than making material assumptions silently.
- Obtain numbers through constrained backend tools; do not let the model calculate authoritative balances or execute arbitrary SQL.
- Keep chat history bounded when constructing prompts.

### Basic obligations

- Track provider, amount due, due date, payment status, and linked approved payments.
- Handle partial payments and calculate paid/remaining amounts from links.
- Suggest matches between payment emails and obligations; confirm ambiguous matches.
- Overdue is derived from local date and remaining amount; a reminder is not a completed payment.
- No interest schedules, automatic installment generation, or automatic bank reconciliation.

### Weekly budget

- Owner sets a weekly limit; show approved spending and remaining allowance.
- Display upcoming obligations separately and use them to inform suggestions.
- AI explains adjustments; it does not silently change the limit.
- Transfers and loan proceeds must not inflate income or spending.
- Do not count a credit purchase and its principal repayment as two expenses.
- Pending proposals are visible as pending and excluded from financial calculations.

## Financial semantics

| Event                               | Treatment                                                     |
| ----------------------------------- | ------------------------------------------------------------- |
| Salary                              | Income                                                        |
| Purchase from cash, bank, or wallet | Expense                                                       |
| Owned-account transfer              | Two account movements; neither income nor expense             |
| Loan proceeds                       | Financing; not income                                         |
| Loan principal repayment            | Financing; not a new expense                                  |
| Explicit interest or fee            | Expense                                                       |
| Credit purchase                     | Expense with a liability movement                             |
| Credit repayment                    | Asset-to-liability transfer; not another purchase expense     |
| Refund                              | Linked reduction of spending when possible; not salary/income |
| Reminder or statement due notice    | Obligation; no immediate financial posting                    |

Unknown principal/interest splits or unclear purchase-versus-payment events require review. Opening balances represent the beginning of the chosen date; import actual events on or after that boundary. An email received later about an older event must not silently alter the opening-balance period.

The backend must distinguish spending from cash outflow. Debt repayments may reduce cash without being a new expense. Upcoming amounts should not be subtracted twice from the weekly limit.

## Out of scope

- Public signup, subscriptions, teams, or shared household accounts.
- Multi-currency, exchange rates, or tax/accounting compliance features.
- Direct bank APIs, SMS/device notification ingestion, or payment execution.
- Automatic Gmail watchers, push notifications, or scheduled budget generation.
- Guaranteed reconciliation with bank balances.
- Interest calculation, amortization, and generated installment schedules.
- OCR, receipt scanning, password-protected statement parsing, and attachment extraction.
- Autonomous financial changes, arbitrary AI database access, or investment advice.
- Native mobile applications, voice chat, vector databases, or custom model training.

## Budget and data constraints

- Local hosting uses existing hardware; electricity, internet, and hardware purchases are outside the service estimate.
- Recommended AI application allowance: US$5/month; remaining US$5 is contingency, not an invitation to spend it automatically.
- Stop AI work at the allowance; keep manual entry and deterministic finance screens usable.
- Credentials remain in the backend and never enter prompts or client bundles.
- Store minimal email metadata and extracted records; avoid permanently retaining complete raw mailboxes.
- Provide disconnect, export, and deletion controls. Explain external processing before enabling it.
- Moving to public Gmail access is a separate project milestone with verification and cost review.

## Proposed defaults to validate during implementation

These are recommendations, not additional owner-approved product decisions:

- Monday-Sunday weeks, timezone Asia/Manila, configurable later.
- Light theme first; the Calm Ledger chat direction was approved on November 22, 2026. See FRONTEND.md for remaining screen design work.
- Conservative limits on sync batch size, chat length, retries, and output tokens.
- Minimized local chat retention; final retention duration remains to be selected.
- Start with one provider's real sanitized fixtures and add formats incrementally.

## MVP release definition

The owner can sign in, set up accounts, record transactions, import selected emails, review proposals, track obligations, ask chat questions, and inspect the weekly allowance. Financial invariants, approval safety, restore procedures, and the AI spending gate must be verified before relying on it for daily use.
