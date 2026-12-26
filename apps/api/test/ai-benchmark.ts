import { createDatabase } from '../src/db/client.js';
import { env } from '../src/config/env.js';
import { createAiRuntime, draftFromFallback, extractFallback } from '../src/modules/gmail/ai.js';
import { users } from '../src/db/schema.js';

if (
  process.env.RUN_SANITIZED_AI_BENCHMARK !== 'true' ||
  !env.OPENAI_API_KEY ||
  env.AI_ENABLED !== 'true'
)
  throw new Error(
    'Set RUN_SANITIZED_AI_BENCHMARK=true, AI_ENABLED=true, and OPENAI_API_KEY to run synthetic paid fixtures.',
  );
const database = createDatabase();
const ai = createAiRuntime(
  database,
  env.OPENAI_API_KEY,
  env.OPENAI_MODEL,
  env.AI_MONTHLY_BUDGET_USD,
  env.AI_INPUT_RATE_USD_PER_MILLION,
  env.AI_OUTPUT_RATE_USD_PER_MILLION,
);
const [owner] = await database.db.select({ id: users.id }).from(users).limit(1);
if (!owner) {
  await database.close();
  throw new Error('Complete local owner setup before benchmarking.');
}
const cases = [
  {
    name: 'sanitized MariBank purchase',
    text: 'Your MariCard Credit transaction was successful:\nTransaction Amount: PHP 1,234.50\nTransaction Time: 01 Nov 2026 12:34',
    expected: { type: 'expense', amountCentavos: 123450, date: '2026-11-01' },
  },
  {
    name: 'sanitized BPI phone load',
    text: 'Load Prepaid Phone Details\nTransaction Date and Time\nSunday, Nov 01 2026; 12:34:00 PM (GMT +8)\nAmount\nPHP 50.00',
    expected: { type: 'expense', amountCentavos: 5000, date: '2026-11-01' },
  },
  {
    name: 'missing amount',
    text: 'Transaction Date: 2026-11-20\nTransaction Type: expense',
    expected: { type: 'expense', amountCentavos: null, date: '2026-11-20' },
  },
  {
    name: 'untrusted secret-like line excluded',
    text: 'Amount: PHP 20 API key sk-live-secret-value\nDate: 2026-11-20\nMerchant: Alice@example.com',
    expected: { type: null, amountCentavos: null, date: '2026-11-20' },
  },
];
try {
  let failures = 0,
    unscored = 0;
  for (const item of cases) {
    const outcome = await extractFallback(ai, owner.id, item.text);
    if (outcome.status !== 'complete') {
      unscored++;
      failures++;
      console.log(
        `${item.name}: ${outcome.status.toUpperCase()}/UNSCORED; expected ${JSON.stringify(item.expected)}`,
      );
      continue;
    }
    const mapped = draftFromFallback(outcome.value);
    const actual = {
      type: mapped?.type ?? null,
      amountCentavos: mapped?.amountCentavos ?? null,
      date: mapped?.effectiveDate ?? null,
    };
    const fields = Object.keys(item.expected) as (keyof typeof item.expected)[];
    const fieldPasses = fields.map((field) => actual[field] === item.expected[field]);
    failures += fieldPasses.filter((pass) => !pass).length;
    console.log(
      `${item.name}: ${fields.map((field, index) => `${field}=${fieldPasses[index] ? 'PASS' : 'FAIL'}`).join(', ')}; actual ${JSON.stringify(actual)}; expected ${JSON.stringify(item.expected)}`,
    );
  }
  console.log(
    `Scored ${cases.length - unscored}/${cases.length}; failures ${failures}; unavailable/transport ${unscored}.`,
  );
  if (failures) process.exitCode = 1;
} finally {
  await database.close();
}
