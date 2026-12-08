import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/*
 * D1 schema. Change it here, then `pnpm db:generate` writes a new SQL migration in ./drizzle.
 * user/session/account/verification are Better Auth's tables (its field names); the rest is the crowd.
 */

const ts = (name: string) => integer(name, { mode: 'timestamp_ms' });

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
  /** Name shown next to their contributions; null = anonymous. */
  creditName: text('credit_name'),
  /** When they accepted the contribution terms (needed before recording or suggesting). */
  termsAt: ts('terms_at'),
  banned: integer('banned', { mode: 'boolean' }).notNull().default(false),
});

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: ts('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [index('session_user_idx').on(t.userId)],
);

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: ts('access_token_expires_at'),
    refreshTokenExpiresAt: ts('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('account_user_idx').on(t.userId)],
);

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
);

/* --------------------------------------------------------------------- crowd */

export const projects = sqliteTable('projects', {
  slug: text('slug').primaryKey(),
  title: text('title').notNull(),
  description: text('description'),
  sourceLang: text('source_lang'),
  lang: text('lang').notNull(),
  approvalsNeeded: integer('approvals_needed').notNull().default(3),
  open: integer('open', { mode: 'boolean' }).notNull().default(true),
  itemCount: integer('item_count').notNull().default(0),
  verifiedCount: integer('verified_count').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const items = sqliteTable(
  'items',
  {
    id: text('id').primaryKey(),
    projectSlug: text('project_slug')
      .notNull()
      .references(() => projects.slug, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    sort: integer('sort').notNull().default(0),
    sourceText: text('source_text'),
    note: text('note'),
    durationMs: integer('duration_ms'),
    /** open | verified | disputed (crowd-protocol itemStatus). */
    status: text('status').notNull().default('open'),
    /** Votes cast on its listed candidates; quieter items are shown first. */
    votes: integer('votes').notNull().default(0),
    removed: integer('removed', { mode: 'boolean' }).notNull().default(false),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [uniqueIndex('items_project_key').on(t.projectSlug, t.key), index('items_queue').on(t.projectSlug, t.status)],
);

export const candidates = sqliteTable(
  'candidates',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    /** text | audio */
    kind: text('kind').notNull(),
    /** ai | volunteer */
    origin: text('origin').notNull(),
    text: text('text'),
    /** R2 key: ai/<sha>.mp3 or rec/<id>.<ext> */
    audioKey: text('audio_key'),
    audioMime: text('audio_mime'),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    /** AI versions replaced by a newer publish are kept for history but no longer listed. */
    current: integer('current', { mode: 'boolean' }).notNull().default(true),
    /** Hidden by a moderator, or AI audio still waiting for its upload. */
    hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
    up: integer('up').notNull().default(0),
    down: integer('down').notNull().default(0),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('candidates_item').on(t.itemId), index('candidates_user').on(t.userId)],
);

export const votes = sqliteTable(
  'votes',
  {
    candidateId: text('candidate_id')
      .notNull()
      .references(() => candidates.id, { onDelete: 'cascade' }),
    /** u:<user id> or a:<anonymous voter id> */
    voter: text('voter').notNull(),
    value: integer('value').notNull(),
    /** Why a down vote (REASONS in crowd-protocol.ts); null for up votes or when not given. */
    reason: text('reason'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.candidateId, t.voter] }), index('votes_voter').on(t.voter, t.createdAt)],
);

/** AI audio already uploaded to R2 (ai/<sha>.mp3), so a publish only uploads what is new. */
export const aiAudio = sqliteTable('ai_audio', {
  sha: text('sha').primaryKey(),
  size: integer('size').notNull(),
  createdAt: integer('created_at').notNull(),
});

/** Volunteers discussing a line (dialect, context, doubts). Signed-in only; moderated like contributions. */
export const comments = sqliteTable(
  'comments',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('comments_item').on(t.itemId, t.createdAt), index('comments_user').on(t.userId)],
);
