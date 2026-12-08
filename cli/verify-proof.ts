#!/usr/bin/env -S npx tsx
// vet402 reproducibility CLI — one purchase's inclusion proof (2026-12-08).
// 公開 API だけで、1 件の購入の受領証が、その日に封印した日次 root の中の merkle-root に入っていることを確かめる。
// 依存は node:crypto だけ（src/ を読まない。規則は src/lib/receipts/inclusion-proof.ts と同じものをここに書き直してある）。
//
//   receipt_sha256  受領証の本文から sha256("vet402-purchase-receipt.v1." + JCS(receipt)) を作り直し、証明が名指す値と一致
//   signature       vet402-keys.json の鍵で Ed25519 の署名が通る
//   merkle_proof    leaf = sha256(0x00||receipt_sha256)、node = sha256(0x01||min||max) で畳むと merkle_root になる
//   day_lines       封印した日のバイト列に purchase-receipt:v1:<receipt_sha256> と merkle-root:v1:<merkle_root> の行がある
//   day_root        sha256((prevRoot ?? "genesis") + "\n" + 日のバイト列) が /anchors のその日の rootHash と一致
// 全部通れば最後の行に ok、1 つでも落ちれば mismatch（exit 1）。
// Usage: npx tsx cli/verify-proof.ts <purchaseId> [--base https://vet402.com]
import { createHash, createPublicKey, verify } from "node:crypto";

const PREFIX = "vet402-purchase-receipt.v1.";
const RECEIPT_LINE = "purchase-receipt:v1:";
const ROOT_LINE = "merkle-root:v1:";
const HEX64 = /^[0-9a-f]{64}$/;

type Jwk = { kid: string; kty: string; crv: string; x: string };
export type ProofBundle = {
  purchase_id: string;
  day: string;
  receipt: { receipt: Record<string, unknown>; receipt_sha256: string; signature: { alg: string; kid: string; value: string } };
  proof: string[];
  merkle_root: string;
};
export type DayHead = { day: string; rootHash: string; prevRoot: string | null };
export type Check = { name: string; pass: boolean; detail: string };

// RFC 8785 JCS（src/lib/signing/jcs.ts・scripts/verify-receipt.ts と同じ規則）。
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

const sha = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();

/** 証明を葉から畳む。形が悪ければ null。 */
export function foldProof(receiptSha256: string, proof: readonly string[]): string | null {
  if (!HEX64.test(receiptSha256) || !Array.isArray(proof) || !proof.every((p) => typeof p === "string" && HEX64.test(p))) return null;
  let node = sha(Buffer.from([0]), Buffer.from(receiptSha256, "hex"));
  for (const hex of proof) {
    const s = Buffer.from(hex, "hex");
    const [a, b] = Buffer.compare(node, s) <= 0 ? [node, s] : [s, node];
    node = sha(Buffer.from([1]), a, b);
  }
  return node.toString("hex");
}

/** 取ってきた材料だけで確かめる（ネットワークに出ない）。 */
export function verifyProofBundle(input: {
  purchaseId: string;
  bundle: ProofBundle;
  jwks: { keys: Jwk[] };
  dayPayload: string;
  head: DayHead | null;
}): { ok: boolean; checks: Check[] } {
  const { bundle, jwks, dayPayload, head } = input;
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });

  const doc = bundle.receipt;
  const receipt = doc?.receipt ?? {};
  let signedText = "";
  let recomputed = "";
  try {
    signedText = PREFIX + jcs(receipt);
    recomputed = createHash("sha256").update(signedText, "utf8").digest("hex");
  } catch {
    recomputed = "";
  }
  const idMatches = String(receipt.purchase_id ?? "").toLowerCase() === input.purchaseId.toLowerCase();
  add("receipt_sha256", recomputed !== "" && recomputed === doc?.receipt_sha256 && idMatches, idMatches ? recomputed : "purchase_id differs");

  const jwk = jwks.keys.find((k) => k.kid === doc?.signature?.kid);
  let sigOk = false;
  if (jwk && doc.signature.alg === "ed25519" && signedText !== "") {
    try {
      sigOk = verify(null, Buffer.from(signedText, "utf8"), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(doc.signature.value, "base64url"));
    } catch {
      sigOk = false;
    }
  }
  add("signature", sigOk, jwk ? `kid ${jwk.kid}` : `no ed25519 key with kid ${String(doc?.signature?.kid)}`);

  // 葉は作り直した値から（証明が名指す receipt_sha256 を信じない）。
  const folded = recomputed === "" ? null : foldProof(recomputed, bundle.proof);
  add("merkle_proof", folded !== null && HEX64.test(bundle.merkle_root) && folded === bundle.merkle_root, folded ?? "bad proof");

  const lines = dayPayload.split("\n");
  const hasReceipt = recomputed !== "" && lines.includes(RECEIPT_LINE + recomputed);
  const hasRoot = lines.includes(ROOT_LINE + bundle.merkle_root);
  add("day_lines", hasReceipt && hasRoot, `receipt_line=${hasReceipt} root_line=${hasRoot}`);

  const dayRoot = createHash("sha256").update(head?.prevRoot ?? "genesis").update("\n").update(dayPayload, "utf8").digest("hex");
  add("day_root", head !== null && head.day === bundle.day && dayRoot === head.rootHash, head ? dayRoot : `no head for ${bundle.day}`);

  return { ok: checks.every((c) => c.pass), checks };
}

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

export async function run(purchaseId: string, base: string): Promise<boolean> {
  const bundle = (await getJson(`${base}/api/v1/receipts/${encodeURIComponent(purchaseId)}/proof`)) as ProofBundle;
  const jwks = (await getJson(`${base}/.well-known/vet402-keys.json`)) as { keys: Jwk[] };
  const dayRes = await fetch(`${base}/api/v1/observatory/anchors/day?day=${encodeURIComponent(bundle.day)}`);
  if (!dayRes.ok) throw new Error(`anchors/day -> HTTP ${dayRes.status}`);
  const dayPayload = Buffer.from(await dayRes.arrayBuffer()).toString("utf8");
  const span = Math.min(366, Math.max(2, Math.ceil((Date.now() - Date.parse(`${bundle.day}T00:00:00Z`)) / 86_400_000) + 2));
  // ヘッドが遅れている間（anchors_head_stale・503）も本文は同じ形で封印済みの日を返す。この日の検算には使える。
  const anchorsRes = await fetch(`${base}/api/v1/observatory/anchors?days=${span}`);
  const anchorsBody = (await anchorsRes.json().catch(() => ({}))) as { anchors?: DayHead[]; error?: string };
  if (!Array.isArray(anchorsBody.anchors) || !(anchorsRes.ok || anchorsBody.error === "anchors_head_stale")) {
    throw new Error(`anchors -> HTTP ${anchorsRes.status} ${anchorsBody.error ?? ""}`);
  }
  if (anchorsBody.error) console.log(`INFO anchors ${anchorsBody.error} (the newest head is late; sealed days still verify)`);
  const anchors = anchorsBody.anchors;
  const head = anchors.find((a) => a.day === bundle.day) ?? null;
  const r = verifyProofBundle({ purchaseId, bundle, jwks, dayPayload, head });
  for (const c of r.checks) console.log(`${c.pass ? "PASS" : "FAIL"} ${c.name} ${c.detail}`);
  console.log(r.ok ? "ok" : "mismatch");
  return r.ok;
}

if (process.argv[1] && /verify-proof\.ts$/.test(process.argv[1])) {
  const id = process.argv[2];
  if (!id || id.startsWith("--")) {
    console.error("usage: npx tsx cli/verify-proof.ts <purchaseId> [--base https://vet402.com]");
    process.exit(2);
  }
  run(id, arg("base") ?? "https://vet402.com")
    .then((ok) => process.exit(ok ? 0 : 1))
    .catch((e) => {
      console.error(String(e));
      console.log("error");
      process.exit(1);
    });
}
