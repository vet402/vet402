import { normalizeFindBuySource, type FindBuySource } from "./find-buy-job.js";
import { gateFindBuyQuoteByLedger } from "./find-buy-ledger-gate.js";

export const QUOTE_TTL_MS = 10 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type FindBuyQuoteSelected = {
  url: string;
  host: string;
  amountMicros: string;
  payTo: string;
  network: string;
  asset: string;
};

export type FindBuyQuoteFile = {
  version: 1;
  quoteId: string;
  jobFingerprint: string;
  jobKey: string;
  payer: string;
  source: { kind: "q" | "url"; value: string };
  createdAtMs: number;
  expiresAtMs: number;
  consumed: boolean;
  selected: FindBuyQuoteSelected | null;
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const SELECTED_KEYS = new Set(["url", "host", "amountMicros", "payTo", "network", "asset"]);
const SOURCE_KEYS = new Set(["kind", "value"]);

function parseSelected(raw: unknown): FindBuyQuoteSelected | null {
  if (!isObject(raw)) return null;
  if (Object.keys(raw).some((k) => !SELECTED_KEYS.has(k))) return null;
  const { url, host, amountMicros, payTo, network, asset } = raw;
  if (
    typeof url !== "string"
    || typeof host !== "string"
    || typeof amountMicros !== "string"
    || typeof payTo !== "string"
    || typeof network !== "string"
    || typeof asset !== "string"
    || !/^[0-9]+$/.test(amountMicros)
  ) {
    return null;
  }
  return { url, host, amountMicros, payTo, network, asset };
}

const QUOTE_FILE_KEYS = new Set([
  "version",
  "quoteId",
  "jobFingerprint",
  "jobKey",
  "payer",
  "source",
  "createdAtMs",
  "expiresAtMs",
  "consumed",
  "selected",
]);

export function parseFindBuyQuoteFile(raw: unknown): FindBuyQuoteFile | null {
  if (!isObject(raw) || raw.version !== 1) return null;
  if (Object.keys(raw).some((k) => !QUOTE_FILE_KEYS.has(k))) return null;
  if (typeof raw.quoteId !== "string" || !UUID_RE.test(raw.quoteId)) return null;
  if (typeof raw.jobFingerprint !== "string" || typeof raw.jobKey !== "string") return null;
  if (typeof raw.payer !== "string" || typeof raw.createdAtMs !== "number" || typeof raw.expiresAtMs !== "number") {
    return null;
  }
  if (!Number.isFinite(raw.createdAtMs) || !Number.isFinite(raw.expiresAtMs)) return null;
  if (typeof raw.consumed !== "boolean") return null;
  if (!isObject(raw.source) || (raw.source.kind !== "q" && raw.source.kind !== "url")) return null;
  if (Object.keys(raw.source).some((k) => !SOURCE_KEYS.has(k))) return null;
  if (typeof raw.source.value !== "string") return null;
  const selected = raw.selected === null ? null : parseSelected(raw.selected);
  if (raw.selected !== null && selected === null) return null;
  return {
    version: 1,
    quoteId: raw.quoteId,
    jobFingerprint: raw.jobFingerprint,
    jobKey: raw.jobKey,
    payer: raw.payer,
    source: { kind: raw.source.kind, value: raw.source.value },
    createdAtMs: raw.createdAtMs,
    expiresAtMs: raw.expiresAtMs,
    consumed: raw.consumed,
    selected,
  };
}

export function validateQuoteId(id: string): boolean {
  return UUID_RE.test(id) && !id.includes("..") && !id.includes("/");
}

export type FindBuyQuoteStore = {
  write(quote: FindBuyQuoteFile): Promise<void>;
  read(quoteId: string): Promise<FindBuyQuoteFile | null>;
  markConsumed(quoteId: string): Promise<boolean>;
  claimForBuy(quoteId: string): Promise<FindBuyQuoteFile | null>;
  commitConsumed(quoteId: string): Promise<void>;
  abortClaim(quoteId: string): Promise<void>;
};

export function createFindBuyQuoteStore(spendDir: string): FindBuyQuoteStore {
  return {
    async write(quote) {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const dir = path.join(spendDir, "quotes");
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      if (process.platform !== "win32") {
        await fs.chmod(dir, 0o700);
      }
      const file = path.join(dir, `${quote.quoteId}.json`);
      await fs.writeFile(file, `${JSON.stringify(quote)}\n`, { mode: 0o600 });
    },
    async read(quoteId) {
      if (!validateQuoteId(quoteId)) return null;
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const file = path.join(spendDir, "quotes", `${quoteId}.json`);
      try {
        const text = await fs.readFile(file, "utf8");
        return parseFindBuyQuoteFile(JSON.parse(text));
      } catch {
        return null;
      }
    },
    async markConsumed(quoteId) {
      const quote = await this.claimForBuy(quoteId);
      if (quote === null) return false;
      await this.commitConsumed(quoteId);
      return true;
    },
    async claimForBuy(quoteId) {
      if (!validateQuoteId(quoteId)) return null;
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const dir = path.join(spendDir, "quotes");
      const claim = path.join(dir, `${quoteId}.claim`);
      const claimFresh = async () => {
        await fs.writeFile(claim, String(Date.now()), { flag: "wx", mode: 0o600 });
      };
      try {
        await claimFresh();
      } catch {
        try {
          const st = await fs.stat(claim);
          const writtenMs = Number(await fs.readFile(claim, "utf8"));
          const now = Date.now();
          if (
            now - st.mtimeMs > 60_000
            && Number.isFinite(writtenMs)
            && now - writtenMs > 60_000
          ) {
            const quotePeek = await this.read(quoteId);
            if (quotePeek !== null) {
              const gate = await gateFindBuyQuoteByLedger(spendDir, quotePeek.jobKey, quotePeek.createdAtMs);
              if (gate !== "allowed") return null;
            }
            await fs.unlink(claim);
            await claimFresh();
          } else return null;
        } catch {
          return null;
        }
      }
      const quote = await this.read(quoteId);
      if (quote === null || quote.consumed || Date.now() > quote.expiresAtMs) {
        await fs.unlink(claim).catch(() => {});
        return null;
      }
      const gate = await gateFindBuyQuoteByLedger(spendDir, quote.jobKey, quote.createdAtMs);
      if (gate !== "allowed") {
        await fs.unlink(claim).catch(() => {});
        return null;
      }
      return quote;
    },
    async commitConsumed(quoteId) {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const quote = await this.read(quoteId);
      if (quote !== null) await this.write({ ...quote, consumed: true });
      await fs.unlink(path.join(spendDir, "quotes", `${quoteId}.claim`)).catch(() => {});
    },
    async abortClaim(quoteId) {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      await fs.unlink(path.join(spendDir, "quotes", `${quoteId}.claim`)).catch(() => {});
    },
  };
}

export function quoteMatchesJob(quote: FindBuyQuoteFile, payer: string, source: FindBuySource): boolean {
  if (quote.payer.toLowerCase() !== payer.toLowerCase()) return false;
  const norm = normalizeFindBuySource(source);
  return quote.source.kind === norm.kind && quote.source.value === norm.value;
}