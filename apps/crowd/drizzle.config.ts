import { defineConfig } from 'drizzle-kit';

// Only generates SQL migrations; Wrangler applies them to D1 (pnpm db:migrate[:local]).
export default defineConfig({
  dialect: 'sqlite',
  schema: './app/db/schema.ts',
  out: './drizzle',
});
