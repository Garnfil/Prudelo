import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { defineConfig } from 'drizzle-kit';

config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

if (!process.env.DATABASE_URL)
  throw new Error('Set DATABASE_URL before running database commands.');

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url: process.env.DATABASE_URL },
});
