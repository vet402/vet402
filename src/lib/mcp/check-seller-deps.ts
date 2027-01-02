// ============================================================
// check_x402_seller と request_payment_approval が共有する読み手の型。
// approve/request は tools を import しない（実行時循環を避ける）。
// ============================================================
import type { decide as decideFn } from "@/lib/decision/decide";
import type {
  resolve as resolveFn,
  resolveForRoute as resolveForRouteFn,
  EndpointRef,
} from "@/lib/resolve/lookup";
import type { RelatedListingReaders } from "@/lib/resolve/related-listings";
import type { AlternativeGate } from "@/lib/alternatives/confirm";
import type { VerdictAlternativesIndex } from "@/lib/alternatives/types";
import type { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import type { CheckSellerOutput, DeliveredOnNetwork } from "./schemas";

/** ① check_x402_seller が読む読み手だけ（tests の最小 fake deps 用）。 */
export type CheckSellerDeps = RelatedListingReaders & {
  resolve: typeof resolveFn;
  resolveForRoute?: typeof resolveForRouteFn;
  captureUsageNetwork?: (network: string) => void;
  /** presign の handler が読んだ 402。判定の記録の受取先に使う（本文を2回読まないため）。 */
  capturePresignChallenge?: (challenge: unknown) => void;
  decide: typeof decideFn;
  /** 売り手の宣言（call_with の材料）。無い・読めないときは call_with を付けずに答える。 */
  listingDetails?: import("@/lib/find/declared-schema-read").ListingDetailReader;
  l1Purchases: (endpointId: string) => Promise<import("./reads").L1PurchaseRead[]>;
  verdictAlternativesIndex?: () => Promise<VerdictAlternativesIndex | null>;
  verdictAlternativesGate?: AlternativeGate;
  /** safe_pay_plan だけ。SDK の safePay が読む候補（decision の答え）と同じ選び方のまま返す。 */
  sdkAlternatives?: boolean;
  endpointById?: (observatoryId: string) => Promise<{ ref: EndpointRef; network: string | null } | null>;
  sameResourceListings?: (
    resourceIdHex: string,
    primaryObservatoryId: string,
  ) => Promise<{ ref: EndpointRef; network: string | null }[]>;
  now?: () => Date;
  /** Protect-registered seller hosts (tests inject; production loads from the signed registry). */
  protectRegisteredHosts?: () => Promise<ReadonlySet<string>>;
  /** Tests inject a throwing resolver. Production uses resolveProtectPlanAmountUsd. */
  resolveProtectPlanAmountUsd?: typeof import("@/lib/protect/safe-pay-plan-protect").resolveProtectPlanAmountUsd;
  /** Tests inject a throwing registry loader. Production uses loadProtectRegistryForSellers. */
  loadProtectRegistryForSellers?: typeof import("@/lib/protect/seller-origins").loadProtectRegistryForSellers;
  /** MCP request scope: one registry read shared by check and safe_pay_plan in the same call. */
  sellerProtectRegistrationForRequest?: import("@/lib/protect/seller-registration").SellerProtectRegistration;
  /** network_unmatched の delivered_on_network 読み（試験で差し替える。省略時は DB の readDeliveredOnNetwork）。 */
  deliveredOnNetwork?: (resourceId: string, chainCaip: string) => Promise<DeliveredOnNetwork | null>;
  /** Celo accept の材料（試験で差し替え。省略時は celoAcceptMaterial）。 */
  celoAcceptMaterial?: typeof import("@/lib/answer/celo-accept-verdict").celoAcceptMaterial;
  /** 鍵ありの呼び手の名簿（鍵なしは undefined で全体ブロックだけ効く）。 */
  apiKeyId?: string;
  /** 1 要求内での名簿照合の合流・batch 照合。 */
  manualListSession?: ManualListLookupSession;
  /** presign の challenge accept.pay_to など、キャッシュの外で足す財布。 */
  extraManualListWallets?: readonly string[];
  /** batch がまとめて名簿を当てるとき、check の戻りでは名簿を当てない。 */
  omitManualListOnCheck?: boolean;
  /** 名簿に当たったあとの通し直し（共有控えには入れない）。 */
  checkSellerOperatorBlacklist?: boolean;
};

export type CheckSellerFn = (
  deps: CheckSellerDeps,
  input: { url: string; method?: string; observatoryId?: string; network?: string },
) => Promise<CheckSellerOutput>;