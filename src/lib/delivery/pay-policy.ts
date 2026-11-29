// ============================================================
// 配達スナップショット → 支払い前ポリシー（F14）。DB は読まない。
// ============================================================
import { networkFilterIds } from "@/lib/observatory/chains";
import {
  DELIVERY_FEED_LICENSE,
  DELIVERY_FEED_LICENSE_URL,
  DELIVERY_FEED_METHOD_URL,
  DELIVERY_FEED_WINDOW_DAYS,
  type DeliveryFeedRow,
  type DeliveryFeedSnapshot,
} from "./sellers-feed";
import { effectiveMinDelivered, type PayPolicyQuery } from "./pay-policy-query";

export const PAY_POLICY_SPEC_VERSION = "draft-vet402-1";

export type PayPolicyAllowRow = {
  host: string;
  pay_to: string;
  network: string;
  max_amount: string;
  asset: string | null;
  record_url: string;
};

export type PayPolicyIntentPayload = {
  spec: "vet402-intent-policy";
  spec_version: typeof PAY_POLICY_SPEC_VERSION;
  as_of: string;
  window_days: number;
  method_url: string;
  license: string;
  license_url: string;
  allow_count: number;
  intent_review: {
    naturalLanguage: string;
    currency: "USDC";
    category: "x402-delivery-allowlist";
    hostAllowlist: string[];
  };
  allow: PayPolicyAllowRow[];
};

export type PayPolicyYamlModel = {
  as_of: string;
  window_days: number;
  method_url: string;
  spec: "pay-permissions";
  spec_version: typeof PAY_POLICY_SPEC_VERSION;
  origins: string[];
  networks: string[];
  max_payment: string | null;
  allow_any_asset: false;
  allow: PayPolicyAllowRow[];
};

function rowMatchesNetwork(row: DeliveryFeedRow, network: string): boolean {
  const ids = networkFilterIds(network);
  if (ids.length === 0) return false;
  const lower = ids.map((id) => id.toLowerCase());
  const catalog = (row.network ?? "").toLowerCase();
  if (lower.some((id) => id === catalog)) return true;
  return row.window_purchase_networks.some((p) => lower.includes(p.toLowerCase()));
}

function allowMatchesNetwork(allowNetwork: string, filterNetwork: string): boolean {
  const ids = networkFilterIds(filterNetwork);
  return ids.some((id) => id.toLowerCase() === allowNetwork.toLowerCase());
}

function capAmountUnits(units: string, maxAmountUsd: number | null): string {
  if (maxAmountUsd === null) return units;
  if (!/^\d{1,30}$/.test(units)) return units;
  const cap = BigInt(Math.floor(maxAmountUsd * 1_000_000));
  const observed = BigInt(units);
  return (observed < cap ? observed : cap).toString();
}

function compareAllow(a: PayPolicyAllowRow, b: PayPolicyAllowRow): number {
  const h = a.host.localeCompare(b.host);
  if (h !== 0) return h;
  const p = a.pay_to.localeCompare(b.pay_to);
  if (p !== 0) return p;
  const n = a.network.localeCompare(b.network);
  if (n !== 0) return n;
  return a.record_url.localeCompare(b.record_url);
}

function expandAllows(rows: DeliveryFeedRow[], query: PayPolicyQuery): PayPolicyAllowRow[] {
  const out: PayPolicyAllowRow[] = [];
  for (const row of rows) {
    const host = row.host;
    for (const hint of row.policy_allows) {
      if (query.network && !allowMatchesNetwork(hint.network, query.network)) continue;
      out.push({
        host,
        pay_to: hint.pay_to,
        network: hint.network,
        max_amount: capAmountUnits(hint.max_amount_units, query.maxAmountUsd),
        asset: hint.asset,
        record_url: row.record_url,
      });
    }
  }
  out.sort(compareAllow);
  return out;
}

function filterPolicyRows(snapshot: DeliveryFeedSnapshot, query: PayPolicyQuery): DeliveryFeedRow[] {
  const minDelivered = effectiveMinDelivered(query);
  let rows = snapshot.rows.filter((r) => r.delivered_30d >= minDelivered && r.policy_allows.length > 0);
  if (query.network) rows = rows.filter((r) => rowMatchesNetwork(r, query.network!));
  return rows;
}

function maxPaymentUsdString(allows: PayPolicyAllowRow[], query: PayPolicyQuery): string | null {
  if (query.maxAmountUsd !== null) return `$${query.maxAmountUsd.toFixed(2)}`;
  let max = 0n;
  for (const a of allows) {
    if (!/^\d{1,30}$/.test(a.max_amount)) continue;
    const u = BigInt(a.max_amount);
    if (u > max) max = u;
  }
  if (max === 0n) return null;
  const usd = Number(max) / 1_000_000;
  return `$${usd.toFixed(2)}`;
}

export function buildPayPolicyIntent(snapshot: DeliveryFeedSnapshot, query: PayPolicyQuery): PayPolicyIntentPayload {
  const allow = expandAllows(filterPolicyRows(snapshot, query), query);
  const hosts = [...new Set(allow.map((a) => a.host))].sort((a, b) => a.localeCompare(b));
  return {
    spec: "vet402-intent-policy",
    spec_version: PAY_POLICY_SPEC_VERSION,
    as_of: snapshot.as_of,
    window_days: DELIVERY_FEED_WINDOW_DAYS,
    method_url: DELIVERY_FEED_METHOD_URL,
    license: DELIVERY_FEED_LICENSE,
    license_url: DELIVERY_FEED_LICENSE_URL,
    allow_count: allow.length,
    intent_review: {
      naturalLanguage:
        "draft: Allow x402 payments to hosts and pay_to addresses where vet402 recorded delivery in the published window.",
      currency: "USDC",
      category: "x402-delivery-allowlist",
      hostAllowlist: hosts,
    },
    allow,
  };
}

export function buildPayPolicyYamlModel(snapshot: DeliveryFeedSnapshot, query: PayPolicyQuery): PayPolicyYamlModel {
  const allow = expandAllows(filterPolicyRows(snapshot, query), query);
  const origins = [...new Set(allow.map((a) => `https://${a.host}`))].sort((a, b) => a.localeCompare(b));
  const networks = [...new Set(allow.map((a) => a.network))].sort((a, b) => a.localeCompare(b));
  return {
    spec: "pay-permissions",
    spec_version: PAY_POLICY_SPEC_VERSION,
    as_of: snapshot.as_of,
    window_days: DELIVERY_FEED_WINDOW_DAYS,
    method_url: DELIVERY_FEED_METHOD_URL,
    origins,
    networks,
    max_payment: maxPaymentUsdString(allow, query),
    allow_any_asset: false,
    allow,
  };
}

function yamlQuote(s: string): string {
  if (/^[a-zA-Z0-9_\-./:@]+$/.test(s)) return s;
  return JSON.stringify(s);
}

function yamlScalar(key: string, value: string | number | boolean | null): string {
  if (value === null) return `${key}: null`;
  if (typeof value === "boolean") return `${key}: ${value ? "true" : "false"}`;
  if (typeof value === "number") return `${key}: ${value}`;
  return `${key}: ${yamlQuote(String(value))}`;
}

export function serializePayPermissionsYaml(model: PayPolicyYamlModel): string {
  const lines: string[] = [
    "# vet402 delivery-derived pay permissions (draft). See https://github.com/vet402/vet402/blob/main/docs/pay-permissions-policy.md",
    yamlScalar("spec", model.spec),
    yamlScalar("spec_version", model.spec_version),
    yamlScalar("as_of", model.as_of),
    yamlScalar("window_days", model.window_days),
    yamlScalar("method_url", model.method_url),
    "origins:",
    ...(model.origins.length ? model.origins.map((o) => `  - ${yamlQuote(o)}`) : ["  []"]),
    "networks:",
    ...(model.networks.length ? model.networks.map((n) => `  - ${yamlQuote(n)}`) : ["  []"]),
    yamlScalar("max_payment", model.max_payment),
    yamlScalar("allow_any_asset", model.allow_any_asset),
    "allow:",
  ];
  if (model.allow.length === 0) {
    lines.push("  []");
  } else {
    for (const a of model.allow) {
      lines.push("  -");
      lines.push(`    host: ${yamlQuote(a.host)}`);
      lines.push(`    pay_to: ${yamlQuote(a.pay_to)}`);
      lines.push(`    network: ${yamlQuote(a.network)}`);
      lines.push(`    max_amount: ${yamlQuote(a.max_amount)}`);
      if (a.asset) lines.push(`    asset: ${yamlQuote(a.asset)}`);
      lines.push(`    record_url: ${yamlQuote(a.record_url)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
