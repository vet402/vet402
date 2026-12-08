#!/usr/bin/env -S npx tsx
// vet402 reproducibility CLI — one purchase's inclusion proof, checked without trusting vet402 (2026-12-08).
// 依存は node:crypto だけ（src/ を読まない）。vet402 の API から取る値は、どれも下の固定値か Base の記録に照らす。
//
// 信じる物（vet402 の API の外）:
//   PINNED_SIGNING_KEYS  受領証の署名の公開鍵（このファイルに固定。--trust-key-file で自分が保存した鍵の束に替えられる）
//   ANCHOR_SIGNER        日次 root を Base に刻む財布（このファイルに固定）
//   Base の RPC          既定 https://mainnet.base.org（--rpc で自分のノードに替えられる）。chainId 8453 を確かめる
//
// 確かめること（1 つでも落ちれば mismatch）:
//   receipt_sha256  受領証の本文から sha256("vet402-purchase-receipt.v1." + JCS(receipt)) を作り直す。purchase_id と発行日も合う
//   signing_key     signature.kid が固定の鍵にある。vet402 が同じ kid で別の鍵を配っていれば落とす
//   signature       固定の鍵で Ed25519 の署名が通る（vet402 が配る鍵の束では確かめない）
//   merkle_proof    leaf = sha256(0x00||作り直した receipt_sha256)、node = sha256(0x01||min||max) で畳むと merkle_root
//   day_lines       日のバイト列に受領証の行が 1 つ、merkle-root の行が 1 つで最後の行。日のバイト列の受領証の行全部から
//                   作り直した木の root が、その行と証明の root の両方に一致
//   day_root        sha256((prevRoot ?? "genesis") + "\n" + 日のバイト列) をこの CLI が計算する（vet402 の出す root は信じない）
//   base_anchor     anchoredTx を Base で読む: chainId 8453・from = ANCHOR_SIGNER・to = from・value 0・status 成功・
//                   calldata "vet402-anchor:v1:<day>:<root>[:commitments:<sha256>]" の day と root が、作り直した day root と一致
//   commitments     calldata に commitments の指紋があれば、/api/v1/commitments が公開する指紋の一覧にある
//
// 最後の行:
//   ok (on-chain)                    全部通り、Base の刻印とも一致（exit 0）。刻印が日の終わりから 48 時間より後なら遅れも書く
//   ok (not yet anchored on Base)    刻印がまだ無い（約1日遅れる）。日の root は vet402 の /anchors とだけ照合し、Base とは照合していない
//                                    （exit 0。--require-onchain のときは exit 2）
//   mismatch                         どれかが違う（exit 1）
//   error                            取れなかった（exit 1）
// 照合していないこと（毎回 NOTE で出す）: 同じ日の刻印がこの 1 本だけか（公開の RPC は財布の取引の一覧を出さない）。
// Usage: npx tsx cli/verify-proof.ts <purchaseId> [--base https://vet402.com] [--rpc https://mainnet.base.org]
//          [--require-onchain] [--trust-key-file keys.json]
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";

const PREFIX = "vet402-purchase-receipt.v1.";
const RECEIPT_LINE = "purchase-receipt:v1:";
const ROOT_LINE = "merkle-root:v1:";
const HEX64 = /^[0-9a-f]{64}$/;

export type PinnedKey = { kid: string; x: string; valid_from: string | null; valid_until: string | null };

/**
 * 受領証の署名の公開鍵（Ed25519・x は base64url）。2026-12-08 に本番の /.well-known/vet402-keys.json と、
 * 本番の /data/receipts/2026-12-07.jsonl の受領証 49 件すべての signature.kid で確認した値。kid = sha256(x の 32 バイト) の先頭 16 桁。
 * 鍵を入れ替えるときは、新しい鍵をここに足し（古い鍵は valid_until を入れて残す）、その変更を git の履歴に残す。
 */
export const PINNED_SIGNING_KEYS: readonly PinnedKey[] = [
  { kid: "33029d55879f679b", x: "uwSSBs_zJtP7eVOQPiOiCuUq8DYRorsB2gbNsYNRojw", valid_from: null, valid_until: null },
];

/**
 * 日次の台帳 root を Base に刻む財布（src/lib/commitments/commitments-copy.ts の COMMITMENTS_ANCHOR_SIGNER、/commitments の頁が
 * 公開している値）。/anchors からは取らない。packages/rwa/addresses.ts の ANCHOR_OPERATOR（0x973c…）は RwaAnchor を刻む別の財布で、
 * 2026-11-23〜12-07 の台帳の刻印はすべてこの財布から出ている（2026-12-08 に Base で読んで確認）。
 */
export const ANCHOR_SIGNER = "0xd9dEe7E9382a73b365845CC8A989DF26b2386354";
export const BASE_CHAIN_ID = "0x2105";
export const DEFAULT_BASE_RPC = "https://mainnet.base.org";
/** これより遅い刻印は ok の行に遅れを書く（刻印は封印の約 45 分後。遅い刻印は、刻む前に作り直す時間があったことを意味する）。 */
export const LATE_ANCHOR_HOURS = 48;
const ANCHOR_MESSAGE_RE = /^vet402-anchor:v1:(\d{4}-\d{2}-\d{2}):([0-9a-f]{64})(?::commitments:([0-9a-f]{64}))?$/i;

type Jwk = { kid: string; kty?: string; crv?: string; x?: string };
export type ProofBundle = {
  purchase_id: string;
  day: string;
  receipt: { receipt: Record<string, unknown>; receipt_sha256: string; signature: { alg: string; kid: string; value: string } };
  proof: string[];
  merkle_root: string;
};
export type DayHead = { day: string; rootHash: string; prevRoot: string | null; anchoredTx?: string | null };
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
const shaHex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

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

/** 日のバイト列の受領証の行全部から木の root を作り直す（src/lib/receipts/inclusion-proof.ts と同じ規則）。空なら null。 */
export function merkleRootOf(receiptSha256s: readonly string[]): string | null {
  if (receiptSha256s.length === 0) return null;
  let level: Buffer[] = [...receiptSha256s].sort().map((d) => sha(Buffer.from([0]), Buffer.from(d, "hex")));
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 === level.length) {
        next.push(level[i]);
        continue;
      }
      const [a, b] = Buffer.compare(level[i], level[i + 1]) <= 0 ? [level[i], level[i + 1]] : [level[i + 1], level[i]];
      next.push(sha(Buffer.from([1]), a, b));
    }
    level = next;
  }
  return level[0].toString("hex");
}

export function dayRootOf(prevRoot: string | null, dayPayload: string): string {
  return createHash("sha256").update(prevRoot ?? "genesis").update("\n").update(dayPayload, "utf8").digest("hex");
}

/** 固定の鍵の形を確かめる（kid = sha256(x の 32 バイト) の先頭 16 桁）。 */
export function pinnedKeyIsWellFormed(k: PinnedKey): boolean {
  const raw = Buffer.from(k.x, "base64url");
  return raw.length === 32 && createHash("sha256").update(raw).digest("hex").slice(0, 16) === k.kid;
}

/** 取ってきた材料だけで確かめる（ネットワークに出ない）。 */
export function verifyProofBundle(input: {
  purchaseId: string;
  bundle: ProofBundle;
  /** vet402 が配る鍵の束。署名の確かめには使わず、固定の鍵と食い違わないかだけを見る。 */
  servedJwks: { keys: Jwk[] } | null;
  dayPayload: string;
  head: DayHead | null;
  pinnedKeys?: readonly PinnedKey[];
}): { ok: boolean; checks: Check[]; dayRoot: string } {
  const { bundle, dayPayload, head } = input;
  const pinned = input.pinnedKeys ?? PINNED_SIGNING_KEYS;
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });

  const doc = bundle.receipt;
  const receipt = doc?.receipt ?? {};
  let signedText = "";
  let recomputed = "";
  try {
    signedText = PREFIX + jcs(receipt);
    recomputed = shaHex(signedText);
  } catch {
    recomputed = "";
  }
  const idMatches = String(receipt.purchase_id ?? "").toLowerCase() === input.purchaseId.toLowerCase();
  const issuedDay = String(receipt.issued_at ?? "").slice(0, 10);
  const dayMatches = issuedDay === bundle.day;
  add(
    "receipt_sha256",
    recomputed !== "" && recomputed === doc?.receipt_sha256 && idMatches && dayMatches,
    !idMatches ? "purchase_id differs" : !dayMatches ? `issued_at day ${issuedDay} is not ${bundle.day}` : recomputed,
  );

  // 署名の鍵は固定の鍵から。vet402 の配る鍵は、同じ kid で別の鍵を出していないかだけ見る。
  const kid = String(doc?.signature?.kid ?? "");
  const key = pinned.find((k) => k.kid === kid) ?? null;
  const served = input.servedJwks?.keys.find((k) => k.kid === kid) ?? null;
  const inWindow = key !== null && (key.valid_from === null || issuedDay >= key.valid_from) && (key.valid_until === null || issuedDay < key.valid_until);
  const servedConflicts = served !== null && served.x !== undefined && key !== null && served.x !== key.x;
  add(
    "signing_key",
    key !== null && pinnedKeyIsWellFormed(key) && inWindow && !servedConflicts,
    key === null
      ? `kid ${kid} is not a pinned key (vet402 may have swapped the key)`
      : servedConflicts
        ? `vet402 serves a different key for kid ${kid} than the pinned one`
        : !inWindow
          ? `pinned key ${kid} does not cover ${issuedDay}`
          : `pinned kid ${kid}`,
  );
  let sigOk = false;
  if (key && doc.signature.alg === "ed25519" && signedText !== "") {
    try {
      const pub = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key.x }, format: "jwk" });
      sigOk = verify(null, Buffer.from(signedText, "utf8"), pub, Buffer.from(doc.signature.value, "base64url"));
    } catch {
      sigOk = false;
    }
  }
  add("signature", sigOk, key ? `checked with pinned kid ${key.kid}` : "no pinned key to check with");

  // 葉は作り直した値から（証明が名指す receipt_sha256 を信じない）。
  const folded = recomputed === "" ? null : foldProof(recomputed, bundle.proof);
  add("merkle_proof", folded !== null && HEX64.test(bundle.merkle_root) && folded === bundle.merkle_root, folded ?? "bad proof");

  const lines = dayPayload.split("\n");
  const receiptLines = lines.filter((l) => l.startsWith(RECEIPT_LINE)).map((l) => l.slice(RECEIPT_LINE.length));
  const rootLines = lines.filter((l) => l.startsWith(ROOT_LINE));
  const ownLine = recomputed !== "" && receiptLines.filter((r) => r === recomputed).length === 1;
  const rootLineOk = rootLines.length === 1 && lines[lines.length - 1] === ROOT_LINE + bundle.merkle_root;
  const rebuilt = receiptLines.every((r) => HEX64.test(r)) ? merkleRootOf(receiptLines) : null;
  add(
    "day_lines",
    ownLine && rootLineOk && rebuilt !== null && rebuilt === bundle.merkle_root,
    `receipt_line=${ownLine} root_line_last_and_only=${rootLineOk} tree_from_day_lines=${rebuilt === bundle.merkle_root}`,
  );

  // 日の root はこの CLI が計算する。vet402 の出す rootHash と食い違えば、それも落とす。
  const dayRoot = dayRootOf(head?.prevRoot ?? null, dayPayload);
  add(
    "day_root",
    head !== null && head.day === bundle.day && dayRoot === head.rootHash,
    head ? `recomputed ${dayRoot}${dayRoot === head.rootHash ? "" : ` but vet402 publishes ${head.rootHash}`}` : `no head for ${bundle.day}`,
  );

  return { ok: checks.every((c) => c.pass), checks, dayRoot };
}

/** JSON-RPC を 1 回叩く関数。試験では差し替える。 */
export type JsonRpc = (method: string, params: unknown[]) => Promise<unknown>;

export function fetchJsonRpc(url: string): JsonRpc {
  let id = 0;
  return async (method, params) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    if (!res.ok) throw new Error(`${method} -> HTTP ${res.status}`);
    const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
    if (body.error) throw new Error(`${method} -> ${body.error.message ?? "rpc error"}`);
    return body.result ?? null;
  };
}

export type BaseAnchorResult =
  | { status: "on_chain"; detail: string; commitments: string | null; anchoredAtMs: number | null }
  | { status: "not_anchored"; detail: string }
  | { status: "mismatch"; detail: string };

/** 刻印の calldata（hex）を文字列に戻し、day・root・commitments の指紋を読む。読めなければ null。 */
export function parseAnchorCalldata(input: string): { day: string; root: string; commitments: string | null } | null {
  if (typeof input !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(input)) return null;
  const m = ANCHOR_MESSAGE_RE.exec(Buffer.from(input.slice(2), "hex").toString("utf8"));
  return m ? { day: m[1], root: m[2].toLowerCase(), commitments: m[3] ? m[3].toLowerCase() : null } : null;
}

/** anchoredTx を Base で読み、日のバイト列から作り直した root（dayRoot）と照らし合わせる。tx が無ければ not_anchored。 */
export async function verifyBaseAnchor(input: {
  txHash: string | null | undefined;
  day: string;
  dayRoot: string;
  rpc: JsonRpc;
}): Promise<BaseAnchorResult> {
  const { txHash, day, dayRoot, rpc } = input;
  if (!txHash) return { status: "not_anchored", detail: `no anchoredTx for ${day} yet` };
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return { status: "mismatch", detail: `anchoredTx is not a tx hash: ${txHash}` };
  const chainId = String((await rpc("eth_chainId", [])) ?? "").toLowerCase();
  if (chainId !== BASE_CHAIN_ID) return { status: "mismatch", detail: `the RPC is on chain ${chainId}, not Base (${BASE_CHAIN_ID})` };
  const tx = (await rpc("eth_getTransactionByHash", [txHash])) as {
    from?: string;
    to?: string | null;
    input?: string;
    value?: string;
    blockNumber?: string | null;
  } | null;
  if (!tx) return { status: "mismatch", detail: `tx ${txHash} not found on Base` };
  const receipt = (await rpc("eth_getTransactionReceipt", [txHash])) as { status?: string } | null;
  if (!receipt || receipt.status !== "0x1") return { status: "mismatch", detail: `tx ${txHash} did not succeed (status ${String(receipt?.status)})` };
  const from = String(tx.from ?? "").toLowerCase();
  if (from !== ANCHOR_SIGNER.toLowerCase()) return { status: "mismatch", detail: `from ${from} is not ${ANCHOR_SIGNER}` };
  if (String(tx.to ?? "").toLowerCase() !== from) return { status: "mismatch", detail: `to ${String(tx.to)} is not the sender` };
  if (tx.value !== undefined && BigInt(tx.value) !== 0n) return { status: "mismatch", detail: `value ${tx.value} is not 0` };
  const parsed = parseAnchorCalldata(String(tx.input ?? ""));
  if (!parsed) return { status: "mismatch", detail: "calldata is not vet402-anchor:v1" };
  if (parsed.day !== day) return { status: "mismatch", detail: `calldata day ${parsed.day} is not ${day}` };
  if (parsed.root !== dayRoot) return { status: "mismatch", detail: `calldata root ${parsed.root} is not the recomputed ${dayRoot}` };
  let anchoredAtMs: number | null = null;
  if (tx.blockNumber) {
    const block = (await rpc("eth_getBlockByNumber", [tx.blockNumber, false])) as { timestamp?: string } | null;
    if (block?.timestamp) anchoredAtMs = Number(BigInt(block.timestamp)) * 1000;
  }
  return {
    status: "on_chain",
    detail: `tx ${txHash} from ${ANCHOR_SIGNER} carries ${day}:${dayRoot}${anchoredAtMs ? ` (block time ${new Date(anchoredAtMs).toISOString()})` : ""}`,
    commitments: parsed.commitments,
    anchoredAtMs,
  };
}

/** calldata の commitments の指紋が、vet402 の公開する指紋の一覧にあるか。今の文書の指紋はこの CLI が sha256 を取り直す。 */
export function checkCommitments(fingerprint: string, published: { hash?: string; canonicalJson?: string; history?: { hash?: string }[] }): Check {
  const current = typeof published.canonicalJson === "string" ? shaHex(published.canonicalJson) : null;
  const currentOk = current !== null && current === published.hash;
  const listed = new Set([...(published.history ?? []).map((h) => String(h.hash ?? "").toLowerCase()), ...(currentOk && current ? [current] : [])]);
  const pass = currentOk && listed.has(fingerprint);
  return {
    name: "commitments",
    pass,
    detail: !currentOk ? "the served commitments document does not hash to its own fingerprint" : pass ? `fingerprint ${fingerprint} is published` : `fingerprint ${fingerprint} on Base is not in the published list`,
  };
}

/** 最後の行と exit コード。 */
export function finalVerdict(
  bundleOk: boolean,
  anchor: BaseAnchorResult | null,
  requireOnchain: boolean,
  opts: { day?: string; extraOk?: boolean } = {},
): { line: string; code: number } {
  if (!bundleOk || anchor === null || anchor.status === "mismatch" || opts.extraOk === false) return { line: "mismatch", code: 1 };
  if (anchor.status === "on_chain") {
    if (anchor.anchoredAtMs !== null && opts.day) {
      const hours = (anchor.anchoredAtMs - (Date.parse(`${opts.day}T00:00:00Z`) + 86_400_000)) / 3_600_000;
      if (hours > LATE_ANCHOR_HOURS) return { line: `ok (on-chain, anchored ${hours.toFixed(1)}h after the day ended)`, code: 0 };
    }
    return { line: "ok (on-chain)", code: 0 };
  }
  return {
    line: "ok (not yet anchored on Base) — the day root was checked against vet402's own /anchors only, not against Base",
    code: requireOnchain ? 2 : 0,
  };
}

export const NOT_CHECKED_NOTE =
  "NOTE not checked: that this is the only Base anchor for the day (a public RPC cannot list an address's transactions); the RPC itself is trusted (use --rpc with your own Base node)";

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** 自分で保存した鍵の束（JWKS の形）を固定の鍵として読む。 */
export function loadTrustedKeyFile(path: string): PinnedKey[] {
  const jwks = JSON.parse(readFileSync(path, "utf8")) as { keys?: Jwk[] & { valid_from?: string | null; valid_until?: string | null }[] };
  return (jwks.keys ?? [])
    .filter((k) => typeof k.kid === "string" && typeof k.x === "string")
    .map((k) => {
      const w = k as Jwk & { valid_from?: string | null; valid_until?: string | null };
      return { kid: w.kid, x: w.x as string, valid_from: w.valid_from ?? null, valid_until: w.valid_until ?? null };
    });
}

export type CommitmentsDoc = Parameters<typeof checkCommitments>[1];

/** 取ってきた材料と RPC で全部を確かめ、出す行と exit コードを返す（run と試験が同じ道を通る）。 */
export async function verifyAll(input: {
  purchaseId: string;
  bundle: ProofBundle;
  servedJwks: { keys: Jwk[] } | null;
  dayPayload: string;
  head: DayHead | null;
  rpc: JsonRpc;
  requireOnchain: boolean;
  pinnedKeys?: readonly PinnedKey[];
  getCommitments: () => Promise<CommitmentsDoc>;
}): Promise<{ lines: string[]; code: number; verdict: string }> {
  const lines: string[] = [];
  const r = verifyProofBundle(input);
  for (const c of r.checks) lines.push(`${c.pass ? "PASS" : "FAIL"} ${c.name} ${c.detail}`);
  let anchor: BaseAnchorResult | null = null;
  let extraOk = true;
  if (r.ok) {
    anchor = await verifyBaseAnchor({ txHash: input.head?.anchoredTx, day: input.bundle.day, dayRoot: r.dayRoot, rpc: input.rpc });
    const tag = anchor.status === "on_chain" ? "PASS" : anchor.status === "mismatch" ? "FAIL" : "SKIP";
    lines.push(`${tag} base_anchor ${anchor.detail}`);
    if (anchor.status === "on_chain" && anchor.commitments) {
      const c = checkCommitments(anchor.commitments, await input.getCommitments());
      lines.push(`${c.pass ? "PASS" : "FAIL"} ${c.name} ${c.detail}`);
      extraOk = c.pass;
    }
  }
  lines.push(NOT_CHECKED_NOTE);
  const v = finalVerdict(r.ok, anchor, input.requireOnchain, { day: input.bundle.day, extraOk });
  lines.push(v.line);
  return { lines, code: v.code, verdict: v.line };
}

export async function run(
  purchaseId: string,
  base: string,
  opts: { rpc?: JsonRpc; requireOnchain?: boolean; pinnedKeys?: readonly PinnedKey[] } = {},
): Promise<number> {
  const bundle = (await getJson(`${base}/api/v1/receipts/${encodeURIComponent(purchaseId)}/proof`)) as ProofBundle;
  const servedJwks = (await getJson(`${base}/.well-known/vet402-keys.json`).catch(() => null)) as { keys: Jwk[] } | null;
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
  const head = anchorsBody.anchors.find((a) => a.day === bundle.day) ?? null;
  const out = await verifyAll({
    purchaseId,
    bundle,
    servedJwks,
    dayPayload,
    head,
    rpc: opts.rpc ?? fetchJsonRpc(DEFAULT_BASE_RPC),
    requireOnchain: opts.requireOnchain === true,
    pinnedKeys: opts.pinnedKeys,
    getCommitments: async () => (await getJson(`${base}/api/v1/commitments`)) as CommitmentsDoc,
  });
  for (const l of out.lines) console.log(l);
  return out.code;
}

if (process.argv[1] && /verify-proof\.ts$/.test(process.argv[1])) {
  const id = process.argv[2];
  if (!id || id.startsWith("--")) {
    console.error(
      "usage: npx tsx cli/verify-proof.ts <purchaseId> [--base https://vet402.com] [--rpc https://mainnet.base.org] [--require-onchain] [--trust-key-file keys.json]",
    );
    process.exit(2);
  }
  const keyFile = arg("trust-key-file");
  if (keyFile) console.log(`INFO signing keys pinned from ${keyFile} (not from vet402)`);
  run(id, arg("base") ?? "https://vet402.com", {
    rpc: fetchJsonRpc(arg("rpc") ?? DEFAULT_BASE_RPC),
    requireOnchain: process.argv.includes("--require-onchain"),
    pinnedKeys: keyFile ? loadTrustedKeyFile(keyFile) : undefined,
  })
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(String(e));
      console.log("error");
      process.exit(1);
    });
}
