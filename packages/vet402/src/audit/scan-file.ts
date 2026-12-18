import { ruleMeta, type AuditSeverity } from "./catalog.js";

export type RawFinding = {
  id: string;
  line: number;
  excerpt: string;
};

const TESTNET_MARKERS =
  /eip155:84532|eip155:11155111|sepolia|base-sepolia|fuji|amoy|testnet|holesky|goerli|devnet/i;

const BURN_PAYTO = /payTo\s*:\s*["'`]0x0{40}["'`]|payTo\s*=\s*["'`]0x0{40}["'`]/i;

function lineExcerpt(lines: string[], line: number): string {
  const raw = lines[line - 1] ?? "";
  const t = raw.trim();
  return t.length > 120 ? `${t.slice(0, 117)}...` : t;
}

function push(out: RawFinding[], id: string, lines: string[], line: number): void {
  out.push({ id, line, excerpt: lineExcerpt(lines, line) });
}

function settleBeforeValidation(lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  const settleRe = /\b(settle|settlePayment)\s*\(/;
  const badStatusRe = /\b(status|sendStatus)\s*\(\s*(400|405|422)\b/;
  for (let i = 0; i < lines.length; i++) {
    if (!settleRe.test(lines[i])) continue;
    const settleLine = i + 1;
    for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
      if (badStatusRe.test(lines[j])) {
        push(out, "settle_before_validation", lines, settleLine);
        break;
      }
    }
  }
  return out;
}

function eip712ExtraMissing(relativePath: string, content: string, lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  if (/\.(test|spec)\.[cm]?[jt]sx?$|\.test\.py$/i.test(relativePath)) return out;
  if (!/eip155:/i.test(content) && !/network\s*:\s*["'`]eip155/i.test(content)) return out;
  const acceptsIdx = content.indexOf("accepts");
  if (acceptsIdx === -1) return out;
  const window = content.slice(acceptsIdx, acceptsIdx + 2500);
  if (/accepts:\s*z\./i.test(window.slice(0, 80))) return out;
  if (/build_payment_requirements/.test(content)) return out;
  if (/extra\s*:\s*\{[^}]*\bname\b[^}]*\bversion\b/is.test(window)) return out;
  if (/extra\s*:\s*\{[^}]*\bversion\b[^}]*\bname\b/is.test(window)) return out;
  const hasExplicitAmount =
    /\b(amount|maxAmountRequired|asset)\s*:/i.test(window) && !/\bprice\s*:/i.test(window);
  if (!hasExplicitAmount) return out;
  const line = content.slice(0, acceptsIdx).split("\n").length;
  push(out, "eip712_extra_missing", lines, line);
  return out;
}

function nonceReuseUnprotected(content: string, lines: string[]): RawFinding[] {
  if (!/\bsettle\s*\(/.test(content)) return [];
  const guards =
    /payment_already_used|usedNonces|nonceCache|seenNonces|used_nonces|usedAuthorization|Set\s*\(|new\s+Map\s*\(/i;
  if (guards.test(content)) return [];
  const idx = lines.findIndex((l) => /\bsettle\s*\(/.test(l));
  if (idx < 0) return [];
  return [{ id: "nonce_reuse_unprotected", line: idx + 1, excerpt: lineExcerpt(lines, idx + 1) }];
}

function isMiddlewareUseLine(line: string): boolean {
  if (/^\s*import\b/.test(line)) return false;
  return /paymentMiddleware|withX402|payment_middleware|x402ResourceServer/.test(line);
}

function resourceNotBound(content: string, lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  const manual402 = /\bstatus\s*\(\s*402/.test(content) || /\bres\.status\s*\(\s*402/.test(content);
  if (
    manual402 &&
    !/resource\s*[:=]/i.test(content) &&
    !/paymentMiddleware|withX402|payment_middleware/.test(content)
  ) {
    if (!/req\.(originalUrl|url|path)|request\.url|request\.nextUrl/.test(content)) {
      const line = lines.findIndex((l) => /status\s*\(\s*402|PaymentRequired/.test(l)) + 1;
      if (line > 0) push(out, "resource_not_bound", lines, line);
    }
  }
  return out;
}

function bodyBeforePaymentGate(content: string, lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  const payGate = lines.findIndex((l) => isMiddlewareUseLine(l));
  if (payGate >= 0) {
    const bodyReturn = lines.findIndex(
      (l, i) => i < payGate && /\bres\.(json|send)\s*\(/.test(l) && !/\/\/.*vet402-audit-ignore/.test(l),
    );
    if (bodyReturn >= 0 && bodyReturn < payGate) {
      push(out, "body_before_payment_gate", lines, bodyReturn + 1);
    }
  }
  out.push(...resourceNotBound(content, lines));
  return out;
}

function pricingFromRequest(lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  const re =
    /\b(payTo|maxAmountRequired|network|asset)\b\s*[=:]\s*[^;\n]*(req\.(body|query|params)|request\.(body|query)|Body\(|Query\()/i;
  const amountFromReq =
    /\bamount\b\s*[=:]\s*[^;\n]*(req\.(body|query|params)|request\.(body|query))/i;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/\/\/.*vet402-audit-ignore/.test(line)) continue;
    const window = lines.slice(Math.max(0, i - 8), i + 1).join("\n");
    if (!/accepts|paymentMiddleware|withX402|x402ResourceServer|RouteConfig|PaymentOption/.test(window)) continue;
    if (re.test(line) || amountFromReq.test(line)) {
      push(out, "pricing_from_request", lines, i + 1);
    }
  }
  return out;
}

function testnetLeftInConfig(content: string, lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  if (!TESTNET_MARKERS.test(content)) return out;
  if (/NODE_ENV\s*===?\s*["'`]test["'`]|pytest|TESTNET_ONLY/i.test(content)) return out;
  for (let i = 0; i < lines.length; i++) {
    if (TESTNET_MARKERS.test(lines[i])) {
      push(out, "testnet_left_in_config", lines, i + 1);
    }
  }
  return out;
}

const TRANSPORT_POST =
  /\/(messages|sse|health|webhook|webhooks|callback|admin)\b|handlePostMessage|transport\.handle/i;

function postInputUndeclared(content: string, lines: string[]): RawFinding[] {
  const hasPost =
    /\b(app|router)\.(post|all)\s*\(/i.test(content) ||
    /@app\.post\b/i.test(content) ||
    /methods\s*:\s*\[\s*["'`]POST["'`]/i.test(content) ||
    /export\s+(async\s+)?function\s+POST\b/.test(content);
  if (!hasPost) return [];
  if (!/paymentMiddleware|withX402|payment_middleware|x402ResourceServer/.test(content)) return [];
  if (/inputSchema|outputSchema|bazaar\.info\.input|"input"\s*:|'input'\s*:|input\s*:/.test(content)) return [];
  const idx = lines.findIndex((l) => {
    if (!/^\s*import\b/.test(l) && (/\bpost\s*\(/i.test(l) || /@app\.post/i.test(l) || /function\s+POST/.test(l))) {
      return !TRANSPORT_POST.test(l);
    }
    return false;
  });
  if (idx < 0) return [];
  const routeKey = lines[idx].match(/["'`](POST\s+[^"'`]+|\/[^"'`]+)["'`]/i)?.[1];
  if (routeKey && /paymentMiddleware|withX402/.test(content)) {
    const escaped = routeKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(escaped).test(content) && /input|body|schema/i.test(content)) return [];
  }
  return [{ id: "post_input_undeclared", line: idx + 1, excerpt: lineExcerpt(lines, idx + 1) }];
}

function resourceUrlMismatch(content: string, lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  const resourceRe = /resource\s*:\s*["'`]([^"'`]+)["'`]/g;
  const routeRe = /["'`](\/[^"'`?]+)["'`]\s*:\s*\{/g;
  const routes: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = routeRe.exec(content)) !== null) routes.push(m[1]);
  while ((m = resourceRe.exec(content)) !== null) {
    const resource = m[1];
    try {
      const path = new URL(resource, "https://example.com").pathname;
      if (routes.length > 0 && !routes.some((r) => r === path || resource.endsWith(r))) {
        const line = content.slice(0, m.index).split("\n").length;
        push(out, "resource_url_mismatch", lines, line);
      }
    } catch {
      /* ignore malformed resource */
    }
  }
  return out;
}

function facilitatorVerifyIgnored(content: string, lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/\.verify\s*\(/.test(line)) continue;
    if (/nacl|siwe|sign\.detached|detached\.verify|ownership-proof/i.test(line)) continue;
    const window = lines.slice(i, i + 12).join("\n");
    if (!/\bsettle\b|PAYMENT|x402|facilitat|paid\s*\(/i.test(window)) continue;
    if (!/isValid|valid\s*===?\s*true|success\s*===?\s*true/.test(window)) {
      push(out, "facilitator_verify_ignored", lines, i + 1);
    }
  }
  return out;
}

function settleFailureStillServes(lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/catch\s*\(/.test(lines[i])) continue;
    const window = lines.slice(i, Math.min(lines.length, i + 15)).join("\n");
  if (
    /settle/i.test(window) &&
    /\bres\.(json|send)\s*\(/.test(window) &&
    !/\bres\.status\s*\(\s*5/.test(window)
  ) {
      push(out, "settle_failure_still_serves", lines, i + 1);
    }
  }
  return out;
}

function validateBefore402(content: string, lines: string[]): RawFinding[] {
  const payIdx = lines.findIndex(
    (l) => isMiddlewareUseLine(l) || (!/^\s*import\b/.test(l) && /\bapp\.use\s*\(\s*paymentMiddleware/.test(l)),
  );
  const validateIdx = lines.findIndex(
    (l) =>
      !/^\s*import\b/.test(l) &&
      (/\bfunction\s+validate/i.test(l) ||
        /\b(validateBody|assertBody|checkBody|parseBody)\b/i.test(l) ||
        /\.(parse|safeParse)\s*\(/.test(l)),
  );
  if (payIdx < 0 || validateIdx < 0) return [];
  if (validateIdx < payIdx) {
    return [{ id: "validate_before_402", line: validateIdx + 1, excerpt: lineExcerpt(lines, validateIdx + 1) }];
  }
  return [];
}

function paytoBurn(lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (BURN_PAYTO.test(lines[i])) push(out, "payto_burn_or_zero", lines, i + 1);
  }
  return out;
}

function amountNotIntegerString(lines: string[]): RawFinding[] {
  const out: RawFinding[] = [];
  const re = /amount\s*:\s*["'`][0-9]*\.[0-9]+["'`]/;
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) push(out, "amount_not_integer_string", lines, i + 1);
  }
  return out;
}

export function scanFileContent(relativePath: string, content: string): RawFinding[] {
  const lines = content.split(/\r?\n/);
  const merged: RawFinding[] = [
    ...settleBeforeValidation(lines),
    ...eip712ExtraMissing(relativePath, content, lines),
    ...nonceReuseUnprotected(content, lines),
    ...bodyBeforePaymentGate(content, lines),
    ...pricingFromRequest(lines),
    ...testnetLeftInConfig(content, lines),
    ...postInputUndeclared(content, lines),
    ...resourceUrlMismatch(content, lines),
    ...facilitatorVerifyIgnored(content, lines),
    ...settleFailureStillServes(lines),
    ...validateBefore402(content, lines),
    ...paytoBurn(lines),
    ...amountNotIntegerString(lines),
  ];
  const seen = new Set<string>();
  return merged.filter((f) => {
    const key = `${f.id}:${f.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    if (!ruleMeta(f.id)) return false;
    void relativePath;
    return true;
  });
}

export function worstSeverity(ids: { id: string }[]): AuditSeverity | null {
  const order: AuditSeverity[] = ["high", "medium", "low"];
  for (const sev of order) {
    if (ids.some((f) => ruleMeta(f.id)?.severity === sev)) return sev;
  }
  return null;
}