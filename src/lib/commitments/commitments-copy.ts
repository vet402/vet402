// /commitments の頁と GET /api/v1/commitments が同じ文を出す（公開英語: we/our/us・ダッシュ・セミコロンを使わない）。
import { ANCHOR_MESSAGE_PREFIX, ANCHOR_COMMITMENTS_TAG } from "@/lib/observatory/anchor-base";
import { commitmentsAnchorSigner } from "@/lib/commitments/anchor-signers";

export const COMMITMENTS_API_PATH = "/api/v1/commitments";
export const COMMITMENTS_CANONICAL_URL = `https://vet402.com${COMMITMENTS_API_PATH}?format=canonical`;
export const COMMITMENTS_ANCHOR_SIGNER = commitmentsAnchorSigner();

export const COMMITMENTS_FINGERPRINT_INTRO =
  "The commitments are kept as one JSON document. Its fingerprint is the sha256 of that document after RFC 8785 canonicalization (JCS). The daily Base anchor carries the fingerprint next to the ledger root, so a later edit to the commitments produces a fingerprint that does not match the one already on chain.";

export const COMMITMENTS_CHANGE_RULE =
  "When the commitments change, the new fingerprint is added to the list below and is written to Base by the next daily anchor. Earlier fingerprints stay on the list with their first anchor transaction.";

export function commitmentsCalldataFormat(): string {
  return `${ANCHOR_MESSAGE_PREFIX}:<day>:<ledger root>:${ANCHOR_COMMITMENTS_TAG}:<fingerprint>`;
}

export type CommitmentsVerifyStep = { readonly text: string; readonly command?: string };

/** 自分で照合する手順。txHash が無いとき（まだ刻まれていないとき）は取引の手順に置き場所を書く。 */
export function commitmentsVerifySteps(hash: string, txHash: string | null): CommitmentsVerifyStep[] {
  return [
    {
      text: "Download the canonical JSON and hash it. The output is the fingerprint.",
      command: `curl -sL '${COMMITMENTS_CANONICAL_URL}' | shasum -a 256`,
    },
    {
      text: `Compare it with the current fingerprint, ${hash}. To rebuild the bytes yourself, take the JSON from ${COMMITMENTS_API_PATH} (field canonicalJson) or from src/lib/commitments/commitments-canon.ts in the repository, serialize it with RFC 8785 (JCS) as UTF-8, and hash it with sha256.`,
    },
    txHash
      ? {
          text: `Read the anchor transaction on Base. The calldata ends with :${ANCHOR_COMMITMENTS_TAG}:${hash}.`,
          command: `cast tx ${txHash} input --rpc-url https://mainnet.base.org | cast to-ascii`,
        }
      : {
          text: `Read the anchor transaction on Base once it is listed here. Anchors are sent from ${COMMITMENTS_ANCHOR_SIGNER} to itself, and the calldata reads ${commitmentsCalldataFormat()}.`,
        },
  ];
}
