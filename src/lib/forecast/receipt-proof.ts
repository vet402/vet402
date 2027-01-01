import { isPlainObject } from "./safe-json.js";
import type { ProofResult } from "../../../packages/sdk/dist/scored-buyer/types.js";

export type AnchorRow = { anchored_at_ms: number; tx_hash: string };

/**
 * Anchored response bodies fix the forecast by rule; on-chain stamps on each receipt fingerprint
 * play the same role as a single forecast hash would.
 */
export function proofFromReceiptAnchors(input: {
  receipt_sha256s: readonly string[];
  /** Read from a file, so the shape is checked here. */
  anchors: unknown;
  start_ms: number;
}): ProofResult {
  const { receipt_sha256s, anchors, start_ms } = input;
  if (receipt_sha256s.length === 0) return { ok: true, kind: "local_only" };
  if (!isPlainObject(anchors)) return { ok: true, kind: "local_only" };
  let latest = Number.NEGATIVE_INFINITY;
  for (const sha of receipt_sha256s) {
    const row = anchors[sha] as Partial<AnchorRow> | null | undefined;
    if (typeof row?.anchored_at_ms !== "number" || !Number.isInteger(row.anchored_at_ms)) {
      return { ok: true, kind: "local_only" };
    }
    if (row.anchored_at_ms > latest) latest = row.anchored_at_ms;
  }
  if (latest < start_ms) return { ok: true, kind: "before_start" };
  return { ok: true, kind: "after_start" };
}