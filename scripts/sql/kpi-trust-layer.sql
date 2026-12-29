-- Trust layer KPIs (P1a). Excludes self-monitor client labels and operator/own payers where noted.
-- Run against analytics DB; absent tables yield empty sets (views use null guards).

-- Discovery surface hits (30d): client_usage_daily discovery:* routes, excluding self-monitor.
CREATE OR REPLACE VIEW discovery_surface_hits_30d AS
SELECT coalesce(sum(count), 0)::bigint AS hits
FROM client_usage_daily
WHERE day >= (now() AT TIME ZONE 'utc')::date - 29
  AND route LIKE 'discovery:%'
  AND client <> 'self-monitor';

-- MCP funnel: find/check -> safe_pay_plan (same caller_hash, same day, tool order).
CREATE OR REPLACE VIEW find_to_plan_rate_30d AS
WITH ordered AS (
  SELECT day, caller_hash, tool_name, occurred_at,
         lag(tool_name) OVER (PARTITION BY day, caller_hash ORDER BY occurred_at) AS prev_tool
  FROM funnel_events
  WHERE day >= (now() AT TIME ZONE 'utc')::date - 29
    AND position('/' in tool_name) = 0
),
pairs AS (
  SELECT count(*) FILTER (
    WHERE prev_tool IN ('find_x402_sellers', 'check_x402_seller') AND tool_name = 'safe_pay_plan'
  )::numeric AS plan_after_find,
  count(*) FILTER (WHERE prev_tool IN ('find_x402_sellers', 'check_x402_seller'))::numeric AS find_checks
  FROM ordered
)
SELECT CASE WHEN find_checks > 0 THEN round(plan_after_find / find_checks, 6) ELSE null END AS rate
FROM pairs;

CREATE OR REPLACE VIEW plan_to_protect_pay_rate_30d AS
WITH ordered AS (
  SELECT day, caller_hash, tool_name, occurred_at,
         lag(tool_name) OVER (PARTITION BY day, caller_hash ORDER BY occurred_at) AS prev_tool
  FROM funnel_events
  WHERE day >= (now() AT TIME ZONE 'utc')::date - 29
    AND position('/' in tool_name) = 0
),
pairs AS (
  SELECT count(*) FILTER (WHERE prev_tool = 'safe_pay_plan' AND tool_name = 'protect_pay')::numeric AS protect_after_plan,
         count(*) FILTER (WHERE prev_tool = 'safe_pay_plan')::numeric AS plans
  FROM ordered
)
SELECT CASE WHEN plans > 0 THEN round(protect_after_plan / plans, 6) ELSE null END AS rate
FROM pairs;

-- 2.1.0 start triggers (null when no rows).
CREATE OR REPLACE VIEW kpi_contest_kind2_rate AS
SELECT CASE WHEN count(*) > 0 THEN avg(CASE WHEN kind = 2 THEN 1.0 ELSE 0.0 END) ELSE null END AS rate
FROM (
  SELECT null::int AS kind WHERE false
) t;

CREATE OR REPLACE VIEW kpi_bulk_snapshot_inquiries_30d AS
SELECT null::bigint AS inquiries;

CREATE OR REPLACE VIEW kpi_paid_seller_interest_ratio AS
SELECT null::numeric AS ratio;

CREATE OR REPLACE VIEW kpi_protect_settled_volume_usd_30d AS
SELECT null::numeric AS volume_usd;