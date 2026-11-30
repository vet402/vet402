// Offline check of a vet402 purchase_receipt.v1. No network, no npm packages: node:crypto and node:fs only.
//
// Usage (Node 22.18 or later runs .ts directly):
//   node scripts/verify-receipt.ts --receipt receipt.json --jwks vet402-keys.json
//   node scripts/verify-receipt.ts --receipt receipt.json --jwks vet402-keys.json \
//     --day-payload day.txt --prev-root <hex or genesis> --root <hex>
//
// receipt.json is one receipt object (from GET /api/v1/receipts/{purchase_id} "current", or one line of
// /data/receipts/YYYY-MM-DD.jsonl). vet402-keys.json is https://vet402.com/.well-known/vet402-keys.json saved
// earlier. day.txt is the response body of GET /api/v1/observatory/anchors/day?day=<anchor.day>, saved as raw
// bytes (curl -o day.txt). root and prev-root are that day's rootHash and prevRoot from GET /api/v1/observatory/anchors.
//
// Exit code 0 when every requested check passes, 1 otherwise. One line per check on stdout.
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";

const PREFIX = "vet402-purchase-receipt.v1.";
const TERMS_SCHEME = "x402-terms.v1";
const LINE_PREFIX = "purchase-receipt:v1:";

// RFC 8785 JCS, the same rules as src/lib/signing/jcs.ts.
function jcs(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number");
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => (v === undefined ? "null" : jcs(v))).join(",") + "]";
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
    keys.sort((a, b) => {
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i += 1) {
        const d = a.charCodeAt(i) - b.charCodeAt(i);
        if (d !== 0) return d;
      }
      return a.length - b.length;
    });
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + jcs(obj[k])).join(",") + "}";
  }
  throw new Error("unsupported value");
}

function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

type Receipt = Record<string, unknown> & { resource_key: string; terms_hash: string };
type Jwk = { kid: string; kty: string; crv: string; x: string };

function main(): number {
  const receiptPath = arg("receipt");
  const jwksPath = arg("jwks");
  if (!receiptPath || !jwksPath) {
    console.error("usage: node scripts/verify-receipt.ts --receipt <file> --jwks <file> [--day-payload <file> --prev-root <hex|genesis> --root <hex>]");
    return 2;
  }
  const doc = JSON.parse(readFileSync(receiptPath, "utf8")) as {
    receipt: Receipt;
    receipt_sha256?: string;
    signature: { alg: string; kid: string; value: string };
  };
  const jwks = JSON.parse(readFileSync(jwksPath, "utf8")) as { keys: Jwk[] };
  let ok = true;
  const report = (name: string, pass: boolean, detail: string) => {
    console.log(`${pass ? "PASS" : "FAIL"} ${name} ${detail}`);
    if (!pass) ok = false;
  };

  const signedText = PREFIX + jcs(doc.receipt);
  const receiptSha = sha256(Buffer.from(signedText, "utf8"));
  report("receipt_sha256", doc.receipt_sha256 === undefined || doc.receipt_sha256 === receiptSha, receiptSha);

  const r = doc.receipt;
  const terms =
    `${TERMS_SCHEME}:` +
    sha256(
      Buffer.from(
        jcs({
          v: TERMS_SCHEME,
          resource_key: r.resource_key,
          method: r.method,
          network: r.network,
          asset: r.asset,
          scheme: r.scheme,
          amount: r.amount_quoted,
          pay_to: r.pay_to,
        }),
        "utf8",
      ),
    );
  report("terms_hash", terms === r.terms_hash, terms);

  const jwk = jwks.keys.find((k) => k.kid === doc.signature?.kid);
  if (!jwk || doc.signature.alg !== "ed25519") {
    report("signature", false, `no ed25519 key with kid ${String(doc.signature?.kid)}`);
  } else {
    const pass = verify(
      null,
      Buffer.from(signedText, "utf8"),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(doc.signature.value, "base64url"),
    );
    report("signature", pass, `kid ${jwk.kid}`);
  }

  const payloadPath = arg("day-payload");
  if (payloadPath) {
    const payload = readFileSync(payloadPath);
    const lines = payload.toString("utf8").split("\n");
    report("day_payload_line", lines.includes(LINE_PREFIX + receiptSha), LINE_PREFIX + receiptSha);
    const prev = arg("prev-root");
    const root = arg("root");
    if (prev && root) {
      const recomputed = createHash("sha256").update(prev).update("\n").update(payload).digest("hex");
      report("day_root", recomputed === root, recomputed);
    }
  }
  return ok ? 0 : 1;
}

process.exit(main());
