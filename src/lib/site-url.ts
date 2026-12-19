// SITE_URL の正典（2026-08-13 監査是正）。
// 以前は https://agent-trust-tawny.vercel.app が6ファイルにハードコードされており、
// vet402.com への移行時に sitemap/robots/canonical/OG が旧ドメインを指し続けた。
// 対外出力に効く URL はすべてここから import する。同じ値を2箇所に書かない。
// NEXT_PUBLIC_ プレフィックスなのでクライアントコンポーネントからも参照できる
// （ビルド時にインライン化される）。Vercel 側の env 設定は不要 — フォールバックが本番値。
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vet402.com";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function originFromUrlString(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function envHttpsOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return originFromUrlString(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
}

function allowedOrigins(): Set<string> {
  const allowed = new Set<string>();
  const site = originFromUrlString(SITE_URL);
  if (site) allowed.add(site);
  for (const value of [
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
    process.env.NEXT_PUBLIC_VERCEL_URL,
    process.env.NEXT_PUBLIC_VERCEL_BRANCH_URL,
    process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL,
  ]) {
    const origin = envHttpsOrigin(value);
    if (origin) allowed.add(origin);
  }
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    allowed.add(`http://${host}`);
    allowed.add(`http://${host}:3000`);
  }
  return allowed;
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/** Keep a candidate origin only when it matches SITE_URL or a known preview host. */
export function allowedSiteOrigin(candidate: string | null | undefined): string {
  if (!candidate) return SITE_URL;
  const origin = originFromUrlString(candidate);
  if (!origin) return SITE_URL;
  if (origin.startsWith("http:") && !isLoopbackOrigin(origin)) return SITE_URL;
  if (allowedOrigins().has(origin)) return origin;
  return SITE_URL;
}

function firstHeaderValue(headers: Headers, name: string): string {
  return (headers.get(name) ?? "").split(",")[0]?.trim() ?? "";
}

/** Request host for issuance mail when the dashboard runs on a preview origin. */
export function requestOriginFromHeaders(headers: Headers): string {
  const host = firstHeaderValue(headers, "x-forwarded-host") || firstHeaderValue(headers, "host");
  if (!host) return SITE_URL;
  const proto = firstHeaderValue(headers, "x-forwarded-proto") || "https";
  if (proto !== "http" && proto !== "https") return SITE_URL;
  if (!/^[A-Za-z0-9.\-:[\]]+$/.test(host)) return SITE_URL;
  return allowedSiteOrigin(`${proto}://${host}`);
}
