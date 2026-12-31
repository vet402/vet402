import type { RelayFetch } from "@/lib/protect-signup/relay";
import { readCappedText, PROTECT_SIGNUP_RELAY_TIMEOUT_MS } from "@/lib/protect-signup/relay";
import { timeoutSignal } from "@/lib/util/timeout-signal";

export type ProtectRegistrationView = {
  registered: boolean;
  deliveryKey: string | null;
  declarationCount: number;
};

export type SnapshotRead =
  | { ok: true; view: ProtectRegistrationView }
  | { ok: false; reason: "unconfigured" | "failed" };

const SNAPSHOT_MAX = 2_097_152;

function inlineSnapshotJson(): string | null {
  const inline = process.env.PROTECT_REGISTRY_SNAPSHOT_JSON?.trim();
  return inline || null;
}

function snapshotUrlFromEnv(): string | null {
  const url = process.env.PROTECT_REGISTRY_SNAPSHOT_URL?.trim();
  return url || null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function activeDeclarationCount(declarations: unknown): number {
  if (!Array.isArray(declarations)) return 0;
  let n = 0;
  for (const d of declarations) {
    if (typeof d !== "object" || d === null) continue;
    const s = (d as { supersededAt?: unknown }).supersededAt;
    if (s === undefined || s === null) n += 1;
  }
  return n;
}

export async function readProtectRegistration(
  origin: string,
  deps: { fetch?: RelayFetch; snapshotUrl?: string | null; timeoutMs?: number } = {},
): Promise<SnapshotRead> {
  const fetchImpl = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? PROTECT_SIGNUP_RELAY_TIMEOUT_MS;
  let text: string | null = null;
  try {
    const envInline = deps.snapshotUrl === undefined ? inlineSnapshotJson() : null;
    const inline = envInline;
    if (inline) {
      text = inline.length > SNAPSHOT_MAX ? null : inline;
    } else {
      const url = deps.snapshotUrl !== undefined ? deps.snapshotUrl : snapshotUrlFromEnv();
      if (!url) return { ok: false, reason: "unconfigured" };
      const res = await fetchImpl(url, {
        redirect: "error",
        signal: timeoutSignal(timeoutMs),
      });
      if (!res.ok) return { ok: false, reason: "failed" };
      text = await readCappedText(res, SNAPSHOT_MAX);
    }
    if (text === null) return { ok: false, reason: "failed" };
    const doc = JSON.parse(text) as unknown;
    if (!isPlainObject(doc)) return { ok: false, reason: "failed" };
    if (!Array.isArray(doc.items)) return { ok: false, reason: "failed" };
    const items = doc.items;
    const row = items.find(
      (it) => typeof it === "object" && it !== null && (it as { origin?: string }).origin === origin,
    ) as { deliveryKey?: string; declarations?: unknown } | undefined;
    if (!row) {
      return { ok: true, view: { registered: false, deliveryKey: null, declarationCount: 0 } };
    }
    return {
      ok: true,
      view: {
        registered: true,
        deliveryKey: typeof row.deliveryKey === "string" ? row.deliveryKey : null,
        declarationCount: activeDeclarationCount(row.declarations),
      },
    };
  } catch {
    return { ok: false, reason: "failed" };
  }
}