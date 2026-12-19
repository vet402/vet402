# Price reference: `x402_endpoint_capability_tags` (2026-12-19)

Operator steps for the curated `use_bucket` tags that feed `get_price_reference` and `GET /api/v1/price-reference`.
No charge. Signed prices use operator tags. Untagged listings are not inferred and stay out of the signed cohort (推定しない).
`protect_pass_rate_30d` is null in the first release because Protect outcome rows do not yet carry `use_bucket` (Protect 率は null).

## Before deploy

When the table is missing (`42P01`), `loadBucketAggregate` fails and the HTTP route returns 503 `temporarily_unavailable`. vet402 does not sign an empty cohort for a missing table (`src/lib/price-reference/query.ts`). Apply the DDL before serving price reference in production.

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

- An empty table is a measured zero. Tagged `listings_n` is 0, status is `insufficient_sample`, and the body is signed.
- To curate a listing, insert `(endpoint_id, use_bucket)` where `use_bucket` is one of the tags in `src/lib/discovery/capability-tags.ts`.
- A listing enters the signed cohort when it has the requested `use_bucket` tag. Untagged listings stay out even when the URL or description would look like that bucket (推定しない).
- `protect_pass_rate_30d` stays null in this first release (Protect 率は null).

## Rollback

The table has no FK from other tables. Dropping it makes the tag read fail with `42P01`, and the API returns 503:

```sh
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "DROP TABLE IF EXISTS x402_endpoint_capability_tags;"
```

Drop the table after deploy rollback, or when curated tags are abandoned on purpose. Do not drop it while the route is live.
