# Price reference: `x402_endpoint_capability_tags` (2026-12-19)

Operator steps for the curated `use_bucket` tags that feed `get_price_reference` and `GET /api/v1/price-reference`.
No charge, no MCP behavior change beyond bucket assignment. Until this table exists, vet402 keeps answering from URL inference only.

## Before deploy

When the table is missing (`42P01`), `loadBucketAggregate` answers from URL inference only. Other tag read failures disable inference until reads succeed again, so signed `price_usd` is not built from guessed buckets (`src/lib/price-reference/query.ts`). Apply the DDL before relying on operator-curated tags in production.

## Apply the table (owner approval first)

Drizzle schema: `x402EndpointCapabilityTags` in `src/lib/db/schema.ts` (comment points at this SQL file).
DDL: `scripts/sql/2026-12-19-price-reference-capability-tags.sql` (`CREATE TABLE IF NOT EXISTS`, safe to re-run).

Run from a clean checkout of the commit that ships the code, so the SQL file matches what deploys:

```sh
git fetch origin && git worktree add --detach /tmp/vet402-cap-tags origin/main && cd /tmp/vet402-cap-tags
git log -1 --format='%H %cs' -- scripts/sql/2026-12-19-price-reference-capability-tags.sql

# 1) Confirm database target. Stop unless current_database() is the production name you expect.
psql "$DATABASE_URL" -X -A -t -c "SELECT current_database(), current_user, inet_server_addr();"

# 2) Apply (single transaction, ON_ERROR_STOP).
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-19-price-reference-capability-tags.sql

# 3) Confirm table and indexes.
psql "$DATABASE_URL" -X -c "\d x402_endpoint_capability_tags"
```

When finished: `cd - && git worktree remove /tmp/vet402-cap-tags`.

## After apply

- Rows are optional. An empty table does not break the API: inference still assigns buckets.
- To curate a listing, insert `(endpoint_id, use_bucket)` where `use_bucket` is one of the 16 tags in `src/lib/discovery/capability-tags.ts`.
- When an endpoint has any curated tag rows, inference is disabled for that listing. It is included only if the requested `use_bucket` is among those tags. Listings tagged for other buckets only are excluded even when the URL would infer the requested bucket.

## Rollback

The table has no FK from other tables. Dropping it reverts to inference-only behavior:

```sh
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "DROP TABLE IF EXISTS x402_endpoint_capability_tags;"
```

Only drop after deploy rollback or when intentionally abandoning curated tags.