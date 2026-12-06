import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import { CHANNELS, FORMATS, STATUSES } from '../lib/content'
import type { AssetAttribution } from '../lib/content-assets'
import { FEATURE_FLAG_STATES } from '../lib/feature-flags'
import { DESIGN_AUTHOR_KINDS } from '../lib/content-designs'
import { APPROVAL_STATUSES, REVIEW_ENTRY_KINDS } from '../lib/content-review'
import { PHOTO_EDIT_AUTHOR_KINDS } from '../lib/content-photo-edits'
import {
  SOCIAL_CHANNELS,
  SOCIAL_CONNECTION_STATUSES,
  SOCIAL_PROVIDERS,
  SOCIAL_PUBLISH_STATUSES,
  SOCIAL_PUBLISH_TRIGGERS,
} from '../lib/social'
import type {
  SocialConnectionMeta,
  SocialPublishOptions,
  SocialPublishProviderState,
} from '../lib/social'
import { organization, user } from './auth-schema'

// SQLite has no enums: the columns are text, typed by `enum` in TypeScript and
// guarded by a CHECK constraint built from the same lists. DDL cannot take bound
// parameters, so the values are written as literals; they are our own constants.
function oneOf(column: SQLiteColumn, values: ReadonlyArray<string>) {
  const literals = values.map((value) => `'${value}'`).join(', ')
  return sql`${column} IN (${sql.raw(literals)})`
}

/** A UTC instant in milliseconds, as a `Date`; defaults to the insert time. */
const instant = (name: string) => integer(name, { mode: 'timestamp_ms' })
const now = sql`(cast(unixepoch('subsecond') * 1000 as integer))`

export const contentItem = sqliteTable(
  'content_item',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    // The workspace (Better Auth organization) the item belongs to. Every
    // query in content.server.ts is scoped by it. Workspace deletion is
    // disabled, so `restrict` never blocks a normal flow.
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    channel: text('channel', { enum: CHANNELS }).notNull(),
    format: text('format', { enum: FORMATS }).notNull(),
    status: text('status', { enum: STATUSES }).notNull().default('idea'),
    scheduledAt: instant('scheduled_at'),
    publishedAt: instant('published_at'),
    publishedUrl: text('published_url'),
    notes: text('notes').notNull().default(''),
    assetLinks: text('asset_links', { mode: 'json' })
      .$type<Array<string>>()
      .notNull()
      .default([]),
    assigneeId: text('assignee_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdById: text('created_by_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: instant('created_at').notNull().default(now),
    updatedAt: instant('updated_at')
      .notNull()
      .default(now)
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('content_item_organization_id_idx').on(table.organizationId),
    index('content_item_scheduled_at_idx').on(table.scheduledAt),
    index('content_item_status_idx').on(table.status),
    index('content_item_assignee_id_idx').on(table.assigneeId),
    // Backstops for the rules in src/lib/content.ts (the server checks first
    // and returns a friendly message).
    check('content_item_channel_valid', oneOf(table.channel, CHANNELS)),
    check('content_item_format_valid', oneOf(table.format, FORMATS)),
    check('content_item_status_valid', oneOf(table.status, STATUSES)),
    check(
      'content_item_scheduled_has_date',
      sql`${table.status} <> 'scheduled' OR ${table.scheduledAt} IS NOT NULL`,
    ),
    check(
      'content_item_published_has_date',
      sql`${table.status} <> 'published' OR ${table.publishedAt} IS NOT NULL`,
    ),
  ],
)

/**
 * A file uploaded to a content item. The bytes are in the R2 bucket under
 * `content/<contentItemId>/<id>` (see `src/lib/content-assets.server.ts`).
 */
export const contentAsset = sqliteTable(
  'content_asset',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    contentItemId: text('content_item_id')
      .notNull()
      .references(() => contentItem.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    // Credit and origin of a file Zora fetched from a provider (a stock photo,
    // a generated image); null for files people uploaded.
    attribution: text('attribution', { mode: 'json' }).$type<AssetAttribution>(),
    createdById: text('created_by_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: instant('created_at').notNull().default(now),
  },
  (table) => [index('content_asset_content_item_id_idx').on(table.contentItemId)],
)

/**
 * An editable design (a Zora Studio document) of a content item. Each save
 * is an immutable row in `content_design_version`; `currentVersionId` names
 * the latest one (null until the first save). Every write moves `updatedAt`
 * strictly forward, which is what concurrent saves are checked against (see
 * `src/lib/content-designs.server.ts`).
 */
export const contentDesign = sqliteTable(
  'content_design',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    contentItemId: text('content_item_id')
      .notNull()
      .references(() => contentItem.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    widthPx: integer('width_px').notNull(),
    heightPx: integer('height_px').notNull(),
    preset: text('preset'),
    // No foreign key: the version row references the design, and the two are
    // written together in one batch (a cycle of foreign keys would not help).
    currentVersionId: text('current_version_id'),
    createdById: text('created_by_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: instant('created_at').notNull().default(now),
    updatedAt: instant('updated_at').notNull().default(now),
  },
  (table) => [
    index('content_design_content_item_id_idx').on(table.contentItemId),
    check(
      'content_design_size_valid',
      sql`${table.widthPx} BETWEEN 1 AND 16384 AND ${table.heightPx} BETWEEN 1 AND 16384`,
    ),
    check('content_design_name_valid', sql`length(${table.name}) BETWEEN 1 AND 200`),
  ],
)

/**
 * One saved state of a design. The bytes are in the R2 bucket under
 * `designs/<designId>/<id>/source.vectorcraft` and `.../preview.png`.
 */
export const contentDesignVersion = sqliteTable(
  'content_design_version',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    designId: text('design_id')
      .notNull()
      .references(() => contentDesign.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    authorKind: text('author_kind', { enum: DESIGN_AUTHOR_KINDS }).notNull(),
    createdById: text('created_by_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    sourceSize: integer('source_size').notNull(),
    previewSize: integer('preview_size').notNull(),
    createdAt: instant('created_at').notNull().default(now),
  },
  (table) => [
    uniqueIndex('content_design_version_design_number_idx').on(
      table.designId,
      table.number,
    ),
    check(
      'content_design_version_author_kind_valid',
      oneOf(table.authorKind, DESIGN_AUTHOR_KINDS),
    ),
    check('content_design_version_number_valid', sql`${table.number} >= 1`),
    check(
      'content_design_version_sizes_valid',
      sql`${table.sourceSize} > 0 AND ${table.previewSize} > 0`,
    ),
  ],
)

/**
 * A LightCraft photo edit of a content item: develop settings applied to an
 * original photo. The edit owns a copy of the original in R2
 * (`photo-edits/<id>/original.<ext>`, `originalKey`), also when it came from
 * an image of the item's media (`sourceAssetId`, provenance only). Each save
 * is an immutable row in `content_photo_edit_version`; `currentVersionId`
 * names the latest one (null until the first save). Every write moves
 * `updatedAt` strictly forward (see `src/lib/content-photo-edits.server.ts`).
 */
export const contentPhotoEdit = sqliteTable(
  'content_photo_edit',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    contentItemId: text('content_item_id')
      .notNull()
      .references(() => contentItem.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // Provenance only: the edit keeps working when that media is deleted.
    sourceAssetId: text('source_asset_id').references(() => contentAsset.id, {
      onDelete: 'set null',
    }),
    originalKey: text('original_key').notNull(),
    originalName: text('original_name').notNull(),
    originalSize: integer('original_size').notNull(),
    // No foreign key, as for designs: the version row references the edit and
    // the two are written together in one batch.
    currentVersionId: text('current_version_id'),
    createdById: text('created_by_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: instant('created_at').notNull().default(now),
    updatedAt: instant('updated_at').notNull().default(now),
  },
  (table) => [
    index('content_photo_edit_content_item_id_idx').on(table.contentItemId),
    index('content_photo_edit_source_asset_id_idx').on(table.sourceAssetId),
    check('content_photo_edit_name_valid', sql`length(${table.name}) BETWEEN 1 AND 200`),
    check('content_photo_edit_original_size_valid', sql`${table.originalSize} > 0`),
  ],
)

/**
 * One saved state of a photo edit. The bytes are in the R2 bucket under
 * `photo-edits/<editId>/<id>/settings.json` and `.../preview.jpg`.
 */
export const contentPhotoEditVersion = sqliteTable(
  'content_photo_edit_version',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    editId: text('edit_id')
      .notNull()
      .references(() => contentPhotoEdit.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    authorKind: text('author_kind', { enum: PHOTO_EDIT_AUTHOR_KINDS }).notNull(),
    createdById: text('created_by_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    settingsSize: integer('settings_size').notNull(),
    previewSize: integer('preview_size').notNull(),
    createdAt: instant('created_at').notNull().default(now),
  },
  (table) => [
    uniqueIndex('content_photo_edit_version_edit_number_idx').on(table.editId, table.number),
    check(
      'content_photo_edit_version_author_kind_valid',
      oneOf(table.authorKind, PHOTO_EDIT_AUTHOR_KINDS),
    ),
    check('content_photo_edit_version_number_valid', sql`${table.number} >= 1`),
    check(
      'content_photo_edit_version_sizes_valid',
      sql`${table.settingsSize} > 0 AND ${table.previewSize} > 0`,
    ),
  ],
)

/**
 * A workspace's connected social media account (at most one per channel per
 * workspace). Holds only metadata and references to the upstream connection
 * (e.g. treg secret id and tool name) — OAuth tokens never land in Zora's DB.
 */
export const socialConnection = sqliteTable(
  'social_connection',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    channel: text('channel', { enum: SOCIAL_CHANNELS }).notNull(),
    provider: text('provider', { enum: SOCIAL_PROVIDERS }).notNull().default('treg'),
    externalSecretId: integer('external_secret_id'),
    externalToolName: text('external_tool_name').notNull(),
    status: text('status', { enum: SOCIAL_CONNECTION_STATUSES })
      .notNull()
      .default('pending'),
    pendingState: text('pending_state'),
    accountId: text('account_id'),
    accountName: text('account_name'),
    accountMeta: text('account_meta', { mode: 'json' })
      .$type<SocialConnectionMeta>()
      .notNull()
      .default({}),
    connectedById: text('connected_by_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    createdAt: instant('created_at').notNull().default(now),
    updatedAt: instant('updated_at').notNull().default(now),
  },
  (table) => [
    uniqueIndex('social_connection_org_channel_idx').on(
      table.organizationId,
      table.channel,
    ),
    index('social_connection_status_idx').on(table.status),
    check('social_connection_channel_valid', oneOf(table.channel, SOCIAL_CHANNELS)),
    check('social_connection_provider_valid', oneOf(table.provider, SOCIAL_PROVIDERS)),
    check(
      'social_connection_status_valid',
      oneOf(table.status, SOCIAL_CONNECTION_STATUSES),
    ),
  ],
)

/**
 * Encrypted OAuth credentials for first-party (`provider = 'native'`) social
 * connections (e.g. Meta Instagram API with Instagram Login). Stored in its
 * own table so connection rows can be selected and serialized without ever
 * touching token ciphertext.
 */
export const socialOauthToken = sqliteTable('social_oauth_token', {
  connectionId: text('connection_id')
    .primaryKey()
    .references(() => socialConnection.id, { onDelete: 'cascade' }),
  accessTokenEncrypted: text('access_token_encrypted').notNull(),
  expiresAt: instant('expires_at'),
  scopes: text('scopes', { mode: 'json' }).$type<Array<string>>().notNull().default([]),
  updatedAt: instant('updated_at').notNull().default(now),
})

/**
 * Optional workspace-level BYOK API credentials (e.g. a workspace's own
 * Zernio API key), encrypted with AES-256-GCM. When present, overrides the
 * platform-wide secret for that workspace.
 */
export const workspaceSocialCredential = sqliteTable(
  'workspace_social_credential',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    provider: text('provider', { enum: ['zernio'] }).notNull(),
    apiKeyEncrypted: text('api_key_encrypted').notNull(),
    keyHint: text('key_hint').notNull(),
    updatedById: text('updated_by_id').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: instant('updated_at').notNull().default(now),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.provider] })],
)

/**
 * One publication attempt for a content item (manual, scheduled by the Cron
 * Trigger, or triggered via MCP). Long-running video publishes persist their
 * remote handle in `providerState` with `status = 'processing'` and finish on
 * a subsequent poll or Cron tick.
 */
export const socialPublishJob = sqliteTable(
  'social_publish_job',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    contentItemId: text('content_item_id')
      .notNull()
      .references(() => contentItem.id, { onDelete: 'cascade' }),
    connectionId: text('connection_id').references(() => socialConnection.id, {
      onDelete: 'set null',
    }),
    channel: text('channel', { enum: SOCIAL_CHANNELS }).notNull(),
    trigger: text('trigger', { enum: SOCIAL_PUBLISH_TRIGGERS }).notNull(),
    triggeredById: text('triggered_by_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    // Unique claim key for scheduled runs (`<itemId>:<scheduledAtMs>`),
    // preventing two overlapping Cron ticks from double-posting.
    scheduleKey: text('schedule_key'),
    status: text('status', { enum: SOCIAL_PUBLISH_STATUSES })
      .notNull()
      .default('pending'),
    stage: text('stage').notNull().default('preparing'),
    options: text('options', { mode: 'json' })
      .$type<SocialPublishOptions>()
      .notNull()
      .default({}),
    providerState: text('provider_state', { mode: 'json' })
      .$type<SocialPublishProviderState>()
      .notNull()
      .default({}),
    remotePostId: text('remote_post_id'),
    publishedUrl: text('published_url'),
    errorMessage: text('error_message'),
    attempts: integer('attempts').notNull().default(0),
    nextPollAt: instant('next_poll_at'),
    createdAt: instant('created_at').notNull().default(now),
    updatedAt: instant('updated_at').notNull().default(now),
    finishedAt: instant('finished_at'),
  },
  (table) => [
    index('social_publish_job_item_idx').on(table.contentItemId),
    index('social_publish_job_org_idx').on(table.organizationId),
    index('social_publish_job_status_poll_idx').on(table.status, table.nextPollAt),
    uniqueIndex('social_publish_job_schedule_key_idx').on(table.scheduleKey),
    check('social_publish_job_channel_valid', oneOf(table.channel, SOCIAL_CHANNELS)),
    check('social_publish_job_trigger_valid', oneOf(table.trigger, SOCIAL_PUBLISH_TRIGGERS)),
    check('social_publish_job_status_valid', oneOf(table.status, SOCIAL_PUBLISH_STATUSES)),
  ],
)

/**
 * Periodic snapshot of social engagement metrics collected for a published
 * content item. Multiple snapshots per item let the UI show growth over time
 * while keeping the latest snapshot fast to query.
 */
export const socialMetricSnapshot = sqliteTable(
  'social_metric_snapshot',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    contentItemId: text('content_item_id')
      .notNull()
      .references(() => contentItem.id, { onDelete: 'cascade' }),
    publishJobId: text('publish_job_id').references(() => socialPublishJob.id, {
      onDelete: 'set null',
    }),
    channel: text('channel', { enum: SOCIAL_CHANNELS }).notNull(),
    remotePostId: text('remote_post_id').notNull(),
    views: integer('views'),
    reach: integer('reach'),
    likes: integer('likes'),
    comments: integer('comments'),
    shares: integer('shares'),
    saves: integer('saves'),
    clicks: integer('clicks'),
    // Average watch time in milliseconds (e.g. Instagram Reels `ig_reels_avg_watch_time`).
    avgWatchTimeMs: integer('avg_watch_time_ms'),
    // Engagement rate stored in basis points (e.g. 425 = 4.25%) for exact SQLite math.
    engagementRateBps: integer('engagement_rate_bps'),
    rawPayload: text('raw_payload', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    collectedAt: instant('collected_at').notNull().default(now),
  },
  (table) => [
    index('social_metric_snapshot_org_collected_idx').on(
      table.organizationId,
      table.collectedAt,
    ),
    index('social_metric_snapshot_item_collected_idx').on(
      table.contentItemId,
      table.collectedAt,
    ),
    index('social_metric_snapshot_remote_idx').on(table.remotePostId, table.collectedAt),
    check('social_metric_snapshot_channel_valid', oneOf(table.channel, SOCIAL_CHANNELS)),
  ],
)

/**
 * Remembers which workspace an authenticated user selected through MCP
 * (`switch_workspace` / `create_workspace`), because MCP requests are
 * stateless and carry a user-scoped OAuth token rather than a browser session.
 */
export const mcpWorkspaceState = sqliteTable(
  'mcp_workspace_state',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'restrict' }),
    updatedAt: instant('updated_at').notNull().default(now),
  },
  (table) => [index('mcp_workspace_state_org_idx').on(table.organizationId)],
)

/**
 * Platform feature flags (`@/lib/feature-flags`): one row per flag that was
 * ever switched in the admin panel. Flags without a row are `off`.
 */
export const featureFlag = sqliteTable(
  'feature_flag',
  {
    key: text('key').primaryKey(),
    state: text('state', { enum: FEATURE_FLAG_STATES }).notNull().default('off'),
    updatedAt: instant('updated_at').notNull().default(now),
    updatedById: text('updated_by_id').references(() => user.id, { onDelete: 'set null' }),
  },
  (table) => [check('feature_flag_state_valid', oneOf(table.state, FEATURE_FLAG_STATES))],
)

/**
 * Per-user overrides for platform feature flags (`@/lib/feature-flags`).
 * Overrides take effect whenever the flag is not globally `off` (kill switch):
 * - Under `admins`, `enabled = true` grants access to a specific user.
 * - Under `on`, `enabled = false` revokes access for a specific user.
 */
export const featureFlagUser = sqliteTable(
  'feature_flag_user',
  {
    flagKey: text('flag_key').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    enabled: integer('enabled', { mode: 'boolean' }).notNull(),
    updatedAt: instant('updated_at').notNull().default(now),
    updatedById: text('updated_by_id').references(() => user.id, { onDelete: 'set null' }),
  },
  (table) => [
    primaryKey({ columns: [table.flagKey, table.userId] }),
    index('feature_flag_user_user_idx').on(table.userId),
  ],
)

export const PUSH_PLATFORMS = ['ios', 'android'] as const

/**
 * Expo push tokens of the mobile app's installs (`@/lib/push.server`). One
 * row per device token; a token moves to whoever signs in on that device last.
 * Notifications go to people, across all their workspaces.
 */
export const pushToken = sqliteTable(
  'push_token',
  {
    token: text('token').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    platform: text('platform', { enum: PUSH_PLATFORMS }).notNull(),
    createdAt: instant('created_at').notNull().default(now),
    updatedAt: instant('updated_at').notNull().default(now),
  },
  (table) => [
    index('push_token_user_idx').on(table.userId),
    check('push_token_platform_valid', oneOf(table.platform, PUSH_PLATFORMS)),
  ],
)

/**
 * The approval of a content item (`@/lib/content-review`): at most one per
 * item, the current round. Asking again resets it to `pending`. The people
 * columns are `set null` so deleting an account never blocks on them.
 */
export const contentApproval = sqliteTable(
  'content_approval',
  {
    contentItemId: text('content_item_id')
      .primaryKey()
      .references(() => contentItem.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    status: text('status', { enum: APPROVAL_STATUSES }).notNull(),
    reviewerId: text('reviewer_id').references(() => user.id, { onDelete: 'set null' }),
    requestedById: text('requested_by_id').references(() => user.id, { onDelete: 'set null' }),
    requestedAt: instant('requested_at').notNull().default(now),
    decidedById: text('decided_by_id').references(() => user.id, { onDelete: 'set null' }),
    decidedAt: instant('decided_at'),
  },
  (table) => [
    index('content_approval_organization_idx').on(table.organizationId),
    index('content_approval_reviewer_idx').on(table.reviewerId),
    check('content_approval_status_valid', oneOf(table.status, APPROVAL_STATUSES)),
  ],
)

/**
 * The review thread of a content item: comments and the approval steps
 * (`kind`). A deleted account leaves its comments with no author.
 */
export const contentComment = sqliteTable(
  'content_comment',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    contentItemId: text('content_item_id')
      .notNull()
      .references(() => contentItem.id, { onDelete: 'cascade' }),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: REVIEW_ENTRY_KINDS }).notNull().default('comment'),
    body: text('body').notNull().default(''),
    createdAt: instant('created_at').notNull().default(now),
  },
  (table) => [
    index('content_comment_item_idx').on(table.contentItemId, table.createdAt),
    check('content_comment_kind_valid', oneOf(table.kind, REVIEW_ENTRY_KINDS)),
  ],
)

export const PUBLISH_NOTICE_KINDS = ['manual_reminder', 'awaiting_approval'] as const

/**
 * Notices the cron sent about a scheduled item that it did not publish
 * (`@/lib/publish-notices.server`): a reminder to post it by hand (no
 * connected account) or a warning that it is waiting for approval. The key
 * includes `scheduledAt`, so each notice goes once per scheduled time, and
 * rescheduling sends it again.
 */
export const publishNotice = sqliteTable(
  'publish_notice',
  {
    contentItemId: text('content_item_id')
      .notNull()
      .references(() => contentItem.id, { onDelete: 'cascade' }),
    scheduledAt: instant('scheduled_at').notNull(),
    kind: text('kind', { enum: PUBLISH_NOTICE_KINDS }).notNull(),
    sentAt: instant('sent_at').notNull().default(now),
  },
  (table) => [
    primaryKey({ columns: [table.contentItemId, table.scheduledAt, table.kind] }),
    check('publish_notice_kind_valid', oneOf(table.kind, PUBLISH_NOTICE_KINDS)),
  ],
)
