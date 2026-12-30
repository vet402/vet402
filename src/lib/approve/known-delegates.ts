// ============================================================
// 承認ページで通す EIP-7702 の委任先の表（2026-12-23・オーナー承認 12/23 13:28）。
//
// 入れてよいのは、次の3つが全部確かめられた物だけ:
//   1. 作った会社が自分の公式の場所で、そのアドレスを Base のものとして公表している。
//   2. Base のコードが、公開のソースと一致すると確かめられている。
//   3. 持ち主の鍵の署名（ECDSA）を isValidSignature が認める。scripts/check-approval-on-base.ts で本物の USDC に聞いて確かめる。
// アドレスは差し替えのできない契約（プロキシでない）であること。差し替えられる物は、後で別の動きになりうるので入れない。
//
// MetaMask の版: 公式の配備の一覧で EIP-7702 の委任先があるのは 1.3.0 だけ（1.0.0 と 1.1.0 には無い。2026-12-23 に原文を読んだ）。
// MetaMask の本番の拡張が Base（0x2105）で配る委任先も、下の1つだけ。
// ============================================================

import { APPROVAL_BASE, type ApprovalChain } from "./networks";

export type KnownDelegate = {
  address: `0x${string}`;
  name: string;
  version: string;
  /** Base（8453）で読んだコードの keccak256。scripts/check-approval-on-base.ts が今のコードと比べる。 */
  baseCodeKeccak256: `0x${string}`;
  sources: readonly string[];
  readOn: string;
};

/** Base で確かめた委任先。 */
export const KNOWN_DELEGATES: readonly KnownDelegate[] = [
  {
    address: "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B",
    name: "MetaMask EIP7702StatelessDeleGator",
    version: "1.3.0",
    baseCodeKeccak256: "0x6af675ac126c441bec5d5013da3331a52e7465fc0d5a662a8708a9f33ce497ba",
    sources: [
      // 公式の配備の一覧（v1.3.0 の EIP7702StatelessDeleGatorImpl・Mainnets に Base）。
      "https://github.com/MetaMask/delegation-framework/blob/b4b8c41fc912455a1af2300bfcd1276676b92a2e/documents/Deployments.md",
      // 公式のキットの版ごとの表（1.3.0 だけに EIP7702StatelessDeleGatorImpl がある）。
      "https://github.com/MetaMask/smart-accounts-kit/blob/a128c9f0048e6e7c7330aa026dae40111e82e259/packages/delegation-deployments/src/contractAddresses.ts",
      // MetaMask の本番の拡張に配られる設定（confirmations_eip_7702.contracts の 0x2105）。
      "https://client-config.api.cx.metamask.io/v1/flags?client=extension&distribution=main&environment=prod",
      // Base のコードと公開のソースの一致（creation も runtime も exact_match）。
      "https://sourcify.dev/server/v2/contract/8453/0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B",
    ],
    readOn: "2026-12-23",
  },
];

/**
 * 網ごとの表。同じ住所でも、網が違えばコードは別の物でありうる（MetaMask の委任先のコードの指紋は、Base と Celo で違う）。
 * Celo は、上の条件3（持ち主の鍵の署名を認める）を Celo の USDC でまだ確かめていないので空。委任のある財布は、確かめて足すまで止める。
 */
const DELEGATES_BY_CHAIN: Readonly<Record<string, readonly KnownDelegate[]>> = { [APPROVAL_BASE.caip2]: KNOWN_DELEGATES };

export function isKnownDelegate(address: string, chain: ApprovalChain = APPROVAL_BASE): boolean {
  return (DELEGATES_BY_CHAIN[chain.caip2] ?? []).some((d) => d.address.toLowerCase() === address.toLowerCase());
}
