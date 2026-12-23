-- Seller-plan: distinguish browser-only refusals from API refusals that may settle after an open payment closes.
-- Additive only.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-23-seller-plan-refused-api-follow-up.sql

ALTER TABLE seller_plan_browser_refused_nonces
  ADD COLUMN IF NOT EXISTS api_may_settle_later boolean NOT NULL DEFAULT false;