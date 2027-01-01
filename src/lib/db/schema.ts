// ============================================================
// Drizzle の Postgres スキーマ定義（全テーブル）。
// 変更したら npm run db:generate / db:drift で差分を確認する。
// ============================================================
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  serial,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const agents = pgTable(
  "agents",
  {
    agentId: bigint("agent_id", { mode: "bigint" }).primaryKey(),
    wallet: text("wallet"),
    chainId: bigint("chain_id", { mode: "number" }).notNull().default(8453),
    metadataUri: text("metadata_uri"),
    lastIndexed: timestamp("last_indexed", { withTimezone: true }),
  },
  (t) => [index("agents_wallet_idx").on(t.wallet)],
);

export const scoreSnapshots = pgTable("score_snapshots", {
  id: uuid("id").defaultRandom().primaryKey(),
  agentId: bigint("agent_id", { mode: "bigint" }),
  trustScore: bigint("trust_score", { mode: "number" }),
  recommendation: text("recommendation"),
  signals: jsonb("signals"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const trustEvents = pgTable(
  "trust_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    apiKeyId: uuid("api_key_id"),
    agentId: bigint("agent_id", { mode: "bigint" }),
    wallet: text("wallet"),
    trustScore: bigint("trust_score", { mode: "number" }),
    recommendation: text("recommendation"),
    signals: jsonb("signals"),
    manualOverride: text("manual_override"),
    blockReason: text("block_reason"),
    disclaimer: text("disclaimer"),
    cacheExpiresAt: timestamp("cache_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("trust_events_api_key_created_idx").on(t.apiKeyId, t.createdAt),
    index("trust_events_agent_id_idx").on(t.agentId),
  ],
);

export const ownerUsage = pgTable(
  "owner_usage",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull(),
    period: text("period").notNull(),
    count: bigint("count", { mode: "number" }).notNull().default(0),
  },
  (t) => [uniqueIndex("owner_usage_user_period_unique").on(t.userId, t.period)],
);

/**
 * 無料の鍵の月の枠の通知（2026-12-16）。口座・月・段（quota80 / quota100）ごとに 1 行、最初の 1 回だけ。
 * 週次の Pro の集計（weekly-pro-meter.ts）が、通知から 30 日以内の Pro の購入を口座ごとに数える。
 * 持つのは口座の id・月・段・時刻だけ。SQL: scripts/sql/2026-12-16-quota-notices.sql
 */
export const quotaNotices = pgTable(
  "quota_notices",
  {
    accountId: uuid("account_id").notNull(),
    period: text("period").notNull(),
    level: text("level").notNull(),
    notifiedAt: timestamp("notified_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "quota_notices_pk", columns: [t.accountId, t.period, t.level] }),
    index("quota_notices_notified_idx").on(t.notifiedAt),
    check("quota_notices_level_check", sql`${t.level} IN ('quota80', 'quota100')`),
  ],
);

export const ipRateLimits = pgTable("ip_rate_limits", {
  bucketKey: text("bucket_key").primaryKey(),
  count: bigint("count", { mode: "number" }).notNull().default(0),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
});

export const cacheEpochs = pgTable("cache_epochs", {
  scope: text("scope").primaryKey(),
  epoch: bigint("epoch", { mode: "number" }).notNull().default(0),
});

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull(),
    plan: text("plan").notNull().default("free"),
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    proUntil: timestamp("pro_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [uniqueIndex("accounts_email_unique").on(t.email)],
);

/** pro_usdc_grants（2026-12-11 D1 S5）— Pro USDC 付与の台帳。SQL: scripts/sql/2026-12-11-pro-usdc-grants.sql */
export const proUsdcGrants = pgTable(
  "pro_usdc_grants",
  {
    paymentKey: text("payment_key").primaryKey(),
    accountId: uuid("account_id").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  },
  (t) => [index("pro_usdc_grants_account_idx").on(t.accountId, t.grantedAt)],
);

/** 鍵なし Pro の財布（2026-12-12）。SQL: scripts/sql/2026-12-12-pro-keyless.sql。鍵の平文は持たない。 */
export const proKeylessWallets = pgTable(
  "pro_keyless_wallets",
  {
    payer: text("payer").primaryKey(),
    accountId: uuid("account_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pro_keyless_wallets_account_id_unique").on(t.accountId),
    check("pro_keyless_wallets_payer_check", sql`${t.payer} ~ '^0x[0-9a-f]{40}$'`),
  ],
);

/** 鍵の取り戻し署名は 1 回だけ（本文の sha256）。SQL: scripts/sql/2026-12-12-pro-keyless.sql */
export const proKeylessRecoveryUses = pgTable(
  "pro_keyless_recovery_uses",
  {
    messageHash: text("message_hash").primaryKey(),
    payer: text("payer").notNull(),
    purpose: text("purpose").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("pro_keyless_recovery_uses_message_hash_check", sql`${t.messageHash} ~ '^[0-9a-f]{64}$'`),
    check("pro_keyless_recovery_uses_payer_check", sql`${t.payer} ~ '^0x[0-9a-f]{40}$'`),
  ],
);

export const prepaidPurchases = pgTable(
  "prepaid_purchases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull(),
    stripeSessionId: text("stripe_session_id").notNull(),
    priceId: text("price_id").notNull(),
    credits: integer("credits").notNull(),
    amountUsdCents: integer("amount_usd_cents").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    isOwnAccount: boolean("is_own_account").notNull().default(false),
  },
  (t) => [uniqueIndex("prepaid_purchases_stripe_session_id_unique").on(t.stripeSessionId)],
);

export const prepaidCredits = pgTable(
  "prepaid_credits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull(),
    purchaseId: uuid("purchase_id")
      .notNull()
      .references(() => prepaidPurchases.id),
    remaining: integer("remaining").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("prepaid_credits_user_expires_idx").on(t.userId, t.expiresAt),
    check("prepaid_credits_remaining_check", sql`${t.remaining} >= 0`),
  ],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id"),
    name: text("name"),
    keyHash: text("key_hash").notNull(),
    plan: text("plan").notNull().default("free"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    // 2026-09-28: 認証が初めて通った時刻（scripts/sql/2026-09-28-api-keys-first-used.sql）。
    firstUsedAt: timestamp("first_used_at", { withTimezone: true }),
    /**
     * 鍵の持ち主と vet402 の関係。運用者が手で付ける。NULL は未分類。
     * 2026-12-14: createApiKey は同じ user_id の鍵（失効した鍵も含む）の値（1 種類のときだけ）を新しい鍵に写す（api-keys.ts）。
     * self / related / external / prezenti_grantee。メールからは推測しない。
     * scripts/sql/2026-10-26-decision-usage-chain.sql・prezenti_grantee は 2026-10-28-owner-relation-prezenti-grantee.sql
     */
    ownerRelation: text("owner_relation"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("api_keys_key_hash_idx").on(t.keyHash),
    check(
      "api_keys_owner_relation_check",
      sql`${t.ownerRelation} IS NULL OR ${t.ownerRelation} IN ('self', 'related', 'external', 'prezenti_grantee')`,
    ),
  ],
);

/**
 * key_onboarding_mail（2026-12-08）— 作って 72 時間たっても使われていない鍵の持ち主へ送る、1 回だけの案内の記録
 * （src/lib/onboarding/dormant-key-mail.ts）。owner_id（api_keys.user_id）が主キーなので 1 人に生涯 1 通。
 * 送る前に枠を取り、送れなければ行を消す。宛先・本文・鍵の値は持たない。
 * SQL: scripts/sql/2026-12-08-key-onboarding-mail.sql
 */
export const keyOnboardingMail = pgTable("key_onboarding_mail", {
  ownerId: uuid("owner_id").primaryKey(),
  apiKeyId: uuid("api_key_id").notNull(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  messageId: text("message_id"),
});

/**
 * admin_actions（2026-12-08）— 管理操作の記録。追記だけ（UPDATE・DELETE・TRUNCATE はトリガで拒む）。
 * src/lib/admin/admin-actions.ts が spending-halt / global-lists の書き込みの後に 1 行足す。
 * actor は運用者の名乗り（ADMIN_SECRET は 1 本なので本人の証明ではない）。ip_hash は IP の鍵つきハッシュ。
 * SQL: scripts/sql/2026-12-08-admin-actions.sql
 */
export const adminActions = pgTable(
  "admin_actions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    target: text("target").notNull(),
    detail: jsonb("detail").notNull().default(sql`'{}'::jsonb`),
    ipHash: text("ip_hash"),
  },
  (t) => [
    index("admin_actions_occurred_idx").on(t.occurredAt),
    index("admin_actions_target_idx").on(t.target, t.occurredAt),
    check("admin_actions_actor_check", sql`length(${t.actor}) BETWEEN 1 AND 100`),
    check("admin_actions_target_check", sql`length(${t.target}) BETWEEN 1 AND 200`),
    check(
      "admin_actions_action_check",
      sql`${t.action} IN ('spending_halt.set', 'global_blacklist.add', 'global_blacklist.remove')`,
    ),
  ],
);

export const apiUsage = pgTable(
  "api_usage",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    apiKeyId: uuid("api_key_id").notNull(),
    period: text("period").notNull(),
    count: bigint("count", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    uniqueIndex("api_usage_key_period_unique").on(t.apiKeyId, t.period),
    index("api_usage_period_idx").on(t.period),
  ],
);

export const customerLists = pgTable(
  "customer_lists",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    apiKeyId: uuid("api_key_id"),
    wallet: text("wallet").notNull(),
    listType: text("list_type").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("customer_lists_wallet_idx").on(t.wallet),
    index("customer_lists_api_key_idx").on(t.apiKeyId),
    uniqueIndex("customer_lists_scope_unique").on(t.apiKeyId, t.wallet),
  ],
);

/**
 * vet402 2026-08-14 — L1 observed purchases: the PREMIUM economic-activity
 * signal. A row is vet402's own observatory recording that a wallet made a real
 * purchase from an independent seller AND that the good/service was delivered.
 * This is a strictly stronger fact than an x402 settlement row (which proves the
 * money moved, not that anything was delivered), so it feeds the highest-weighted
 * axis above the x402 curve (scoreEconomicActivity / scoreL1Purchases).
 *
 * WRITTEN ONLY BY THE TRUSTED OBSERVATORY (recordObservedPurchase), never by API
 * scoring — the same trust boundary as funder_wallets and feedback_events. The
 * table is empty today (0 rows); the intake exists so the first real observation
 * becomes an ALLOW basis without a schema scramble later.
 *
 * SQL: scripts/sql/2026-08-14-observed-purchases.sql (readers tolerate a missing
 * table via isMissingSchemaError, degrading to "no L1 history" — never a throw).
 */
export const observedPurchases = pgTable(
  "observed_purchases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** The BUYER whose economic activity this evidences (the payer). */
    wallet: text("wallet").notNull(),
    /** The independent SELLER/counterparty. NULL = unresolved → never counts. */
    counterparty: text("counterparty"),
    /** USDC base units (6 decimals) the buyer actually paid, on-chain. */
    amount: text("amount"),
    /** The settlement tx; unique so a purchase is observed at most once. */
    txHash: text("tx_hash").notNull(),
    /** What was purchased, when the observatory can name it. */
    resource: text("resource"),
    /** On-chain block time — the authoritative day axis, like x402_payments. */
    blockTimestamp: timestamp("block_timestamp", { withTimezone: true }),
    /**
     * TRUE only when the observatory confirmed the purchased good/service was
     * actually delivered. A row counts toward economic-activity scoring ONLY
     * when this is TRUE — an observed settlement with no delivery confirmation
     * is exactly an x402-strength fact, not an L1 one, and must not be scored
     * as the premium signal.
     */
    deliveryVerified: boolean("delivery_verified").notNull().default(false),
    /** Which observatory/probe recorded it (provenance, ops visibility). */
    observedBy: text("observed_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("observed_purchases_tx_hash_idx").on(t.txHash),
    // 本番は部分索引（scripts/sql/2026-08-14-observed-purchases.sql）。schema.ts が全行索引の
    // ままだと push で意味が変わる——db:drift を本番へ初めて走らせて見つけた（2026-09-04）。
    index("observed_purchases_wallet_idx")
      .on(t.wallet, t.blockTimestamp)
      .where(sql`${t.deliveryVerified} = true`),
    index("observed_purchases_counterparty_idx")
      .on(t.counterparty, t.blockTimestamp)
      .where(sql`${t.deliveryVerified} = true`),
  ],
);

/**
 * vet402 2026-08-14 — operator override transparency log (append-only, PUBLIC).
 *
 * The EF/Vitalik blocker: an operator could add a GLOBAL blacklist entry
 * (operator_policy BLOCK) with no reason, no signal trail, invisible to the
 * scored party — a silent single censorship point that contradicts credible
 * neutrality. This table turns every such GLOBAL operator act into an auditable
 * public record: target address, action, reason, timestamp. Served openly by
 * GET /api/transparency/operator-overrides and /operator-log, and covered by the
 * same keyless dispute routes as any score (ToS §8).
 *
 * CUSTOMER-scoped lists are NOT recorded here: a customer whitelisting/blacklisting
 * for their OWN integration is their private management right, not an operator
 * act of global censorship. Only apiKeyId=NULL (global) writes land here.
 *
 * SQL: scripts/sql/2026-08-14-operator-overrides.sql (readers tolerate a missing
 * table, degrading to an empty log rather than throwing).
 */
export const operatorOverrides = pgTable(
  "operator_overrides",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    wallet: text("wallet").notNull(),
    /** 'blacklist_added' | 'blacklist_removed'. */
    action: text("action").notNull(),
    /** Why the operator applied it — required, never blank. */
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [index("operator_overrides_created_idx").on(t.createdAt)],
);

export const funderWallets = pgTable(
  "funder_wallets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    funder: text("funder").notNull(),
    wallet: text("wallet").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [uniqueIndex("funder_wallets_unique").on(t.funder, t.wallet)],
);

/**
 * Negative cache for funder indexing: wallets whose first incoming transfer
 * could not be resolved (fetchFirstIncomingTransfer returned null). Without
 * this, unresolvable wallets stay in collectWalletsToIndex's candidate set
 * forever and get re-scanned (and re-billed against the RPC budget) on every
 * run. Entries are retried with growing backoff rather than excluded
 * permanently, since resolvability can change once a wallet finally receives
 * a transfer.
 */
export const funderIndexSkips = pgTable("funder_index_skips", {
  wallet: text("wallet").primaryKey(),
  attempts: integer("attempts").notNull().default(1),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }).defaultNow(),
  nextRetryAt: timestamp("next_retry_at", { withTimezone: true }).notNull(),
});

export const ownerAgents = pgTable(
  "owner_agents",
  {
    owner: text("owner").notNull(),
    agentId: bigint("agent_id", { mode: "bigint" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("owner_agents_unique").on(t.owner, t.agentId),
    index("owner_agents_owner_idx").on(t.owner),
    index("owner_agents_agent_idx").on(t.agentId),
  ],
);

/**
 * owner_agents の行数（1 行だけ・id = 1）。2026-12-22 費用の第2段 P4。
 * /erc-8004 の scannedAgents は毎回 owner_agents（約 119 万行）を全部数えていた。行の数は owner_agents の
 * 文ごとのトリガー（INSERT・DELETE・TRUNCATE）が足し引きするので、どの書き手（索引の cron・手作業の SQL）でも
 * count(*) と同じ値になる。トリガーと初めの値は scripts/sql/2026-12-22-owner-agents-count.sql が入れる。
 * 行が無い（SQL を当てる前・drizzle の push だけの DB）ときは、読み手が今どおり count(*) を数える。
 */
export const ownerAgentsCount = pgTable(
  "owner_agents_count",
  {
    id: integer("id").primaryKey(),
    n: bigint("n", { mode: "bigint" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("owner_agents_count_single_row", sql`${t.id} = 1`), check("owner_agents_count_nonneg", sql`${t.n} >= 0`)],
);

/**
 * ERC-8004 Identity Registry index for the chains other than Base (2026-11-10, requirement 3.10).
 * Ethereum (chain_id 1) and BNB Chain (chain_id 56). Written only by the trusted index job
 * (src/lib/indexer/erc8004-chain-indexer.ts), read by the state API's erc8004 block.
 *
 * One row per (chain, agent). owner is the `to` of the agent's last ERC-721 Transfer, wallet is
 * the last WalletSet (null when unset or cleared). A burned agent has no row. Both are stored
 * lowercase so the exact-equality join against purchase payTo uses the index without lower().
 * owner_agents stays Base-only and is not touched.
 */
export const erc8004ChainAgents = pgTable(
  "erc8004_chain_agents",
  {
    chainId: integer("chain_id").notNull(),
    agentId: bigint("agent_id", { mode: "bigint" }).notNull(),
    owner: text("owner"),
    wallet: text("wallet"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.agentId] }),
    index("erc8004_chain_agents_owner_idx").on(t.chainId, t.owner),
    index("erc8004_chain_agents_wallet_idx").on(t.chainId, t.wallet),
  ],
);

/**
 * ERC-8004 NewFeedback events (2026-08-12). Written only by the trusted
 * indexer (src/lib/indexer/feedback-indexer.ts); read by
 * fetchRecentFeedbackStats to answer "how much feedback, from how many
 * distinct clients, in the last N days" without an eth_getLogs scan on the
 * request path.
 *
 * The window is expressed in BLOCK NUMBERS, not timestamps, because that is
 * exactly how the chain scan it replaces defined "recent"
 * (`latestBlock - blocksPerDay * windowDays`). Storing a timestamp and
 * filtering on it would be a quieter definition change to a sybil signal, and
 * the whole point of this table is that the signal's meaning does not move.
 *
 * SQL: scripts/sql/2026-08-12-feedback-events.sql (fallback-tolerant readers —
 * every consumer tolerates a missing table).
 */
export const feedbackEvents = pgTable(
  "feedback_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chainId: bigint("chain_id", { mode: "number" }).notNull().default(8453),
    agentId: bigint("agent_id", { mode: "bigint" }).notNull(),
    clientAddress: text("client_address").notNull(),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    logIndex: integer("log_index").notNull(),
    txHash: text("tx_hash").notNull(),
    indexedAt: timestamp("indexed_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("feedback_events_log_unique").on(t.chainId, t.txHash, t.logIndex),
    index("feedback_events_agent_block_idx").on(t.chainId, t.agentId, t.blockNumber),
    index("feedback_events_block_idx").on(t.chainId, t.blockNumber),
  ],
);

export const indexerCheckpoints = pgTable("indexer_checkpoints", {
  scope: text("scope").primaryKey(),
  lastBlock: bigint("last_block", { mode: "bigint" }).notNull(),
  chainTipAtRun: bigint("chain_tip_at_run", { mode: "bigint" }),
  // 2026-09-02 (audit C1): Solana keeps the newest signature next to the
  // slot so getSignaturesForAddress can be resumed with `until`. Nullable —
  // EVM scopes and pre-existing Solana rows carry only the slot.
  lastCursor: text("last_cursor"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const dashboardSessions = pgTable(
  "dashboard_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tokenHash: text("token_hash").notNull(),
    apiKeyId: uuid("api_key_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("dashboard_sessions_token_hash_idx").on(t.tokenHash),
    index("dashboard_sessions_api_key_idx").on(t.apiKeyId),
  ],
);

/**
 * Result-label collection (phase 1): what actually happened to an agent/wallet
 * after a trust_events verdict was issued. Populated two ways — auto-detected
 * by the outcome-detector indexer (src/lib/indexer/outcome-detector.ts) and
 * partner-reported via POST /v1/events/{trustEventId}/outcome. This is the
 * foundation for measuring score accuracy later; nothing reads from it yet.
 */
export const verdictOutcomes = pgTable(
  "verdict_outcomes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    trustEventId: uuid("trust_event_id").notNull(),
    outcomeType: text("outcome_type").notNull(),
    relatedWallet: text("related_wallet"),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull().defaultNow(),
    windowMinutes: integer("window_minutes").notNull(),
    /** 'auto' | 'partner:{apiKeyId}' */
    source: text("source").notNull().default("auto"),
    /** Set only when source is a partner report. */
    apiKeyId: uuid("api_key_id"),
    /** tx hash / feedback log / notes+evidenceUrl, depending on outcomeType. */
    evidence: jsonb("evidence"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("verdict_outcomes_trust_event_idx").on(t.trustEventId),
    index("verdict_outcomes_type_detected_idx").on(t.outcomeType, t.detectedAt),
    uniqueIndex("verdict_outcomes_unique").on(t.trustEventId, t.outcomeType, t.source),
  ],
);

/**
 * Webhook endpoints (2026-08-05 R&D, C-9). One row per registered endpoint;
 * at most the plan webhook cap per api key (enforced in lib/webhooks.ts via BILLING_PLANS).
 * `secret` is generated by us and shown once. At rest it is sealed with
 * AES-256-GCM (`enc.v1.…`) when API_KEY_PEPPER or WEBHOOK_SECRET_KEK is set;
 * readers still accept legacy plaintext rows and, during rotation, rows
 * sealed with WEBHOOK_SECRET_KEK_PREVIOUS (then reseal onto the current KEK).
 * SQL: scripts/sql/2026-08-05-webhooks.sql (fallback-tolerant readers).
 */
export const webhooks = pgTable(
  "webhooks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    apiKeyId: uuid("api_key_id").notNull(),
    url: text("url").notNull(),
    secret: text("secret").notNull(),
    /** subset of WEBHOOK_EVENTS the endpoint subscribed to */
    events: jsonb("events").notNull(),
    active: boolean("active").notNull().default(true),
    failureCount: integer("failure_count").notNull().default(0),
    lastDeliveredAt: timestamp("last_delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [index("webhooks_api_key_idx").on(t.apiKeyId)],
);

/**
 * Watchlist (N-15, 2026-08-05). A customer registers targets to monitor; the
 * watchlist-scan cron re-scores them and fires a `watch.verdict_changed`
 * webhook when the recommendation moves. This is what turns the score API
 * into a monitoring service — and what the Scale plan actually sells.
 * SQL: scripts/sql/2026-08-05-watchlist.sql.
 */
export const watchlistEntries = pgTable(
  "watchlist_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    apiKeyId: uuid("api_key_id").notNull(),
    /** 'agent' | 'wallet' */
    targetType: text("target_type").notNull(),
    target: text("target").notNull(),
    chainId: integer("chain_id").notNull().default(8453),
    lastScore: integer("last_score"),
    lastRecommendation: text("last_recommendation"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("watchlist_api_key_idx").on(t.apiKeyId),
    uniqueIndex("watchlist_unique").on(t.apiKeyId, t.targetType, t.target, t.chainId),
  ],
);

/**
 * Verified payees (N-16, 2026-08-05). A payee proves control of their wallet
 * by signing a canonical message; verified entries get a public profile and
 * an embeddable badge. The two-sided registry: spending agents check payees
 * here, payees display the badge — the moat is the network, not the row.
 * SQL: scripts/sql/2026-08-05-verified-payees.sql.
 */
export const verifiedPayees = pgTable(
  "verified_payees",
  {
    wallet: text("wallet").primaryKey(),
    name: text("name").notNull(),
    url: text("url"),
    signature: text("signature").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).defaultNow(),
    // 2026-08-18 (audit residual): the `issued` value embedded in the signed
    // message. Enforced monotonic on write (verify POST) so replaying an
    // older still-valid signature can never roll back a newer correction or
    // refresh verifiedAt on a stale claim. Nullable: pre-migration rows have
    // no issued_at and always lose to any newer write.
    issuedAt: timestamp("issued_at", { withTimezone: true }),
  },
);

/**
 * Agent passports (A-10, 2026-08-06). The symmetric twin of verifiedPayees:
 * where a payee proves control of a RECEIVING wallet, an agent proves control
 * of its ERC-8004 identity by signing a canonical message with the wallet that
 * `getAgentWallet(agentId)` returns on-chain. The signature binds (agentId,
 * wallet, name); the on-chain wallet lookup binds agentId→wallet. Together
 * they let an agent proactively present a verifiable "trust passport" —
 * identity + live score + x402 history — to win better terms, the mirror of
 * the buyer-side Verified Payee check.
 *
 * Keyed on agentId (an agent has one identity); `wallet` is the resolved
 * canonical wallet at verification time, stored so a reader can re-verify the
 * signature without a chain round-trip. SQL: scripts/sql/2026-08-06-agent-passports.sql
 * (fallback-tolerant readers — every consumer tolerates a missing table).
 */
export const agentPassports = pgTable(
  "agent_passports",
  {
    agentId: bigint("agent_id", { mode: "bigint" }).primaryKey(),
    wallet: text("wallet").notNull(),
    name: text("name").notNull(),
    url: text("url"),
    signature: text("signature").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).defaultNow(),
    // 2026-08-18 (audit residual): see verifiedPayees.issuedAt — same
    // monotonic-write guard, symmetric twin.
    issuedAt: timestamp("issued_at", { withTimezone: true }),
  },
  (t) => [index("agent_passports_wallet_idx").on(t.wallet)],
);

export const x402Payments = pgTable(
  "x402_payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    wallet: text("wallet").notNull(),
    amount: text("amount"),
    txHash: text("tx_hash").notNull(),
    apiKeyId: uuid("api_key_id"),
    network: text("network").notNull().default("base"),
    resource: text("resource"),
    /**
     * Receiving wallet — the `to` side of the verified ERC20 Transfer log
     * (see extractPayeeFromReceipt in src/lib/chain/x402-verify.ts). `wallet`
     * above stays the payer for backward compatibility with existing
     * payer-side scoring (scoreX402Payments). Nullable: pre-existing rows
     * predate this column (see scripts/backfill-payee.ts) and a small number
     * of settlements cannot be resolved to a Transfer log at all (native
     * transfer edge case — see that function's fallback comment).
     */
    payee: text("payee"),
    /**
     * 2026-08-05. `amount` above is whatever the caller POSTed and was never
     * checked against anything: the route accepted a free-form string and
     * stored it next to an on-chain-verified tx hash, so a "verified" payment
     * row could carry a made-up figure. These three columns are what the CHAIN
     * says, read from the same settlement Transfer log the payee comes from.
     *
     *  - onchainAmount: the transferred amount in the token's base units.
     *  - token: the ERC20 contract that actually moved. Only BASE_USDC counts
     *    as an x402 settlement; any other token means the wallet-match
     *    condition was satisfied by an unrelated transfer.
     *  - amountVerified: true only when the caller declared an amount AND the
     *    settlement leg is USDC AND the two agree exactly. null on rows that
     *    predate this column, false when we could not confirm — never
     *    conflated with "no amount was sent".
     */
    onchainAmount: text("onchain_amount"),
    token: text("token"),
    amountVerified: boolean("amount_verified"),
    /**
     * vet402 2026-08-13. The on-chain block time of the settlement tx (read
     * from the receipt's block), NOT the DB insert time. uniqueDays and
     * lastPaymentAt are computed from this so a caller cannot manufacture a
     * multi-day settlement streak by dripping inserts of one day's txs across
     * a fortnight — block time is not something the caller picks. NULL on rows
     * that predate this column; readers coalesce to created_at for those.
     */
    blockTimestamp: timestamp("block_timestamp", { withTimezone: true }),
    /**
     * vet402 2026-08-13. TRUE only when the write-back carried a valid EIP-191
     * signature by `wallet` (proof the poster controls the paying wallet — the
     * same proof-of-control gate verified payees use). A row counts toward any
     * score only when this is TRUE, so posting a stranger's real on-chain
     * transfer records a row but cannot move that stranger's score. NULL on
     * legacy rows (never TRUE → never score-eligible).
     */
    ownershipVerified: boolean("ownership_verified"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("x402_payments_tx_hash_idx").on(t.txHash),
    index("x402_payments_wallet_created_idx").on(t.wallet, t.createdAt),
    index("x402_payments_api_key_idx").on(t.apiKeyId),
    index("x402_payments_payee_created_idx").on(t.payee, t.createdAt),
  ],
);

// ============================================================
// vet402 Observatory L0 (2026-08-14) — the no-purchase, $0 observation layer.
//
// Four tables, all NEW — nothing above this line changed. The observatory
// ingests the CDP Bazaar discovery catalog daily, probes every endpoint
// without paying (the 402 challenge itself is the observable), and records
// delisting as an EVENT with before/after evidence. Facts only: the public
// pages built on these tables publish pass/fail/unverified — never a
// composite score, never an evaluative word (legal gate, mvt design §11).
//
// Probe methods come from the catalog's declared `input.method` — never
// guessed. A GET probe against a POST-declared endpoint reports a false
// death (x402 issue #3113 class); undeclared methods are recorded as
// `unverified`, not `fail`.
// ============================================================

/** Catalog current-state: one row per discovered x402 endpoint. */
export const x402Endpoints = pgTable(
  "x402_endpoints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /**
     * Normalized identity (host+path, routeTemplate preferred over raw
     * resource) so query-string noise cannot double-register an endpoint —
     * a duplicate key would poison the daily diff into phantom delistings.
     */
    resourceKey: text("resource_key").notNull(),
    resourceUrl: text("resource_url").notNull(),
    /** Discovery source; future-proofs multi-source ingestion (x402scan etc). */
    source: text("source").notNull().default("cdp_bazaar"),
    /** Declared HTTP method from extensions.bazaar.info.input.method. NULL = undeclared → probe stays `unverified`. */
    method: text("method"),
    network: text("network"),
    /** Representative receiver (accepts[0].payTo) — the claim-join key against verifiedPayees.wallet. */
    payTo: text("pay_to"),
    priceAmount: text("price_amount"),
    priceAsset: text("price_asset"),
    description: text("description"),
    declaredSchema: jsonb("declared_schema"),
    qualityCalls30d: bigint("quality_calls_30d", { mode: "number" }),
    qualityPayers30d: bigint("quality_payers_30d", { mode: "number" }),
    qualityLastCalledAt: timestamp("quality_last_called_at", { withTimezone: true }),
    // quality_observed_at（vet402 が Bazaar の目録からこの行の quality を読んだ時刻）と bazaar_curated（Bazaar の curated）は
    // **ここに宣言しない**（2026-11-15 第2波 index）。drizzle は insert と select() にこの表の全列を並べるので、宣言すると
    // scripts/sql/2026-11-15-bazaar-quality-observed.sql を当てる前の本番で、この表への全部の書き込みと全列の読み取りが落ちる。
    // 2 列は src/lib/observatory/catalog-bazaar-quality.ts が生の SQL で書き、列が無ければ警告 1 行で飛ばす。
    /** Full accepts[] as received — multi-payTo/multi-chain evidence, auditability. */
    rawAccepts: jsonb("raw_accepts"),
    /**
     * Accepts kept per listing source (`cdp_bazaar` / `circle_discovery`).
     * `raw_accepts` is the union of these slices, rewritten on each sync.
     * A source that still lists the key replaces only its own slice, so the
     * other catalog's accepts survive that source's run. NULL on rows written
     * before the column existed.
     */
    acceptsBySource: jsonb("accepts_by_source"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow(),
    /** active | delisted — current catalog presence (history lives in x402_delisting_events). */
    status: text("status").notNull().default("active"),
    delistedAt: timestamp("delisted_at", { withTimezone: true }),
    /**
     * 製品定義書 §5（2026-09-02）。uuid `id` は主キーのまま、公開 ID と逆引きの鍵として
     * 並走する。算出は src/lib/ids/canonical.ts の 1 箇所。NULL = 未算出（backfill 前）。
     */
    canonicalUrl: text("canonical_url"),
    /** sha256(method + " " + canonical_url) */
    resourceId: text("resource_id"),
    /** sha256(origin + pathname_prefix) — 仕様の endpoint_id */
    endpointHash: text("endpoint_hash"),
    /** chain_caip2:address（EVM は小文字）。payTo と network から算出。 */
    payeeId: text("payee_id"),
    /** canonical_url から外した可変クエリ名（§5 undeclared）。 */
    undeclaredQuery: jsonb("undeclared_query"),
    /**
     * 送る規則（declared-input-rules.ts）をこの掲載の宣言に当てた要約 `{ query, body }`（2026-09-29・
     * declared-input-summary.ts）。/sellers と retest の「vet402 が送っていなかった」判定が読む。
     * 2026-12-21: 比べられるときだけ `queryParams` に見本の名前と値を足す（判定の例クエリ照合。公開の要約は query / body のまま）。
     * catalog-sync が毎日書く。NULL は「まだ読んでいない」（判定はスキーマだけで行う）。
     */
    declaredInput: jsonb("declared_input"),
    /**
     * CDP Bazaar のカーソルがこの行を最後に見た周回の番号（x402_catalog_cursors.pass_seq・2026-10-30 設計 v5）。
     * NULL = カーソルがまだ一度も見ていない（circle_discovery・mpp_directory だけの行、カーソル導入前の行）。
     */
    lastSeenPass: integer("last_seen_pass"),
    /**
     * 売り手の利用規約などで自動アクセスを禁じている出品（Integrity 1.3）。盲検の対象から外す（PR2 で購入側が読む）。
     */
    automatedAccessProhibited: boolean("automated_access_prohibited").notNull().default(false),
  },
  (t) => [
    uniqueIndex("x402_endpoints_key_source_unique").on(t.resourceKey, t.source),
    // CDP と Circle は resource_key で 1 行。MPP は (resource_key, source) のまま別行。
    // 本番で作る前に重複を確認する（重複があると CREATE INDEX が失敗する）:
    //   SELECT resource_key, count(*) FROM x402_endpoints
    //   WHERE source IN ('cdp_bazaar', 'circle_discovery')
    //   GROUP BY resource_key HAVING count(*) > 1;
    uniqueIndex("x402_endpoints_shared_resource_key_unique")
      .on(t.resourceKey)
      .where(sql`${t.source} in ('cdp_bazaar', 'circle_discovery')`),
    index("x402_endpoints_payto_idx").on(t.payTo),
    // 2026-11-29: seller pages and the refund reader match lower(resource_key) = host or LIKE 'host/%' / 'host:%'.
    // Applied on production with scripts/sql/2026-11-29-endpoints-lower-resource-key-idx.sql.
    index("x402_endpoints_lower_resource_key_pattern_idx").using("btree", sql`lower(${t.resourceKey}) text_pattern_ops`),
    index("x402_endpoints_status_idx").on(t.status),
    // 2026-12-19: L1 index402 枠の host 掲載数 CTE（source = 402index・active のみ）。
    index("x402_endpoints_402index_active_idx")
      .on(t.source, t.status)
      .where(sql`${t.source} = '402index' AND ${t.status} = 'active'`),
    index("x402_endpoints_resource_id_idx").on(t.resourceId),
    index("x402_endpoints_endpoint_hash_idx").on(t.endpointHash),
    index("x402_endpoints_payee_id_idx").on(t.payeeId),
  ],
);

/**
 * resource_id の別名（2026-09-29 監査 7 周目・高）。SDK（凍結中）は生の URL から resource_id を作るので、
 * 末尾スラッシュ・ホストの大文字・:443・クエリの並びが違うと /decision が 404 になり、カタログ外として
 * 受取人スコアで払えてしまった。別名 → 正規の resource_id を引く表。算出は src/lib/ids/canonical.ts の
 * resourceIdAliases の 1 箇所、書き手は src/lib/resolve/aliases.ts（catalog-sync と backfill）。
 * 別名は「正規形が完全に同じになる生の書き方」のハッシュなので、1 つの正規形にしか写らない
 * （同じ別名が別の resource_id を指すことはない）。行は不変——書き直さない。
 */
export const x402ResourceAliases = pgTable(
  "x402_resource_aliases",
  {
    aliasId: text("alias_id").primaryKey(),
    resourceId: text("resource_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [index("x402_resource_aliases_resource_id_idx").on(t.resourceId)],
);

/**
 * Daily catalog snapshot — the raw material the diff is computed FROM, kept
 * so a disputed delisting can be re-derived. `complete = false` withholds
 * delisting from that fetch. A NULL `complete` (rows from before the column)
 * falls back to fetchedCount < totalCount. A fetch gap must never read as
 * "the endpoint vanished" (verify-the-instrument).
 */
export const x402CatalogSnapshots = pgTable(
  "x402_catalog_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** 'YYYY-MM-DD' — one snapshot per source per day. */
    snapshotDate: text("snapshot_date").notNull(),
    source: text("source").notNull().default("cdp_bazaar"),
    totalCount: integer("total_count").notNull(),
    fetchedCount: integer("fetched_count").notNull(),
    /**
     * Whether the fetch read every page. NULL is a snapshot from before this
     * column: completeness falls back to fetched_count >= total_count > 0.
     * false overrides the counts (a page-shape gap can still have fetched >= total).
     */
    complete: boolean("complete"),
    /** All resourceKeys seen that day (set for diffing; full item JSON is NOT kept — it would bloat). */
    resourceKeys: jsonb("resource_keys").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [uniqueIndex("x402_catalog_snapshots_date_source_unique").on(t.snapshotDate, t.source)],
);

/**
 * CDP Bazaar の目録を続きから読むカーソル（2026-10-30 設計 v5・docs/catalog-staleness-contract.md）。目録ごとに 1 行。
 * lease は lease_until と lease_holder の 1 文の UPDATE で原子的に取る（セッションの advisory lock は使わない）。
 */
export const x402CatalogCursors = pgTable("x402_catalog_cursors", {
  source: text("source").primaryKey(),
  /** 次に読む offset。ページを読むたびに、連続して読み終えたページの直後へ進める。 */
  nextOffset: integer("next_offset").notNull().default(0),
  /** いま回っている周回の番号（1 から）。周回を閉じたら +1。 */
  passSeq: integer("pass_seq").notNull().default(1),
  passStartedAt: timestamp("pass_started_at", { withTimezone: true }),
  /** いまの周回で読んだページ（失敗を含む）と、そのうち読めなかったページ。周回を閉じたら 0 に戻す。 */
  passPagesRead: integer("pass_pages_read").notNull().default(0),
  passPagesFailed: integer("pass_pages_failed").notNull().default(0),
  /** 最後に閉じた周回（弱い周回を含む）。 */
  lastPassCompletedAt: timestamp("last_pass_completed_at", { withTimezone: true }),
  /** 最後に閉じた強い周回。見張りと公開の鮮度の欄はこれで判定する。 */
  lastStrongPassCompletedAt: timestamp("last_strong_pass_completed_at", { withTimezone: true }),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  leaseHolder: uuid("lease_holder"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

/** 閉じた周回の記録（2026-10-30 設計 v5）。閉じる条件 (a) は weak = false の行を数える。 */
export const x402CatalogPasses = pgTable(
  "x402_catalog_passes",
  {
    source: text("source").notNull(),
    passSeq: integer("pass_seq").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
    totalAtClose: integer("total_at_close").notNull(),
    pagesRead: integer("pages_read").notNull(),
    pagesFailed: integer("pages_failed").notNull(),
    /** pages_failed / pages_read > 0.05。閉じる判定の周回に数えない。 */
    weak: boolean("weak").notNull(),
  },
  (t) => [primaryKey({ columns: [t.source, t.passSeq] })],
);

/** L0 probe results — the fact timeline. Facts only; the verdict vocabulary is closed: pass | fail | unverified. */
export const x402L0Probes = pgTable(
  "x402_l0_probes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    endpointId: uuid("endpoint_id").notNull(),
    probedAt: timestamp("probed_at", { withTimezone: true }).defaultNow(),
    /** The method actually sent — always the catalog-declared one (see header note on #3113). */
    method: text("method").notNull(),
    /** pass | fail | unverified. Fail-closed points TOWARD unverified: no proof ≠ dead. */
    verdict: text("verdict").notNull(),
    /** v1 | v2 | both | unpayable | mpp | NULL（402 以外・到達不能）。§5「方言差は観測属性に持つ」。mpp = Tempo の MPP（2026-09-17）。 */
    dialect: text("dialect"),
    httpStatus: integer("http_status"),
    has402Challenge: boolean("has_402_challenge"),
    acceptsValid: boolean("accepts_valid"),
    priceConsistent: boolean("price_consistent"),
    metadataConsistent: boolean("metadata_consistent"),
    latencyMs: integer("latency_ms"),
    /** Factual reason code: timeout | dns | tls | no_402 | price_mismatch | ... — never an evaluative word. */
    failReason: text("fail_reason"),
    /** Status/headers digest — the evidence half of the legal 4-piece set for any published fail. */
    rawResponseMeta: jsonb("raw_response_meta"),
  },
  (t) => [
    index("x402_l0_probes_endpoint_probed_idx").on(t.endpointId, t.probedAt),
    index("x402_l0_probes_verdict_idx").on(t.verdict),
  ],
);

/** Delisting/relisting/settle-drop events — alert feed + State of x402 material. Evidence (prev/new) travels with the event. */
export const x402DelistingEvents = pgTable(
  "x402_delisting_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    endpointId: uuid("endpoint_id").notNull(),
    /** delisted | relisted | settle_drop | verdict_changed | payto_changed | endpoint_down | endpoint_recovered | price_changed | delivery_failed | delivery_refunded (latter group with PAID_CHANGE_NOTIFY) */
    eventType: text("event_type").notNull(),
    /** 'YYYY-MM-DD' */
    detectedOn: text("detected_on").notNull(),
    prevValue: jsonb("prev_value"),
    newValue: jsonb("new_value"),
    /** Set TRUE after webhook delivery to the claiming payee — the double-send guard. */
    notified: boolean("notified").notNull().default(false),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("x402_delisting_events_endpoint_idx").on(t.endpointId),
    index("x402_delisting_events_detected_idx").on(t.detectedOn),
  ],
);

/**
 * Observatory watchers (design §6.1) — the claim join, made explicit. A row
 * binds a RECEIVING wallet to an api key, created only through
 * POST /api/v1/observatory/watch where the caller signs the canonical
 * observatoryWatchMessage with that wallet (EIP-191 — the same
 * proof-of-control gate verified payees use). Delisting events whose
 * endpoint.payTo equals `wallet` are delivered to the key's webhooks as
 * `endpoint.delisted` through the existing HMAC/SSRF/auto-disable stack.
 */
export const x402PayeeWatchers = pgTable(
  "x402_payee_watchers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Lowercased receiving wallet — matches x402_endpoints.pay_to (also lowercased). */
    wallet: text("wallet").notNull(),
    apiKeyId: uuid("api_key_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("x402_payee_watchers_wallet_key_unique").on(t.wallet, t.apiKeyId),
    index("x402_payee_watchers_wallet_idx").on(t.wallet),
  ],
);

/**
 * Observatory L1 purchases (W3, 2026-08-14) — one row per real-purchase
 * attempt. `spent_units` is the BUDGET truth: it is written the moment an
 * authorization is signed and sent, whether or not settlement succeeded —
 * a signed EIP-3009 authorization is live money until validBefore, so the
 * conservative ledger counts it. The daily budget check sums this column.
 * Facts only; `status` is a closed factual vocabulary.
 */
export const x402L1Purchases = pgTable(
  "x402_l1_purchases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    endpointId: uuid("endpoint_id").notNull(),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).defaultNow(),
    /**
     * settled | settle_claimed | settle_claim_refuted | settle_failed |
     * delivered_no_receipt | settle_claimed_unverifiable | no_402 |
     * no_eligible_accept | price_mismatch | payto_mismatch |
     * payto_operator_self | over_cap | budget_denied |
     * halted | request_error | in_flight.
     * 2026-08-23 監査 C-4 — `settled` の定義を置き換えた。
     * 旧: 売り手が PAYMENT-RESPONSE で success:true と何かの文字列を返した。
     * 新: **我々がチェーンで確認した**（宛先・金額・トークン・チェーン・確定数）。
     *   `settle_claimed`            購入直後。売り手が主張し形式も正しいが未照合。
     *   `settled`                   照合 cron がオンチェーンで確認した。
     *   `settle_claim_refuted`      見に行って一致しなかった（売り手についての所見）。
     *   `settle_claimed_unverifiable` 主張はあるが tx がそのチェーンの識別子の形ですらない。
     * いずれも支払い済み（spent_units は立つ）。照合の結果は
     * settlement_verified / settlement_verified_at / settlement_verify_reason
     * / settlement_block_number に残る。
     * `payto_mismatch` / `payto_operator_self` are the 2026-08-22 payee gates:
     * the wall named a recipient other than the catalog-declared one, or named
     * vet402's own receiving address. Both are refusals BEFORE signing, so
     * spent_units stays 0.
     * `halted` is the 2026-09-05 runtime kill switch (kill-switch.ts): the
     * operator stopped spending while a batch was walking. Nothing was signed,
     * so spent_units is 0 — including when the halt landed AFTER the
     * reservation row existed (the reservation is written back to 0 rather
     * than left counting against the day's budget).
     * `in_flight` is the spend reservation written before the EIP-3009
     * signature exists (see l1-runner.reserveSpend); it is replaced by the
     * outcome status seconds later, and only survives if the runner was killed
     * mid-purchase — in which case it is the honest record that money may have
     * moved with no receipt.
     */
    status: text("status").notNull(),
    network: text("network"),
    asset: text("asset"),
    payTo: text("pay_to"),
    /** USDC base units offered/signed for this attempt. */
    amountUnits: text("amount_units"),
    /** USDC base units counted against the daily budget (signed → counted). */
    spentUnits: text("spent_units").notNull().default("0"),
    /** Our paying wallet (rotates weekly by design). */
    payer: text("payer"),
    /** Settlement tx hash from PAYMENT-RESPONSE — the receipt evidence. */
    txHash: text("tx_hash"),
    /**
     * 盲検購入（Integrity 1.3）: この時刻まで公開面に payer / tx を出さない。NULL = 通常の公開行。
     */
    blindUntil: timestamp("blind_until", { withTimezone: true }),
    /** commitment の塩。**公開面に出さない。** 引退時に受領証とともに公開する（PR2 以降）。 */
    blindSalt: text("blind_salt"),
    /**
     * 我々が署名したときの一回性の値（2026-09-04 監査 P1-1）。
     *   EVM    EIP-3009 authorization の nonce（randomBytes(32) の 0x hex）
     *   Solana 我々が生成した memo 文字列（売り手の extra.memo は使わない）
     *
     * なぜ列にするか: これが無いと、照合は「payer→payTo へ期待額が動いた tx が
     * 存在する」までしか言えない。同じ payTo・同じ価格の endpoint は本番実測で
     * 253 グループ・1,477 試行あり、売り手は自分が受け取った過去の tx を返す
     * だけで、払っていない購入を settled にできた。nonce は我々しか作れないので、
     * これを行に残して初めて「その tx はこの購入のもの」と言える。
     * null は 2026-09-04 より前の行——照合は従来の判定に落ちる（持っていない
     * 証拠を理由に、無実の売り手を refuted にしない）。
     */
    authNonce: text("auth_nonce"),
    /** HTTP status of the PAID retry (the delivery half of the measurement). */
    httpStatusPaid: integer("http_status_paid"),
    latencyMs: integer("latency_ms"),
    payloadNonEmpty: boolean("payload_non_empty"),
    contentTypeMatch: boolean("content_type_match"),
    /** L2: match | mismatch | no_declaration | not_checked */
    l2Schema: text("l2_schema"),
    rawSettlement: jsonb("raw_settlement"),
    rawResponseMeta: jsonb("raw_response_meta"),
    /**
     * 2026-08-23 C-4: オンチェーン照合の結果。null = まだ見ていない。
     * true/false は「見た上での結論」で、null との違いが本質——
     * 測っていないことを測った結果として扱わないため、3値で持つ。
     */
    settlementVerified: boolean("settlement_verified"),
    settlementVerifiedAt: timestamp("settlement_verified_at", { withTimezone: true }),
    /** 照合が通らなかった理由（wrong_chain / tx_reverted / no_matching_transfer 等）。 */
    settlementVerifyReason: text("settlement_verify_reason"),
    settlementBlockNumber: bigint("settlement_block_number", { mode: "bigint" }),
    /**
     * 2026-10-27: 購入ごとの証拠（purchase-evidence.ts・scripts/sql/2026-10-27-l1-purchase-evidence.sql）。
     *   challenge_402    予約行を書くときに残す、その購入で受け取った 402 の応答（デコード後の JSON）。
     *   payment_payload  auth_nonce と同じ UPDATE で残す、有料の要求に載せた支払いペイロード（デコード後の JSON）。
     * **内部専用。公開の面に出さない**——署名済みペイロードは期限内なら誰でも決済に出せる。
     * null は 2026-10-27 より前の行と、予約まで進まなかった行。各列 32KB まで（超えたら truncated の印）。
     */
    challenge402: jsonb("challenge_402"),
    paymentPayload: jsonb("payment_payload"),
  },
  (t) => [
    index("x402_l1_purchases_endpoint_idx").on(t.endpointId, t.attemptedAt),
    index("x402_l1_purchases_attempted_idx").on(t.attemptedAt),
    /**
     * 1 本の決済 tx は 1 つの購入にしか属せない（2026-09-04 監査 P1-1）。
     * 一意制約が無かったので、同じ tx を何行にでも貼れた——最大 27 endpoint を
     * 1 本で settled にできる状態だった（本番の重複は 0 件）。
     * lower() なのは EVM の hex が大小どちらでも同じ tx を指すから。
     * tx_hash IS NULL（レシート無しの試行）は多数あるので部分 index。
     */
    uniqueIndex("x402_l1_purchases_tx_unique")
      .on(t.network, sql`lower(${t.txHash})`)
      .where(sql`${t.txHash} IS NOT NULL`),
    // 2026-08-23 C-4 の照合 cron が「まだ見ていない行」を引く部分索引。本番には
    // scripts/sql/2026-08-23-settlement-verification.sql で作られていたが schema.ts に
    // 無く、`drizzle-kit push` が drop する状態だった（2026-09-04 監査 D・P1）。
    index("x402_l1_purchases_pending_verify_idx")
      .on(t.attemptedAt)
      .where(sql`${t.settlementVerified} IS NULL AND ${t.txHash} IS NOT NULL`),
    // 2026-12-08 オーナー承認: GET /api/v1/after-pay/wallet が盲検の財布かを lower(payer) で引く（after-pay/wallet-month-deps.ts）。
    // payer は大文字まじりの行がある。本番には CREATE INDEX CONCURRENTLY で足した。
    index("x402_l1_purchases_blind_payer_idx")
      .on(sql`lower(${t.payer})`, t.blindUntil)
      .where(sql`${t.blindUntil} IS NOT NULL`),
  ],
);

/**
 * health_snapshots — the /status page's only data source (B5, 2026-08-15).
 *
 * No cron writes this. Vercel Hobby silently breaks deploys once a cron goes
 * more frequent than once a day (measured 2026-07-29), so a "check every 5
 * minutes" cron was never an option here. Instead, a row is opportunistically
 * recorded (recordHealthSnapshotIfDue) from GET /api/health — the same
 * two-probe answer the public banner and uptime pollers read. Real traffic
 * and pollers supply the sampling interval instead of a scheduler. A snapshot
 * is written only when the status changed since the last row or the last row
 * is over 5 minutes old, so this stays a light table under normal traffic.
 *
 * A quiet page produces no snapshots. /status must read that honestly (as
 * "no observation in this window", never as an assumed "ok") — see
 * getStatusHistory in src/lib/health/snapshot.ts.
 */
export const healthSnapshots = pgTable(
  "health_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).defaultNow().notNull(),
    /** ok | degraded | error — the same three values runScoringProbe() returns. */
    status: text("status").notNull(),
    /**
     * 2026-09-08 追加。status だけでは「503 だった」しか残らず、どちらの probe が
     * なぜ落ちたかを 30 分後に名指しできなかった（`vercel logs` は直近 12 件のみ）。
     * 形: `scoring=ok cached; payee=error fresh: deadline_exceeded:payee_probe:24000ms`
     *
     * 3 列とも **NULL 可**。ALTER を流す前の本番でも INSERT が落ちないこと、
     * 既存行が偽の値で埋まらないことの両方が要る（欠測は欠測として残す）。
     */
    detail: text("detail"),
    /** その判定にかかった実測ミリ秒。期限切れ（7000/24000 付近）と上流エラーを分ける。 */
    latencyMs: integer("latency_ms"),
    /** 同一 function インスタンスかどうかが判る値。src/lib/health/instance-id.ts。 */
    instance: text("instance"),
  },
  (t) => [index("health_snapshots_checked_at_idx").on(t.checkedAt)],
);

/**
 * x402_daily_metrics — 公開メトリクスの日次ロールアップ（Phase 1.1 仕様§4）。
 *
 * /observatory/state と /api/v1/observatory/history が読む唯一の履歴ソース。
 * raw（x402_l0_probes / x402_l1_purchases）から rollupDailyMetrics() が
 * UTC日×チェーン単位で冪等にupsertする。rawから毎回集計しないのは、公開
 * ページのリクエスト毎に17k件×日数のスキャンを繰り返さないため。行は常に
 * rawから再導出可能（このテーブルは事実のキャッシュであって正本ではない）。
 */
/**
 * 製品定義書 §7.2 Settlement index（2026-09-02）。チェーン上の x402 関連決済を
 * Resource / Endpoint / Payee / Payer に帰属させる。3 経路が同じ形に落ちる:
 *   l1_purchase  我々の L1 購入（wash_flag は必ず test・§13 測定ウォレットは実需から除く）
 *   payments_api POST /payments/x402 で所有証明済みの行
 *   chain_index  既知 payTo への USDC Transfer をチェーンから読んだ行
 * 「実需」= wash_flag = 'none'。生値と実需は同じ行から両方出す。混ぜない。
 */
export const settlements = pgTable(
  "settlements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** CAIP-2 */
    chain: text("chain").notNull(),
    txHash: text("tx_hash").notNull(),
    /** chain:tx_hash（§5 purchase_id）。 */
    purchaseId: text("purchase_id").notNull(),
    asset: text("asset"),
    /** base units, decimal string */
    amount: text("amount"),
    payer: text("payer"),
    payee: text("payee"),
    payerId: text("payer_id"),
    payeeId: text("payee_id"),
    facilitator: text("facilitator"),
    observedAt: timestamp("observed_at", { withTimezone: true }).defaultNow().notNull(),
    blockTime: timestamp("block_time", { withTimezone: true }),
    /** confirmed | probable | unmatched */
    attribution: text("attribution").notNull().default("unmatched"),
    resourceId: text("resource_id"),
    endpointId: uuid("endpoint_id"),
    /** none | self_deal | circular | test | measurement */
    washFlag: text("wash_flag").notNull().default("none"),
    /** l1_purchase | payments_api | chain_index */
    source: text("source").notNull(),
    raw: jsonb("raw"),
  },
  (t) => [
    uniqueIndex("settlements_purchase_id_unique").on(t.purchaseId),
    index("settlements_payer_block_idx").on(t.payerId, t.blockTime),
    index("settlements_endpoint_idx").on(t.endpointId),
    index("settlements_wash_idx").on(t.washFlag),
    index("settlements_tx_hash_idx").on(t.txHash),
  ],
);

/**
 * 製品定義書 §7.4（2026-09-02）: /decision の問い合わせ回数（endpoint × UTC 日）。
 * 「問い合わせの多い URL」を C2 に昇格させる材料。単文 upsert で加算。
 */
export const decisionLookups = pgTable(
  "decision_lookups",
  {
    endpointId: uuid("endpoint_id").notNull(),
    /** UTC day, YYYY-MM-DD */
    day: text("day").notNull(),
    n: integer("n").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.endpointId, t.day] }), index("decision_lookups_day_idx").on(t.day)],
);

/**
 * 2026-09-29 監査 5 周目（高）: /decision の問い合わせを「呼び手 × endpoint × UTC 日」で 1 回に数えるための
 * 重複除去の表。decision_lookups.n はこの表へ初めて入った行の数だけ増える（decide.ts recordDecisionLookup の単一文）。
 * 以前は同じ呼び手の 5 回で「問い合わせ多」（C2・L1 の最優先枠）に昇格できた。
 * caller_hash は鍵 id か IP（IPv6 は /64）の HMAC（API_KEY_PEPPER 由来・日ごとに違う値）。生の IP・鍵は持たない。
 * 保持は 8 日（log-retention の purge が消す。C2 の窓は 7 日）。
 */
export const decisionLookupCallers = pgTable(
  "decision_lookup_callers",
  {
    endpointId: uuid("endpoint_id").notNull(),
    /** UTC day, YYYY-MM-DD */
    day: text("day").notNull(),
    callerHash: text("caller_hash").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.endpointId, t.day, t.callerHash] }),
    index("decision_lookup_callers_day_idx").on(t.day),
  ],
);

/**
 * 製品定義書 §10（2026-09-02）: 訂正ログ。公開判定が後から変わったとき before/after を残す。
 *   dispute_remeasure   売り手異議の再測定で公開判定が覆った
 *   settlement_backfill 照合バックフィルで L1 の状態が確定した（settled / refuted）
 *   reverify            C4 再検証で覆った
 * 自社に不利な変更も同じ表に残す。消さない。
 */
export const correctionLog = pgTable(
  "correction_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** endpoint | purchase */
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    /** l0 | l1 | l2 | listing */
    level: text("level").notNull(),
    before: jsonb("before").notNull(),
    after: jsonb("after").notNull(),
    reason: text("reason").notNull(),
    disputeId: uuid("dispute_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("correction_log_subject_idx").on(t.subjectType, t.subjectId, t.createdAt),
    index("correction_log_created_idx").on(t.createdAt),
  ],
);

export const x402DailyMetrics = pgTable(
  "x402_daily_metrics",
  {
    /** UTC day, YYYY-MM-DD. */
    day: text("day").notNull(),
    /** CAIP-2 network of the endpoint probed/purchased ("unknown" when the catalog row declares none). */
    chain: text("chain").notNull(),
    l0Probes: integer("l0_probes").notNull().default(0),
    l0Pass: integer("l0_pass").notNull().default(0),
    l1Attempts: integer("l1_attempts").notNull().default(0),
    l1Settled: integer("l1_settled").notNull().default(0),
    /** USDC base units spent that day on that chain (signed attempts). */
    spentUnits: text("spent_units").notNull().default("0"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.day, t.chain] }),
    index("x402_daily_metrics_day_idx").on(t.day),
  ],
);

/**
 * registry_writes — オンチェーン検証レジストリ書込の冪等台帳（Phase 1.3）。
 *
 * ERC-8004 Validation Registry への (endpoint, level, result) 公開の記録。
 * request_hash（正規化JSONのkeccak256）が一意キーで、同じ測定を二度
 * オンチェーンへ書かない。書込はフラグOFFが既定（REGISTRY_WRITES_ENABLED・
 * ガス代が動くため承認後にON）。status: pending | submitted | confirmed |
 * failed。オンチェーンが落ちても検証フロー本体は止めない（graceful）。
 */
export const registryWrites = pgTable(
  "registry_writes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestHash: text("request_hash").notNull(),
    endpointId: uuid("endpoint_id").notNull(),
    /** ERC-8004 agent id the payee resolves to (the registry speaks agentId). */
    agentId: text("agent_id").notNull(),
    level: text("level").notNull(),
    /** 0..100 per ERC-8004 (0 = failed, 100 = passed). */
    response: integer("response").notNull(),
    evidenceUri: text("evidence_uri"),
    status: text("status").notNull().default("pending"),
    txHash: text("tx_hash"),
    /**
     * 失敗の理由（全文・300字で切る）。2026-09-03: 8/21 以来 14 件が全部 failed だったのに
     * 理由がどこにも残らず、調査をやり直すはめになった。status だけでは「何で落ちたか」が
     * 誰にも分からない。成功時は null。
     */
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("registry_writes_request_hash_unique").on(t.requestHash),
    index("registry_writes_endpoint_idx").on(t.endpointId),
  ],
);

/**
 * probe_contributions — 外部コントリビュータのL0観測（Phase 3.3 v0・既定OFF）。
 *
 * v0 は「署名付きで受け取り、保存する」だけ。公開 verdict へは一切混ぜない
 * ——公開判定は自前プローブの publishedVerdict のみが正典で、外部観測が
 * 判定へ効き始めるのは重み付け・評判設計（v1）とその監査を経てから。
 * 受理ゲート: CONTRIBUTIONS_ENABLED・EIP-191署名の実検証・IPレート制限。
 */
export const probeContributions = pgTable(
  "probe_contributions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    endpointId: uuid("endpoint_id").notNull(),
    /** 署名者（EVMアドレス小文字）。v0の身元はこれだけ——ステーク/評判はv1。 */
    submitter: text("submitter").notNull(),
    verdict: text("verdict").notNull(),
    httpStatus: integer("http_status"),
    latencyMs: integer("latency_ms"),
    /** 署名対象の正規化メッセージ原文（監査可能性——何に署名したかを残す）。 */
    message: text("message").notNull(),
    signature: text("signature").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("probe_contributions_endpoint_idx").on(t.endpointId, t.createdAt),
    index("probe_contributions_submitter_idx").on(t.submitter),
  ],
);

/**
 * ledger_anchors — 日次台帳のハッシュチェーン（TEE設計 Stage 0 / DD用資産固定）。
 *
 * その日の全 paid-attempt 行と L0 日次集計を正規化JSONに直列化した sha256 を
 * root_hash とし、prev_root と連鎖させる。「この記録がこの時点で存在した」を
 * 第三者が末尾から検算できる——過去行の書換えは以後の全rootを壊す。
 * anchored_tx はオンチェーンへ刻んだ時のtx（ANCHOR_WRITES_ENABLED・既定OFF・
 * 資金承認後）。rootの再計算手順は /observatory/methodology に公開する。
 */
/**
 * ledger_monthly_frozen — 締まった月の購入台帳凍結（F5・2026-11-27）。
 * scripts/monthly-freeze.ts が一度だけ INSERT する。日次 root は凍結の frozen_at 以降に
 * 封印する日だけ content_sha256 を 1 行足す。SQL: scripts/sql/2026-11-27-ledger-monthly-frozen.sql
 */
export const ledgerMonthlyFrozen = pgTable("ledger_monthly_frozen", {
  month: text("month").primaryKey(),
  periodStart: date("period_start", { mode: "string" }).notNull(),
  periodEndExclusive: date("period_end_exclusive", { mode: "string" }).notNull(),
  rowCount: integer("row_count").notNull(),
  contentSha256: text("content_sha256").notNull(),
  contentCsv: text("content_csv").notNull(),
  summaryJson: jsonb("summary_json").notNull(),
  frozenAt: timestamp("frozen_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * purchase_receipts — L1 購入 1 行ごとの Ed25519 署名つき受領証 purchase_receipt.v1（2026-11-30 A-L4）。
 * 追記だけ（本番は scripts/sql/2026-12-01-purchase-receipts.sql の trigger が UPDATE・DELETE と過去の issued_at を拒む）。
 * 行の状態が変わったら、前の受領証の receipt_sha256 を supersedes に入れた新しい受領証を足す。
 * 日次 root（anchors.ts）は、その UTC 日に issued_at がある受領証の receipt_sha256 を 1 行ずつ含む。
 */
export const purchaseReceipts = pgTable(
  "purchase_receipts",
  {
    receiptSha256: text("receipt_sha256").primaryKey(),
    purchaseId: uuid("purchase_id").notNull(),
    stateSha256: text("state_sha256").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    /** JCS(receipt)。署名したバイト列は PURCHASE_RECEIPT_PREFIX + この文字列。 */
    receiptJcs: text("receipt_jcs").notNull(),
    kid: text("kid").notNull(),
    sig: text("sig").notNull(),
    supersedes: text("supersedes"),
  },
  (t) => [
    index("purchase_receipts_purchase_issued_idx").on(t.purchaseId, t.issuedAt),
    index("purchase_receipts_issued_idx").on(t.issuedAt),
    uniqueIndex("purchase_receipts_chain_uq").on(t.purchaseId, sql`coalesce(${t.supersedes}, '')`),
  ],
);

export const ledgerAnchors = pgTable(
  "ledger_anchors",
  {
    /** UTC day, YYYY-MM-DD. PK＝1日1root。 */
    day: text("day").primaryKey(),
    rootHash: text("root_hash").notNull(),
    prevRoot: text("prev_root"),
    entryCount: integer("entry_count").notNull(),
    anchoredTx: text("anchored_tx"),
    /**
     * 封印したときの正規化ペイロード（root を計算したバイト列そのもの・2026-11-23）。
     * 封印の後に行が変わっても（決済の後追いの確定など）、この列から配れば誰でも root を検算できる。
     * 2026-11-23 より前に封印し、その後に行が変わった日は null（当時のバイト列は残っていない）。
     */
    sealedPayload: text("sealed_payload"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
);

/**
 * daily_record_signatures — 日次台帳行の ML-DSA-65 署名（2026-12-31）。追記だけ。
 * scripts/sql/2026-12-31-daily-record-signatures.sql
 */
export const dailyRecordSignatures = pgTable(
  "daily_record_signatures",
  {
    day: text("day").notNull(),
    alg: text("alg").notNull(),
    kid: text("kid").notNull(),
    message: text("message").notNull(),
    signature: text("signature").notNull(),
    signedAt: timestamp("signed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.day, t.alg], name: "daily_record_signatures_pkey" })],
);

/**
 * ledger_corrections — 台帳の訂正（2026-11-10 公平審査 3.8 の 6c）。追記だけ。
 *
 * 提案者は self（運用者のトークン）か third_party（許可したアドレスの EIP-191 署名）。
 * third_party の行は署名とアドレスを残し、GET を読んだ人が鍵なしで確かめ直せる。
 * 行を消す・書き換えるコードは無い。本番の表は scripts/sql/2026-11-10-ledger-corrections.sql
 * で作り、UPDATE と DELETE をトリガで拒む。
 */
export const ledgerCorrections = pgTable(
  "ledger_corrections",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    citedDay: text("cited_day").notNull(),
    /** 訂正が指す台帳の行（x402_l1_purchases.id）。日全体への訂正なら null（2026-11-11）。 */
    citedRowId: text("cited_row_id"),
    /** その行の、訂正を受け付けた時点の指紋。台帳から読む（anchors.ts の ledgerRowFingerprint）。 */
    priorRowSha256: text("prior_row_sha256"),
    note: text("note").notNull(),
    signerAddress: text("signer_address"),
    signature: text("signature"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("ledger_corrections_created_idx").on(t.createdAt)],
);

/**
 * verification_requests — 公開検証リクエストキュー v0（無償枠）。
 * 誰でも「このエンドポイントを測って」を積める。日次cronが未消化分を
 * L0 の優先対象に注入する。支払い優先枠（x402課金＝自社ドッグフード）は
 * self-listing 計画と統合して後日——このテーブルは今からそれを保持できる
 * よう paid/payment_ref を持つが、v0 では常に free。
 */
export const verificationRequests = pgTable(
  "verification_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    endpointId: uuid("endpoint_id").notNull(),
    requesterIp: text("requester_ip"),
    tier: text("tier").notNull().default("free"),
    paymentRef: text("payment_ref"),
    /** pending | probed | invalid */
    status: text("status").notNull().default("pending"),
    probedAt: timestamp("probed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("verification_requests_status_idx").on(t.status, t.createdAt),
    index("verification_requests_endpoint_idx").on(t.endpointId),
  ],
);

/**
 * disputes — 売り手の署名付き異議（中立性の制度化）。
 * endpoint の payTo を握る者だけが「この測定は違う」を申し立てられる
 * （EIP-191。Solana payTo の Ed25519 対応は後続）。受理と同時に自動で
 * L0 を再測定し、結果は通常の公開ゲートを通る——**申し立てで記録が消える
 * ことはない**。訂正も、訂正しない判断も、同じ重みで公開される。
 */
export const disputes = pgTable(
  "disputes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    endpointId: uuid("endpoint_id").notNull(),
    /** 申し立ての対象（l0 | l1 | listing）。 */
    subject: text("subject").notNull(),
    reason: text("reason").notNull(),
    /** 署名者（= endpoint payTo と一致することを検証済み）。 */
    signer: text("signer").notNull(),
    message: text("message").notNull(),
    signature: text("signature").notNull(),
    /** open | remeasured | closed */
    status: text("status").notNull().default("open"),
    /** 再測定した probe の verdict（公開ゲート適用前の生値）。 */
    remeasureVerdict: text("remeasure_verdict"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("disputes_endpoint_idx").on(t.endpointId, t.createdAt)],
);

/**
 * WO-8 (2026-11-30): anonymous written answers to the demand interview, from
 * /research/paying-sellers (RESEARCH_INTAKE=1). No name, email, IP or key is
 * stored. `answers` holds only the known question ids (src/lib/research/intake.ts).
 */
export const researchIntakeAnswers = pgTable("research_intake_answers", {
  id: uuid("id").defaultRandom().primaryKey(),
  answers: jsonb("answers").notNull(),
  quoteOk: boolean("quote_ok").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * MCP 経由の支払い承認依頼（2026-12-18）。vet402 は財布の鍵を持たない。人がブラウザ財布で EIP-3009 に署名し、
 * 署名入りの payment header を header_clear_at まで行に置き（store.ts）、
 * エージェントが payment header を売り手に付けて呼ぶ。SQL: scripts/sql/2026-12-18-payment-approval.sql
 */
export const paymentApprovalRequests = pgTable(
  "payment_approval_requests",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull().default("pending"),
    listingUrl: text("listing_url").notNull(),
    method: text("method").notNull(),
    network: text("network").notNull(),
    asset: text("asset").notNull(),
    amount: text("amount").notNull(),
    payTo: text("pay_to").notNull(),
    resource: jsonb("resource"),
    accepted: jsonb("accepted").notNull(),
    x402Version: integer("x402_version").notNull(),
    recommendation: text("recommendation"),
    checkAsOf: timestamp("check_as_of", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    payerAddress: text("payer_address"),
    paymentHeaderName: text("payment_header_name"),
    paymentHeaderValue: text("payment_header_value"),
    headerClearAt: timestamp("header_clear_at", { withTimezone: true }),
    /** Optional short note from the agent (display only, escaped on the approve page). */
    agentPurpose: text("agent_purpose"),
    retrievalTokenSha256: text("retrieval_token_sha256"),
    eip3009Nonce: text("eip3009_nonce"),
    actionTokenSha256: text("action_token_sha256"),
  },
  (t) => [
    index("payment_approval_requests_expires_idx")
      .on(t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
    index("payment_approval_requests_header_clear_idx")
      .on(t.headerClearAt)
      .where(sql`${t.status} = 'approved' AND ${t.paymentHeaderValue} IS NOT NULL`),
    index("payment_approval_requests_payer_approved_idx")
      .on(t.payerAddress, t.approvedAt)
      .where(sql`${t.status} = 'approved'`),
    check("payment_approval_requests_status_check", sql`${t.status} IN ('pending', 'expired', 'approved', 'rejected')`),
    check("payment_approval_requests_method_check", sql`${t.method} IN ('GET', 'POST')`),
    check(
      "payment_approval_requests_x402_version_check",
      sql`${t.x402Version} IN (1, 2)`,
    ),
  ],
);

/**
 * waitlist_entries — 有償面の意思表明の受け皿。
 * interest: premium_data | design_partner | other | seller_plan | risk_data。
 * 出品ホストは列を足さず、note の先頭行 `host=<hostname>` に入れる（集計用）。
 * 課金は経済化設計書の関門（§5）を通るまで開始しない。ここは需要の実在を
 * 数えるためだけの保存で、メール送信もしない（外部送信は承認事項）。
 */
export const waitlistEntries = pgTable(
  "waitlist_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull(),
    /** premium_data | design_partner | other | seller_plan | risk_data */
    interest: text("interest").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  // 2026-12-29: 同じ日・同じ host の二度押しだけを 1 行にまとめる。別の host と別の日の申し込みは残す。
  (t) => [
    uniqueIndex("waitlist_email_interest_host_day_unique").on(
      t.email,
      t.interest,
      sql`(CASE WHEN ${t.note} LIKE 'host=%' THEN split_part(${t.note}, chr(10), 1) ELSE '' END)`,
      sql`((${t.createdAt} AT TIME ZONE 'UTC')::date)`,
    ),
  ],
);

/**
 * 段 2「名前を取る」（2026-09-02 敵対的監査 F6 / F7）。endpoint 記録頁で、判定変更の
 * 通知（kind=notify）と記録への異議（kind=dispute）の email を受け取る。
 * 同一 email × endpoint × kind は 1 行（upsert）。IP は sha256 の先頭 32 桁のみ。
 * `last_verdict` は登録時点の公開判定で、notify-subscribers cron が現在値と比べる。
 * SQL: scripts/sql/2026-09-02-record-subscriptions.sql
 */
export const recordSubscriptions = pgTable(
  "record_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    endpointId: uuid("endpoint_id").notNull(),
    email: text("email").notNull(),
    /** notify | dispute */
    kind: text("kind").notNull(),
    /** dispute のみ必須（20〜2,000 字）。notify は null。 */
    reason: text("reason"),
    /** pass | fail | unverified — 登録（最終通知）時点の公開判定。 */
    lastVerdict: text("last_verdict").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    ipHash: text("ip_hash"),
    // 2026-09-28 監査: ダブルオプトイン。confirmed_at が NULL の行は pending で、
    // 通知は一切送らない（確認メール 1 通だけ）。生トークンは保存しない（sha256 のみ）。
    confirmTokenHash: text("confirm_token_hash"),
    /** 確認メールが実際に出た時刻。72 時間の有効期限の起点。NULL は未送信＝確定不能。 */
    confirmSentAt: timestamp("confirm_sent_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("record_subscriptions_endpoint_email_kind_unique").on(t.endpointId, t.email, t.kind),
    index("record_subscriptions_kind_idx").on(t.kind),
    index("record_subscriptions_confirm_token_hash_idx").on(t.confirmTokenHash),
  ],
);


/**
 * 2026-09-04 W15: `settlements` の日次集約。生行は直近 RAW_RETENTION_DAYS 日だけ残し、
 * それより古い UTC 日は「畳んで消す」——DELETE ... RETURNING を CTE に置いた
 * 単一文で移すので、1 件の決済が生行と集約の両方に載ることはない。
 * だからセンサスは「生行 ∪ 集約」を素直に足すだけでよく、cron がいつ走ったかに
 * 依存しない（未実行の日はまだ生行にある＝そのまま数えられる）。
 *
 * payer_id / payee_id / endpoint_id を鍵に持つのは、センサスの
 * count(DISTINCT payer_id) / unique payees / endpoints_with_real_settlement が
 * 集約からも**正確に**出るようにするため。集約は「行数を減らす」ためのもので、
 * 「答えを丸める」ためのものではない。
 *
 * 個々の tx_hash / raw jsonb は畳む時点で失われる（受領証は生行の窓の中だけ）。
 * SQL: scripts/sql/2026-09-04-w15.sql
 */
export const settlementDaily = pgTable(
  "settlement_daily",
  {
    /** UTC 日（coalesce(block_time, observed_at) の UTC 日付）。 */
    day: date("day", { mode: "string" }).notNull(),
    /** CAIP-2 */
    chain: text("chain").notNull(),
    payeeId: text("payee_id"),
    payerId: text("payer_id"),
    /** none | self_deal | circular | test | measurement */
    washFlag: text("wash_flag").notNull(),
    /** l1_purchase | payments_api | chain_index */
    source: text("source").notNull(),
    /** confirmed | probable | unmatched */
    attribution: text("attribution").notNull(),
    endpointId: uuid("endpoint_id"),
    resourceId: text("resource_id"),
    /** この鍵に畳まれた決済の件数。 */
    n: integer("n").notNull().default(0),
    /** base units の合計。数字でない amount は 0 として足す（畳む処理を落とさない）。 */
    amountSum: numeric("amount_sum").notNull().default("0"),
  },
  (t) => [
    // NULLS NOT DISTINCT: payee_id / endpoint_id / resource_id は NULL を取りうる。
    // 既定の NULL 相異では同じ鍵が重複行になり、畳み直しが冪等でなくなる。
    unique("settlement_daily_key")
      .on(t.day, t.chain, t.payeeId, t.payerId, t.washFlag, t.source, t.attribution, t.endpointId, t.resourceId)
      .nullsNotDistinct(),
    // day 単体の索引は置かない: settlement_daily_key の先頭列が day なので、
    // センサスの期間走査も保持期間の削除もその索引で足りる。
    // 2026-12-08 オーナー承認: GET /api/v1/after-pay/wallet の件数だけの日が payer_id で絞る（after-pay/wallet-month-deps.ts）。
    // 索引が無いと表を全件読む（本番 EXPLAIN 30〜130 ms）。本番には CREATE INDEX CONCURRENTLY で足した。
    index("settlement_daily_payer_day_idx").on(t.payerId, t.day),
    index("settlement_daily_endpoint_day_idx").on(t.endpointId, t.day),
    index("settlement_daily_payee_day_idx").on(t.payeeId, t.day),
  ],
);

/**
 * job_leases — cron バッチの排他リース（2026-08-24 監査）。src/lib/cron/lease.ts が
 * 単一文の upsert で取る。本番には scripts/sql/2026-08-24-job-leases.sql で作られて
 * いたが schema.ts に無く、`drizzle-kit push` が drop する状態だった（2026-09-04 監査 D・P1）。
 * 列の形は本番 `\d job_leases` と一致させてある。
 */
export const jobLeases = pgTable("job_leases", {
  name: text("name").primaryKey(),
  holder: uuid("holder").notNull(),
  acquiredAt: timestamp("acquired_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * runtime_flags — **再デプロイを待たずに効く運用フラグ**（2026-09-05 監査 P0）。
 *
 * いま入っているのは `l1_spending_halt` の 1 行だけ。L1 実購入を止める手段が
 * Vercel env の変更＋再デプロイしかなく、起動点が 4 つある状態は「停止できる」
 * とは言えなかった。env は設定であって操作卓ではないので、停止だけを DB の
 * 1 行へ出した。UPDATE 1 文で即時に効き、次の署名から止まる。
 *
 * 判定は src/lib/observatory/kill-switch.ts が持つ（fail-closed の分け方も
 * そこに書いてある）。切り替えは /api/admin/spending-halt。
 * SQL: scripts/sql/2026-09-05-runtime-flags.sql
 *
 * updated_at / updated_by / reason は履歴そのもの——誰がいつ何のために止めた・
 * 戻したかを、行が答えられる状態に保つ。
 */
/**
 * x402_discovery_payees — 決済索引が見る受取人のうち、カタログ（x402_endpoints）の外から来たもの（2026-09-15）。
 * PayAI facilitator の公開 discovery の Solana 受取人を入れる。カタログの総数・L0・L1 の候補には入らない。
 * 行は消さない。索引は last_seen_at が新しいものだけを読む（DISCOVERY_PAYEE_FRESH_DAYS）。
 * SQL: scripts/sql/2026-09-17-discovery-payees.sql（chain_seen_idx は本番に在る。宣言しないと drizzle-kit push が消す）
 */
export const x402DiscoveryPayees = pgTable(
  "x402_discovery_payees",
  {
    chain: text("chain").notNull(),
    payTo: text("pay_to").notNull(),
    source: text("source").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.chain, t.payTo, t.source] }),
    index("x402_discovery_payees_chain_seen_idx").on(t.chain, t.lastSeenAt),
  ],
);

/**
 * x402_l1_spend_pool_daily — L1 の共有の日次枠の、枠ごと・UTC 日ごとの支出（2026-11-02 資金経路の監査 H-1 と独立レビュー）。
 * pool は unproven（実績のない売り手全体）と over_dime（$0.10 を超える購入全体）、
 * own_chain（通算・固定 UTC 日）と own_chain:<endpoint id>（掲載ごと・同じ固定日）。
 * reserveSpend の 1 文の中で ON CONFLICT DO UPDATE ... WHERE する。行ロックのあとで最新の値を読み直すので、同時の予約でも
 * 上限（budget.ts）を超えない。台帳の合計を読むだけでは、互いの INSERT が見えない 2 文が超える。
 * 予約を戻しても（spent_units を 0 にしても）減らさない: 締まる側に倒れるだけ。unproven / over_dime は翌 UTC 日の別の行で元に戻る。
 * own_chain の 2 種は固定の日なので翌日には戻らない（通算は戻らず、掲載の行は 6 日で取り直せる）。
 * SQL: scripts/sql/2026-11-02-l1-spend-pool-daily.sql
 */
export const x402L1SpendPoolDaily = pgTable(
  "x402_l1_spend_pool_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    pool: text("pool").notNull(),
    spentUnits: numeric("spent_units").notNull().default("0"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.day, t.pool] })],
);

export const runtimeFlags = pgTable("runtime_flags", {
  name: text("name").primaryKey(),
  enabled: boolean("enabled").notNull(),
  reason: text("reason"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

/** MPP Solana replay guard for GET /api/v1/paid/check (2026-11-30). SQL: scripts/sql/2026-11-30-paid-check.sql */
export const mppUsedSignatures = pgTable("mpp_used_signatures", {
  signature: text("signature").primaryKey(),
  usedAt: timestamp("used_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 2026-12-14（特命A 案1）: 鍵なしの上限を超えた decision の MPP（Solana・先払い）で、判定を返せなかった支払い。
 * 申し出により手で返金する（自動では送金しない）。送金の前に refunded_at、後に refund_tx を埋める（INCIDENT_RUNBOOK.md §12）。
 * 返金前の行は、同じ支払いで答えを返した時に消える（ledger.ts takeMppUnusedPrepaid）。
 * SQL: scripts/sql/2026-12-14-mpp-unused-prepaid.sql
 */
export const mppUnusedPrepaid = pgTable("mpp_unused_prepaid", {
  signature: text("signature").primaryKey(),
  network: text("network").notNull(),
  payer: text("payer"),
  recipient: text("recipient").notNull(),
  amountAtomic: text("amount_atomic").notNull(),
  route: text("route").notNull(),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  refundedAt: timestamp("refunded_at", { withTimezone: true }),
  refundTx: text("refund_tx"),
});

/**
 * Paid routes and future anonymous overage revenue (2026-11-30). SQL: scripts/sql/2026-11-30-paid-check.sql
 * 2026-12-11 D1 B1: 一意キーは payment_key（network:payer:nonce）。payment_key が NULL の行どうしだけ tx で一意。
 * SQL: scripts/sql/2026-12-11-ledger-payment-key.sql
 */
export const x402OveragePayments = pgTable(
  "x402_overage_payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    settledAt: timestamp("settled_at", { withTimezone: true }).notNull().defaultNow(),
    network: text("network").notNull(),
    rail: text("rail").notNull(),
    payer: text("payer"),
    amountAtomic: text("amount_atomic").notNull(),
    tx: text("tx").notNull(),
    route: text("route").notNull(),
    isOwnWallet: boolean("is_own_wallet").notNull().default(false),
    paymentKey: text("payment_key"),
  },
  (t) => [
    uniqueIndex("x402_overage_payments_payment_key_uq").on(t.paymentKey).where(sql`${t.paymentKey} IS NOT NULL`),
    uniqueIndex("x402_overage_payments_tx_legacy_uq").on(t.tx).where(sql`${t.paymentKey} IS NULL`),
  ],
);

/**
 * payment_authorizations（2026-12-11 D1 B2）— 支払いの芯。1 つの EIP-3009 認可に 1 行。状態と遷移は
 * src/lib/payments/core/machine.ts。DELETE・TRUNCATE・後戻り・台帳なしの settled はトリガーで拒む（drizzle push では作られない。scripts/sql を順に流す）。
 * released → settling の例外は scripts/sql/2026-12-12-payment-core-released-resend.sql。
 * SQL: scripts/sql/2026-12-11-payment-core.sql
 */
export const paymentAuthorizations = pgTable(
  "payment_authorizations",
  {
    network: text("network").notNull(),
    payer: text("payer").notNull(),
    nonce: text("nonce").notNull(),
    rail: text("rail").notNull(),
    product: text("product").notNull(),
    facilitator: text("facilitator").notNull(),
    authHash: text("auth_hash").notNull(),
    payTo: text("pay_to").notNull(),
    asset: text("asset").notNull(),
    valueAtomic: numeric("value_atomic", { precision: 78, scale: 0 }).notNull(),
    validAfter: bigint("valid_after", { mode: "number" }),
    validBefore: bigint("valid_before", { mode: "number" }),
    bindingKind: text("binding_kind").notNull(),
    bindingValue: text("binding_value").notNull(),
    apiKeyId: uuid("api_key_id"),
    settleBody: text("settle_body"),
    origin: text("origin").notNull(),
    state: text("state").notNull(),
    settleCalls: integer("settle_calls").notNull().default(0),
    unresolvedCalls: integer("unresolved_calls").notNull().default(0),
    firstSentAt: timestamp("first_sent_at", { withTimezone: true }),
    facilitatorPaymentId: text("facilitator_payment_id"),
    facilitatorTx: text("facilitator_tx"),
    paymentResponse: text("payment_response"),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    tx: text("tx"),
    evidence: text("evidence"),
    chainConfirmedAt: timestamp("chain_confirmed_at", { withTimezone: true }),
    failureReason: text("failure_reason"),
    releaseReason: text("release_reason"),
    lastError: text("last_error"),
    lastChainCheckAt: timestamp("last_chain_check_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    fulfilledAt: timestamp("fulfilled_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "payment_authorizations_pkey", columns: [t.network, t.payer, t.nonce] }),
    index("payment_authorizations_open_idx").on(t.updatedAt).where(sql`${t.state} IN ('received', 'settling', 'pending', 'released')`),
    // Pro の開いた支払いは口座ごとに 1 つ。SQL: scripts/sql/2026-12-23-pro-one-open-per-account.sql
    uniqueIndex("payment_authorizations_one_open_pro_per_account")
      .on(t.bindingValue)
      .where(sql`${t.product} = 'pro_usdc' AND ${t.bindingKind} = 'account' AND ${t.state} IN ('received', 'settling', 'pending')`),
    check("payment_authorizations_rail_check", sql`${t.rail} IN ('x402_exact', 'mpp_push', 'mpp_pull')`),
    check("payment_authorizations_product_check", sql`${t.product} IN ('paid_check', 'pro_usdc', 'paid_find', 'invoice')`),
    check("payment_authorizations_facilitator_check", sql`${t.facilitator} IN ('cdp', 'circle', 'none')`),
    check("payment_authorizations_value_check", sql`${t.valueAtomic} > 0`),
    check("payment_authorizations_binding_kind_check", sql`${t.bindingKind} IN ('target', 'account', 'invoice')`),
    check("payment_authorizations_origin_check", sql`${t.origin} IN ('request', 'first_sight')`),
    check("payment_authorizations_state_check", sql`${t.state} IN ('received', 'settling', 'pending', 'released', 'settled', 'failed')`),
    check("payment_authorizations_settle_calls_check", sql`${t.settleCalls} BETWEEN 0 AND 4`),
    check("payment_authorizations_unresolved_calls_check", sql`${t.unresolvedCalls} >= 0`),
    check("payment_authorizations_evidence_check", sql`${t.evidence} IN ('chain_pair', 'facilitator_tx')`),
    check("payment_authorizations_failure_reason_check", sql`${t.failureReason} IN ('expired_unused', 'canceled', 'used_elsewhere')`),
    check(
      "payment_authorizations_evm_identity_check",
      sql`${t.network} NOT LIKE 'eip155:%' OR (${t.payer} ~ '^0x[0-9a-f]{40}$' AND ${t.nonce} ~ '^0x[0-9a-f]{64}$')`,
    ),
    check(
      "payment_authorizations_window_check",
      sql`${t.network} NOT LIKE 'eip155:%' OR (${t.validAfter} IS NOT NULL AND ${t.validBefore} IS NOT NULL AND ${t.validBefore} > ${t.validAfter})`,
    ),
    check("payment_authorizations_settled_tx_check", sql`(${t.state} = 'settled') = (${t.tx} IS NOT NULL)`),
    check("payment_authorizations_settled_check", sql`${t.state} <> 'settled' OR (${t.evidence} IS NOT NULL AND ${t.settledAt} IS NOT NULL)`),
    check("payment_authorizations_failed_check", sql`${t.state} <> 'failed' OR (${t.failureReason} IS NOT NULL AND ${t.failedAt} IS NOT NULL)`),
    check(
      "payment_authorizations_released_check",
      sql`${t.state} <> 'released' OR (${t.releaseReason} IS NOT NULL AND ${t.releasedAt} IS NOT NULL AND ${t.unresolvedCalls} = 0)`,
    ),
    check("payment_authorizations_lease_check", sql`(${t.state} = 'settling') = (${t.leaseToken} IS NOT NULL AND ${t.leaseUntil} IS NOT NULL)`),
    check("payment_authorizations_fulfilled_check", sql`${t.fulfilledAt} IS NULL OR ${t.state} IN ('settled', 'pending')`),
  ],
);

/**
 * invoices（2027-01-01 S7-1）— 店の請求。SQL: scripts/sql/2027-01-01-invoices.sql
 */
export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey(),
    sellerId: uuid("seller_id").notNull(),
    network: text("network").notNull(),
    asset: text("asset").notNull(),
    payTo: text("pay_to").notNull(),
    amountAtomic: numeric("amount_atomic", { precision: 78, scale: 0 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    boundPaymentKey: text("bound_payment_key"),
    paidTx: text("paid_tx"),
    paidPayer: text("paid_payer"),
    offerKid: text("offer_kid"),
    merchantText: text("merchant_text").notNull().default(""),
    refundTx: text("refund_tx"),
    cancelReason: text("cancel_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("invoices_bound_payment_key_uq").on(t.boundPaymentKey).where(sql`${t.boundPaymentKey} IS NOT NULL`),
    index("invoices_seller_status_expires_idx").on(t.sellerId, t.status, t.expiresAt),
    check("invoices_asset_lower", sql`${t.asset} = lower(${t.asset})`),
    check("invoices_pay_to_lower", sql`${t.payTo} = lower(${t.payTo})`),
    check("invoices_amount_check", sql`${t.amountAtomic} > 0`),
    check(
      "invoices_status_check",
      sql`${t.status} IN ('draft', 'open', 'settling', 'paid', 'expired', 'cancelled')`,
    ),
    check(
      "invoices_paid_fields_check",
      sql`(${t.status} = 'paid') = (${t.paidTx} IS NOT NULL AND ${t.paidPayer} IS NOT NULL AND ${t.boundPaymentKey} IS NOT NULL)`,
    ),
    check("invoices_open_no_bound_key", sql`${t.status} <> 'open' OR ${t.boundPaymentKey} IS NULL`),
    check("invoices_settling_has_bound_key", sql`${t.status} <> 'settling' OR ${t.boundPaymentKey} IS NOT NULL`),
    check(
      "invoices_cancelled_at_check",
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL AND ${t.cancelReason} IS NOT NULL)`,
    ),
    check("invoices_merchant_text_len", sql`char_length(${t.merchantText}) <= 2000`),
    check(
      "invoices_cancel_reason_check",
      sql`${t.cancelReason} IS NULL OR ${t.cancelReason} IN ('seller', 'wallet_blocked')`,
    ),
  ],
);

/** invoice_sweep_marks（2027-01-01 S7-1 r5）— 認可ごとの見回り印。SQL: scripts/sql/2027-01-01-invoices.sql */
export const invoiceSweepMarks = pgTable("invoice_sweep_marks", {
  paymentKey: text("payment_key").primaryKey(),
  lastSweepAt: timestamp("last_sweep_at", { withTimezone: true }).notNull(),
  terminalPaymentSeenAt: timestamp("terminal_payment_seen_at", { withTimezone: true }),
});

/** payment_resolve_runs（2026-12-11 D1 B2）— 解決の定時（B4）の 1 回ごとの記録。SQL: scripts/sql/2026-12-11-payment-core.sql */
export const paymentResolveRuns = pgTable("payment_resolve_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  ok: boolean("ok"),
  examined: integer("examined"),
  settled: integer("settled"),
  failed: integer("failed"),
  overdueUnknown: integer("overdue_unknown"),
  inflowUnmatched: integer("inflow_unmatched"),
  detail: jsonb("detail"),
});

/** Keyless decision free tier per IP per UTC day (2026-12-01). SQL: scripts/sql/2026-12-01-keyless-daily-usage.sql */
export const keylessDailyUsage = pgTable(
  "keyless_daily_usage",
  {
    ipHash: text("ip_hash").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    count: integer("count").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ipHash, t.day] })],
);

/**
 * decision_idempotency — /decision の Idempotency-Key（§9.3）で保存した応答（2026-09-04 監査 B・P2）。
 * 再送には**保存した応答をそのまま返す**（再計算しない）。key_hash は
 * sha256(apiKeyId|resource|role|payer|Idempotency-Key)。10 分 TTL、期限切れは purge-logs が消す。
 * 従来はプロセス内 Map だったので、Vercel の別インスタンスへ落ちた再送は毎回再計算していた。
 * SQL: scripts/sql/2026-09-04-w13-decision-idempotency.sql
 */
export const decisionIdempotency = pgTable(
  "decision_idempotency",
  {
    keyHash: text("key_hash").primaryKey(),
    body: jsonb("body").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("decision_idempotency_expires_idx").on(t.expiresAt)],
);

/**
 * tokyo_mutations / tokyo_mutation_log — ETHGlobal Tokyo 2026 の審査員ボタン（/tokyo・PLAN_v4.3 §3.7.1）。
 * src/app/api/tokyo/_lib/store.ts が1文ずつ読み書きする。本番へは会期中に DDL を1回だけ流す
 * （drizzle-kit push では流さない）。押した人は記録しない（IP も鍵も入れない）。
 *
 * tokyo_mutations は1行だけ（id = 1）。current_value は seller-d.eth の amount（'10000' / '10001'）、
 * generation は「戻す権利」を取るたび・変えるたびに進み、戻した結果が後から来た変更を上書きしないための番号。
 * reverting_until は戻す権利の期限（二重に戻す tx を打たない）。
 */
export const tokyoMutations = pgTable(
  "tokyo_mutations",
  {
    id: integer("id").primaryKey().default(1),
    currentValue: text("current_value").notNull(),
    generation: bigint("generation", { mode: "number" }).notNull().default(0),
    mutatedAt: timestamp("mutated_at", { withTimezone: true }),
    revertingUntil: timestamp("reverting_until", { withTimezone: true }),
    lastTx: text("last_tx"),
  },
  (t) => [check("tokyo_mutations_singleton", sql`${t.id} = 1`)],
);

export const tokyoMutationLog = pgTable("tokyo_mutation_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  fromValue: text("from_value").notNull(),
  toValue: text("to_value").notNull(),
  tx: text("tx"),
});

/**
 * client_usage_daily（2026-10-07・2026-10-11 に範囲を広げた）— 鍵なしの公開 API の呼び出し件数だけを、日・client・ルートごとに数える表。
 * 鍵なしの /api/v1/resolve と /api/v1/resources/{id}/decision で数える（src/lib/api/client-usage.ts）。
 * 10-07 は User-Agent が `vet402-hermes/` で始まる呼び出しだけ、10-11 からは鍵なしの呼び出しの全部
 * （client は少数の決まった名前: `vet402-hermes/<版>`・`vet402-sdk/<版>`・`vet402-mcp/<版>`・self-monitor・crawler・site・browser・other。
 * 数えるのは Authorization ヘッダが空で、200 を返した呼び出しだけ。
 * 2026-12-11 から、日の枠を超えた応答（レールがあれば HTTP 402、無ければ HTTP 429）も同じ表に client `keyless_daily_limit` で数える。IP は持たない）。
 * 鍵なしの呼び出しは api_usage に残らず、Vercel のログにも User-Agent が出ないため、他に数える場所が無い。
 *
 * 持つのは (UTC 日, client, ルート名, 件数) だけ。IP・URL・クエリ・鍵・resource_id・UA の生の文字列は持たない
 * （client は clientUsageLabel が選んだ名前で、UA の文字列は捨てる）。
 * 誰の呼び出しかを結び付ける材料が無いので保持期限は置かない。
 * SQL: scripts/sql/2026-10-07-client-usage-daily.sql
 */
export const clientUsageDaily = pgTable(
  "client_usage_daily",
  {
    /** UTC 日 */
    day: date("day", { mode: "string" }).notNull(),
    /** `vet402-hermes/0.1.0`・`self-monitor`・`browser` のような決まった名前（src/lib/api/client-usage.ts clientUsageLabel） */
    client: text("client").notNull(),
    /** resolve | decision */
    route: text("route").notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.client, t.route] })],
);

/**
 * client_usage_daily_network（2026-11-26）— 鍵なし公開 API の呼び出し件数を、日・client・ルート・network ごとに足す表。
 * client_usage_daily と同じ呼び出しを数えるが、endpoint の network が分かるときだけ 1 行増やす（src/lib/api/client-usage.ts）。
 * network は canonicalNetworkId 済みの CAIP-2。resource が引けない呼び出しは書かない。
 *
 * 持つのは (UTC 日, client, ルート名, network, 件数) だけ。IP・URL・クエリ・鍵・resource_id は持たない。
 * SQL: scripts/sql/2026-11-26-client-usage-daily-network.sql
 */
export const clientUsageDailyNetwork = pgTable(
  "client_usage_daily_network",
  {
    day: date("day", { mode: "string" }).notNull(),
    client: text("client").notNull(),
    route: text("route").notNull(),
    network: text("network").notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.client, t.route, t.network] })],
);

/**
 * client_usage_keyed_daily（2026-12-07）— 有効な鍵で 200 を返した呼び出しを、鍵なしと同じ client の名前で日次に数える
 * （src/lib/api/client-usage-keyed.ts）。migration は scripts/sql/2026-12-07-client-usage-keyed-paid.sql。
 * UA の生の文字列・IP・鍵の値の列は持たない。
 */
export const clientUsageKeyedDaily = pgTable(
  "client_usage_keyed_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    client: text("client").notNull(),
    route: text("route").notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.client, t.route] })],
);

/** api_key_entry（2026-12-07）— 鍵ごとの入口。記録を始めた後の最初の鍵つきの呼び出しの client と UTC 日（1 鍵 1 行）。 */
export const apiKeyEntry = pgTable(
  "api_key_entry",
  {
    apiKeyId: uuid("api_key_id").primaryKey(),
    client: text("client").notNull(),
    route: text("route").notNull(),
    firstDay: date("first_day", { mode: "string" }).notNull(),
  },
  (t) => [index("api_key_entry_first_day_idx").on(t.firstDay)],
);

/** client_usage_paid_daily（2026-12-07）— x402 / MPP で払われて答えた呼び出しの client ごとの件数と額（最小単位）。 */
export const clientUsagePaidDaily = pgTable(
  "client_usage_paid_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    client: text("client").notNull(),
    route: text("route").notNull(),
    rail: text("rail").notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
    amountAtomic: numeric("amount_atomic").notNull().default("0"),
  },
  (t) => [primaryKey({ columns: [t.day, t.client, t.route, t.rail] })],
);

/**
 * site_events_daily（2026-11-09）— 公開頁の閲覧とクリック系イベントを、日・イベント・頁グループ・参照元ラベルごとに数える表。
 * ブラウザは vet402.com 自身へ sendBeacon する（src/lib/analytics.ts）。サーバは src/lib/site-events.ts で集計する。
 * 第三者計装契約終了後、first-party で同じ用途の日次件数だけを持つ。
 *
 * 持つのは (UTC 日, event, path, source, 件数) だけ。IP・UA 文字列・生 URL・クエリ・cookie・識別子は持たない。
 * path は pathGroup が選んだ有限集合、source は sourceLabel が選んだ参照元ホストのグループ名。
 * 誰の操作か結び付ける材料が無いので保持期限は置かない。
 * SQL: scripts/sql/2026-11-09-site-events-daily.sql
 */
export const siteEventsDaily = pgTable(
  "site_events_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    event: text("event").notNull(),
    path: text("path").notNull(),
    source: text("source").notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.event, t.path, t.source] }), index("site_events_daily_day_idx").on(t.day)],
);

/**
 * seller_page_views_daily（2026-12-12）— /sellers/<host> の来訪を (UTC 日, host, 件数) だけで数える。
 * host は売り手の一覧（sellerHostIsListed）にあるものだけ。IP・User-Agent・ハッシュ・cookie は持たない。
 * site_events_daily の path 集計とは別。公開の API には出さない。
 * 保持は 400 日（log-retention の purge が消す）。
 * SQL: scripts/sql/2026-12-12-seller-page-views-daily.sql
 */
export const sellerPageViewsDaily = pgTable(
  "seller_page_views_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    host: text("host").notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.host] }), index("seller_page_views_daily_day_idx").on(t.day)],
);

/**
 * host_lookup_daily（2026-12-14）— 調べられた先の host ごとに、(UTC 日, host, 呼び手の種類, 件数) だけを足す。
 * 数える口は /api/v1/check・/check の頁・/api/v1/decision・/api/v1/resources/{id}/decision・MCP の url を受ける道具
 * （src/lib/api/host-lookup.ts）。host は censusHostSql と同じ規則。caller_kind は self-monitor・keyed・mcp・crawler・site・
 * browser・other の 7 語だけ。IP・その hash・URL のパス・クエリ・鍵 id・user_id は持たない。
 * SQL: scripts/sql/2026-12-14-host-lookup-daily.sql
 */
export const hostLookupDaily = pgTable(
  "host_lookup_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    host: text("host").notNull(),
    callerKind: text("caller_kind").notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ name: "host_lookup_daily_pk", columns: [t.day, t.host, t.callerKind] }),
    index("host_lookup_daily_host_day_idx").on(t.host, t.day),
  ],
);

/**
 * decision_usage_daily — 鍵ありの判定 API が 200 で答えた件数（count）と、一括 check で判定が付いた URL の数（batch_count）。日・鍵・チェーン。
 * 一括だけの日は count = 0 の行になる。判定 API の利用者を数える読み手は count > 0 で絞る。
 * api_usage の課金・上限とは別の表（あちらは触らない）。鍵を消しても残るよう外部キーは置かない。
 * 公開するときは鍵 id を出さない。公開値は decision_usage_monthly_published に一度固定する。
 * relation_snapshot は、アカウントや鍵を消すときにその時点の区分を残す。生きている鍵は NULL のまま、
 * 公開の区分は api_keys.owner_relation を読む（docs/operations/account-deletion.md）。
 * SQL: scripts/sql/2026-10-26-decision-usage-chain.sql
 */
export const decisionUsageDaily = pgTable(
  "decision_usage_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    apiKeyId: uuid("api_key_id").notNull(),
    chain: text("chain").notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
    batchCount: bigint("batch_count", { mode: "number" }).notNull().default(0),
    /** 鍵を消した時点の owner_relation。生きている鍵の行は NULL。 */
    relationSnapshot: text("relation_snapshot"),
    /** 鍵を消したあとの持ち主。鍵 1 本だけ消したときは user_id、アカウントを消したときはそのアカウントだけの新しい uuid。 */
    ownerSnapshot: uuid("owner_snapshot"),
  },
  (t) => [
    primaryKey({ name: "decision_usage_daily_pk", columns: [t.day, t.apiKeyId, t.chain] }),
    index("decision_usage_daily_chain_day_idx").on(t.chain, t.day),
    check(
      "decision_usage_daily_relation_snapshot_check",
      sql`${t.relationSnapshot} IS NULL OR ${t.relationSnapshot} IN ('self', 'related', 'external', 'prezenti_grantee')`,
    ),
  ],
);

/**
 * decision_usage_monthly_published — 締まった月の公開値を、最初の読み取りで固定する。
 * 翌月 3 日 00:00 UTC 以降にアプリが INSERT … ON CONFLICT DO NOTHING する。以後はこの表だけを読む。
 * relation は self / related / external / prezenti_grantee / unclassified。owners は持ち主の人数。calls は件数。
 * 公開の応答は、3 人未満と未分類の件数をこの表の外で落とす。
 * SQL: scripts/sql/2026-10-26-decision-usage-chain.sql
 */
export const decisionUsageMonthlyPublished = pgTable(
  "decision_usage_monthly_published",
  {
    month: date("month", { mode: "string" }).notNull(),
    chain: text("chain").notNull(),
    relation: text("relation").notNull(),
    owners: integer("owners").notNull(),
    calls: bigint("calls", { mode: "number" }).notNull(),
    hookCalls: bigint("hook_calls", { mode: "number" }).notNull().default(0),
    batchCalls: bigint("batch_calls", { mode: "number" }).notNull().default(0),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "decision_usage_monthly_published_pk",
      columns: [t.month, t.chain, t.relation],
    }),
    check(
      "decision_usage_monthly_published_relation_check",
      sql`${t.relation} IN ('self', 'related', 'external', 'prezenti_grantee', 'unclassified')`,
    ),
  ],
);

/**
 * hook_usage_daily — 鍵ありの POST /api/v1/check/presign が数える条件を満たした件数。日・鍵・チェーン。
 * SQL: scripts/sql/2026-12-24-hook-usage-daily.sql
 */
export const hookUsageDaily = pgTable(
  "hook_usage_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    apiKeyId: uuid("api_key_id").notNull(),
    chain: text("chain").notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
    relationSnapshot: text("relation_snapshot"),
    ownerSnapshot: uuid("owner_snapshot"),
  },
  (t) => [
    primaryKey({ name: "hook_usage_daily_pk", columns: [t.day, t.apiKeyId, t.chain] }),
    index("hook_usage_daily_chain_day_idx").on(t.chain, t.day),
    check(
      "hook_usage_daily_relation_snapshot_check",
      sql`${t.relationSnapshot} IS NULL OR ${t.relationSnapshot} IN ('self', 'related', 'external', 'prezenti_grantee')`,
    ),
  ],
);

/**
 * x402_payer_refund_transfers（2026-11-15）— payTo から vet402 の Base 支払元へ戻った USDC Transfer。
 * SQL: scripts/sql/2026-11-15-payer-refund-transfers.sql
 */
export const x402PayerRefundTransfers = pgTable(
  "x402_payer_refund_transfers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chain: text("chain").notNull(),
    txHash: text("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    fromAddress: text("from_address").notNull(),
    toAddress: text("to_address").notNull(),
    asset: text("asset").notNull(),
    amount: text("amount").notNull(),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    blockTime: timestamp("block_time", { withTimezone: true }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("x402_payer_refund_transfers_chain_tx_log_idx").on(t.chain, t.txHash, t.logIndex),
    index("x402_payer_refund_transfers_from_address_idx").on(t.fromAddress),
  ],
);

/** P2 争いの窓口: 買い手・売り手の署名した主張（履歴つき追記）。SQL: scripts/sql/2026-11-16-trade-claims.sql（本番適用 2026-11-16）。 */
export const tradeDisputeLegs = pgTable(
  "trade_dispute_legs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    tradeId: text("trade_id").notNull(),
    side: text("side").notNull(),
    chain: text("chain").notNull(),
    payer: text("payer").notNull(),
    receiver: text("receiver").notNull(),
    paymentInfoOperator: text("payment_info_operator").notNull(),
    signer: text("signer").notNull(),
    paymentTx: text("payment_tx").notNull(),
    delivery: text("delivery").notNull(),
    receivedBodySha256: text("received_body_sha256"),
    paymentSeen: text("payment_seen"),
    deliveredBodySha256: text("delivered_body_sha256"),
    sellerReceiptCommitment: text("seller_receipt_commitment"),
    sellerReceiptSignature: text("seller_receipt_signature"),
    sellerReceiptIssued: text("seller_receipt_issued"),
    commitment: text("commitment").notNull(),
    issued: text("issued").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("trade_dispute_legs_trade_side_issued_unique").on(t.tradeId, t.side, t.issued),
    index("trade_dispute_legs_trade_side_idx").on(t.tradeId, t.side),
    index("trade_dispute_legs_signer_accepted_idx").on(t.signer, t.acceptedAt),
    check("trade_dispute_legs_side_check", sql`${t.side} IN ('payer', 'seller')`),
    check("trade_dispute_legs_chain_check", sql`${t.chain} = 'eip155:84532'`),
    check("trade_dispute_legs_trade_id_check", sql`${t.tradeId} ~ '^0x[0-9a-f]{64}$'`),
  ],
);

export const tradeDisputeDayRoots = pgTable(
  "trade_dispute_day_roots",
  {
    day: date("day", { mode: "string" }).primaryKey(),
    rootHash: text("root_hash").notNull(),
    prevRoot: text("prev_root"),
    entryCount: integer("entry_count").notNull(),
    payload: text("payload").notNull(),
    sealedAt: timestamp("sealed_at", { withTimezone: true }).notNull(),
  },
  (t) => [check("trade_dispute_day_roots_hash_check", sql`${t.rootHash} ~ '^[0-9a-f]{64}$'`)],
);

/** Weekly salts for keyless caller hashing (H-1). SQL: scripts/sql/2026-11-16-keyless-callers-and-badge-fetches.sql */
export const keylessWeekSalts = pgTable("keyless_week_salts", {
  weekStart: date("week_start", { mode: "string" }).primaryKey(),
  salt: text("salt").notNull(),
});

/**
 * 鍵なし判定の日次分布（2026-12-12）。caller_hash = sha256(その日の塩 + IP)。IP は持たない。
 * 塩は UTC 日が変わると消す。回数の行は 90 日。SQL: scripts/sql/2026-12-12-keyless-caller-daily.sql
 */
export const keylessDecisionDaySalts = pgTable("keyless_decision_day_salts", {
  day: date("day", { mode: "string" }).primaryKey(),
  salt: text("salt").notNull(),
});

export const keylessDecisionCallerDays = pgTable(
  "keyless_decision_caller_days",
  {
    day: date("day", { mode: "string" }).notNull(),
    callerHash: text("caller_hash").notNull(),
    calls: integer("calls").notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.callerHash] })],
);

/** One row per caller hash per UTC day (no IP, no UA). */
export const keylessCallerDays = pgTable(
  "keyless_caller_days",
  {
    weekStart: date("week_start", { mode: "string" }).notNull(),
    callerHash: text("caller_hash").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    isReturning: boolean("is_returning").notNull().default(false),
    /** WO-1（2026-11-29）: その日の回数。上位1の占有率に使う。scripts/sql/2026-11-30-keyless-caller-calls.sql */
    calls: integer("calls").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.weekStart, t.callerHash, t.day] })],
);

/** Bloom positions carried into the next ISO week (bits only). */
export const keylessCarryBits = pgTable(
  "keyless_carry_bits",
  {
    weekStart: date("week_start", { mode: "string" }).notNull(),
    bit: integer("bit").notNull(),
  },
  (t) => [primaryKey({ columns: [t.weekStart, t.bit] })],
);

/** Closed ISO week rollups (counts only). */
export const keylessCallerWeekly = pgTable("keyless_caller_weekly", {
  weekStart: date("week_start", { mode: "string" }).primaryKey(),
  callers: integer("callers").notNull(),
  callers2plusDays: integer("callers_2plus_days").notNull(),
  returningWow: integer("returning_wow").notNull(),
  /** WO-1（2026-11-29）: 週の鍵なしの合計回数と、最も多く呼んだ1者の回数（名指しはしない）。古い週は null。 */
  totalCalls: integer("total_calls"),
  top1Calls: integer("top1_calls"),
  closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
});

/** Badge image fetches by referer host (D-R1). */
/** 2026-12-07: browser の鍵なし呼び出しの、呼んだ頁のホスト名の日次件数（scripts/sql/2026-12-07-client-referer-daily.sql）。 */
export const clientRefererDaily = pgTable(
  "client_referer_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    route: text("route").notNull(),
    refererHost: text("referer_host").notNull(),
    count: integer("count").notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.route, t.refererHost] })],
);

export const badgeFetchDaily = pgTable(
  "badge_fetch_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    refererHost: text("referer_host").notNull(),
    badgeKind: text("badge_kind").notNull(),
    fetches: integer("fetches").notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.refererHost, t.badgeKind] })],
);

/** NEAR AI TEE probe runs (keyless daily attestation). SQL: scripts/sql/2026-11-22-nearai-observatory.sql */
export const nearaiProbeRuns = pgTable("nearai_probe_runs", {
  id: serial("id").primaryKey(),
  runUuid: text("run_uuid").notNull().unique(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
  utcDay: date("utc_day", { mode: "string" }).notNull(),
  pccsUrl: text("pccs_url").notNull(),
  nearaiModelCount: integer("nearai_model_count").notNull(),
  gatewayOk: boolean("gateway_ok").notNull(),
  gatewayTcbStatus: text("gateway_tcb_status"),
  runStatus: text("run_status").notNull(),
  summaryJson: jsonb("summary_json").notNull(),
});

export const nearaiModelProbes = pgTable(
  "nearai_model_probes",
  {
    id: serial("id").primaryKey(),
    runId: integer("run_id")
      .notNull()
      .references(() => nearaiProbeRuns.id),
    utcDay: date("utc_day", { mode: "string" }).notNull(),
    modelId: text("model_id").notNull(),
    candidateCount: integer("candidate_count").notNull(),
    tcbStatus: text("tcb_status").notNull(),
    advisoryIdsJson: jsonb("advisory_ids_json").notNull(),
    gpuPass: boolean("gpu_pass").notNull(),
    publicStatus: text("public_status").notNull(),
    failureClass: text("failure_class"),
    rowSha256: text("row_sha256").notNull(),
    held: boolean("held").notNull().default(false),
    probedAt: timestamp("probed_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("nearai_model_probes_utc_day_idx").on(t.utcDay),
    index("nearai_model_probes_run_id_idx").on(t.runId),
    check("nearai_model_probes_hash_check", sql`${t.rowSha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const nearaiDayRoots = pgTable(
  "nearai_day_roots",
  {
    day: date("day", { mode: "string" }).primaryKey(),
    rootHash: text("root_hash").notNull(),
    prevRoot: text("prev_root"),
    entryCount: integer("entry_count").notNull(),
    payloadJson: text("payload_json").notNull(),
    sealedAt: timestamp("sealed_at", { withTimezone: true }).notNull(),
  },
  (t) => [check("nearai_day_roots_hash_check", sql`${t.rootHash} ~ '^[0-9a-f]{64}$'`)],
);

export const nearaiHeldTargets = pgTable("nearai_held_targets", {
  targetKey: text("target_key").primaryKey(),
  failureClass: text("failure_class").notNull(),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull(),
});

/** 払い手照合 cron の実行記録（監視用）。SQL: scripts/sql/2026-11-26-payer-reconcile.sql */
export const payerReconcileRuns = pgTable("payer_reconcile_runs", {
  id: serial("id").primaryKey(),
  ranAt: timestamp("ran_at", { withTimezone: true }).notNull(),
  ok: boolean("ok").notNull(),
  totalUnrecorded: integer("total_unrecorded").notNull(),
  totalPending: integer("total_pending").notNull(),
  windowFrom: timestamp("window_from", { withTimezone: true }).notNull(),
  windowTo: timestamp("window_to", { withTimezone: true }).notNull(),
  chainsJson: jsonb("chains_json").notNull(),
});

/**
 * safePay buyer reports (SAFE_PAY B4, 2026-12-06). One row per transaction whose EIP-712 receipt signature
 * checked and whose transaction was found on chain. No body, no payer. SQL: scripts/sql/2026-12-06-safepay-reports.sql
 * (not applied to production until the owner approves; the route answers 503 until then).
 */
export const safepayReports = pgTable(
  "safepay_reports",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    network: text("network").notNull(),
    txHash: text("tx_hash").notNull(),
    host: text("host").notNull(),
    resourceUrl: text("resource_url").notNull(),
    payTo: text("pay_to").notNull(),
    amount: text("amount").notNull(),
    delivered: boolean("delivered").notNull(),
    responseStatus: integer("response_status").notNull(),
    receiptSha256: text("receipt_sha256").notNull(),
    verifyMethod: text("verify_method").notNull(),
    chainBlock: text("chain_block"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("safepay_reports_tx_uq").on(t.network, t.txHash),
    index("safepay_reports_host_idx").on(t.host),
    check("safepay_reports_verify_method_check", sql`${t.verifyMethod} IN ('ecdsa', 'erc1271')`),
  ],
);

/**
 * Priority retest requests (SAFE_PAY C3, opened 2026-12-07). Since 2026-12-09 the intake inserts the row before settle as a
 * reservation (payment_ref = reserved:<from>:<nonce>), then swaps payment_ref to the settle tx in the same statement as its
 * x402_overage_payments row (src/lib/observatory/priority-retest.ts). SQL: scripts/sql/2026-12-06-safepay-reports.sql and
 * scripts/sql/2026-12-09-priority-retest-open-uq.sql (the partial unique index on open rows).
 */
/**
 * protect_outcomes — frozen OrderOutcomeReport 2.0.0 from Protect bridge (2026-12-18 trust layer P1a).
 * SQL: scripts/sql/2026-12-18-protect-outcomes.sql
 */
export const protectOutcomes = pgTable(
  "protect_outcomes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    type: text("type").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    paymentInfoHash: text("payment_info_hash").notNull(),
    itemIndex: integer("item_index"),
    batchId: integer("batch_id"),
    lane: text("lane").notNull(),
    chain: text("chain").notNull(),
    token: text("token").notNull(),
    receiver: text("receiver").notNull(),
    origin: text("origin").notNull(),
    amount: text("amount").notNull(),
    verdict: text("verdict").notNull(),
    reasonCodes: jsonb("reason_codes").notNull(),
    captureTxHash: text("capture_tx_hash"),
    voidTxHash: text("void_tx_hash"),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
    affiliated: boolean("affiliated").notNull(),
    keyId: text("key_id").notNull(),
    signature: text("signature").notNull(),
    bodyJcs: text("body_jcs").notNull(),
    ingestedAt: timestamp("ingested_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("protect_outcomes_idempotency_key_uq").on(t.idempotencyKey),
    index("protect_outcomes_origin_decided_idx").on(t.origin, t.decidedAt),
    index("protect_outcomes_payment_info_hash_idx").on(t.paymentInfoHash),
  ],
);

/** Operator-curated use_bucket tags for P2-2 get_price_reference (spec v2.2 §4.2). Untagged listings are left out of the cohort (no inference). */
export const x402EndpointCapabilityTags = pgTable(
  "x402_endpoint_capability_tags",
  {
    endpointId: uuid("endpoint_id").notNull(),
    useBucket: text("use_bucket").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("x402_endpoint_capability_tags_uq").on(t.endpointId, t.useBucket),
    index("x402_endpoint_capability_tags_bucket_idx").on(t.useBucket),
  ],
);

export const protectOutcomePayersInternal = pgTable(
  "protect_outcome_payers_internal",
  {
    outcomeId: uuid("outcome_id")
      .notNull()
      .references(() => protectOutcomes.id, { onDelete: "cascade" }),
    payerKey: text("payer_key").notNull(),
    resolution: text("resolution").notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("protect_outcome_payers_internal_outcome_uq").on(t.outcomeId),
    index("protect_outcome_payers_internal_payer_key_idx").on(t.payerKey),
  ],
);

/**
 * protect_terms_snapshot — signed Protect seller terms (S14 A2). Single row id = 1.
 * SQL: scripts/sql/2026-12-31-protect-terms-snapshot.sql
 */
export const protectTermsSnapshot = pgTable("protect_terms_snapshot", {
  id: integer("id").primaryKey().default(1),
  schemaVersion: integer("schema_version").notNull().default(1),
  acceptingNew: boolean("accepting_new").notNull().default(false),
  asOf: bigint("as_of", { mode: "number" }),
  validUntil: bigint("valid_until", { mode: "number" }),
  items: jsonb("items").notNull().default([]),
  originTrust: jsonb("origin_trust").notNull().default({}),
  firstFetchAt: timestamp("first_fetch_at", { withTimezone: true }),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  failStreak: integer("fail_streak").notNull().default(0),
  droppedCounts: jsonb("dropped_counts").notNull().default({}),
  alertSentAt: timestamp("alert_sent_at", { withTimezone: true }),
});

/**
 * protect_declaration_registrations — seller declaration.v2 acceptance criteria (P2-1).
 * SQL: scripts/sql/2026-12-19-protect-declarations.sql
 */
export const protectDeclarationRegistrations = pgTable(
  "protect_declaration_registrations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    type: text("type").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    origin: text("origin").notNull(),
    declarationHash: text("declaration_hash").notNull(),
    acceptance: jsonb("acceptance").notNull(),
    jsonSchema: jsonb("json_schema").notNull(),
    keyId: text("key_id").notNull(),
    signature: text("signature").notNull(),
    bodyJcs: text("body_jcs").notNull(),
    ingestedAt: timestamp("ingested_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("protect_declaration_registrations_idempotency_key_uq").on(t.idempotencyKey),
    index("protect_declaration_registrations_origin_hash_idx").on(t.origin, t.declarationHash, t.ingestedAt),
  ],
);

/** MCP funnel events (caller_hash + tool + time only). A tool_name with a slash is a step of a connection (src/lib/kpi/mcp-steps.ts). Purged after 35 days. SQL: scripts/sql/2026-12-18-protect-outcomes.sql */
export const funnelEvents = pgTable(
  "funnel_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    day: date("day", { mode: "string" }).notNull(),
    callerHash: text("caller_hash").notNull(),
    toolName: text("tool_name").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("funnel_events_day_caller_tool_idx").on(t.day, t.callerHash, t.toolName, t.occurredAt)],
);

export const priorityRetestRequests = pgTable(
  "priority_retest_requests",
  {
    id: uuid("id").primaryKey(),
    url: text("url").notNull(),
    method: text("method").notNull(),
    host: text("host").notNull(),
    network: text("network").notNull(),
    payTo: text("pay_to").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    l0DueAt: timestamp("l0_due_at", { withTimezone: true }).notNull(),
    l1DueAt: timestamp("l1_due_at", { withTimezone: true }).notNull(),
    l0DoneAt: timestamp("l0_done_at", { withTimezone: true }),
    l1DoneAt: timestamp("l1_done_at", { withTimezone: true }),
    l1PurchaseId: uuid("l1_purchase_id"),
    paymentRef: text("payment_ref"),
    status: text("status").notNull().default("pending"),
  },
  (t) => [
    index("priority_retest_requests_open_idx").on(t.status, t.l1DueAt),
    // 2026-12-09: 1 つの掲載（url・method）に開いた申し込み（pending・l0_done）は 1 つだけ。受け口は settle の前に予約の行を入れ、
    // この索引で同時の 2 つ目を払わせずに断る。SQL: scripts/sql/2026-12-09-priority-retest-open-uq.sql
    uniqueIndex("priority_retest_requests_open_uq")
      .on(t.url, t.method)
      .where(sql`${t.status} IN ('pending', 'l0_done')`),
    check("priority_retest_requests_method_check", sql`${t.method} IN ('GET', 'POST')`),
    check("priority_retest_requests_status_check", sql`${t.status} IN ('pending', 'l0_done', 'done', 'expired', 'refused')`),
  ],
);
