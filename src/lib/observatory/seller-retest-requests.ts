// ============================================================
// 売り手から依頼された 1 回きりの L1 買い直しリスト（2026-10-30・Goldsky 他）。
//
// 目録に無い URL でも、依頼ごとに 1 回だけ買う。Base の依頼は今までどおり Base。
// Celo（eip155:42220）の依頼は、402 の accepts から network と payTo と額と Celo の USDC が
// 一致する accept を選び、Celo レーンと同じ purchaseOne（selectAccept と signX402Payment）で払う。
// それ以外の網は拒む。完了・期限・402 の照合は seller-retest.ts と l1-runner.ts が行う。
// ここは版管理された依頼の正典だけ。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { CELO_8004_REGISTRATION_SOURCE } from "./listing-sources";
import { DELIVERY_LEDGER_ENDPOINT_SOURCE } from "./delivery-ledger-source";
import { EVM_LANE_ENDPOINT_SOURCE } from "./evm-lane-ingest";
import { KEETA_LANE_ENDPOINT_SOURCE } from "./keeta-lane-ingest";
// 2026-12-06: 値は x402-payer.ts と同じ（tests/seller-retest-public.test.ts が一致を固定）。x402-payer を import すると、
// 売り手頁（/sellers・支払いのコードを読まない・tests/sellers-no-payment-imports.test.ts）がこの一覧を読めない。
const BASE_CAIP2 = "eip155:8453";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const CELO_CAIP2 = "eip155:42220";

/** x402_endpoints.source — 目録同期（cdp_bazaar / circle_discovery）の diff・reconcile 対象外。 */
export const SELLER_RETEST_REQUEST_SOURCE = "seller_retest_request";

/** 1 回の L1 バッチで処理する依頼の上限（census / retest の枠とは別）。 */
export const SELLER_RETEST_MAX_PER_RUN = 10;

/**
 * 1 回の実行で、枠のある host の依頼を先に取る枠の数（2026-12-14 再監査 新1）。残りは手書きの並びのとおり。
 * 枠の host の依頼が 1 回の上限（SELLER_RETEST_MAX_PER_RUN）を占め切って、他の依頼を run_limit で飛ばさないため。
 * 売り手枠の頁（src/app/sellers/plan）も読むので、支払いのモジュールを import しないこのファイルに置く
 * （tests/sellers-no-payment-imports.test.ts）。seller-retest.ts はここから再輸出する。
 */
export const SELLER_PLAN_PRIORITY_SLOTS_PER_RUN = Math.ceil(SELLER_RETEST_MAX_PER_RUN / 2);

/** 依頼 URL / クエリ / 本文中のプレースホルダ（実行時に L1 の Base 支払い元などへ置換）。 */
export const SELLER_RETEST_PAYER_PLACEHOLDER = "__VET402_BASE_PAYER__";
export const SELLER_RETEST_USDC_PLACEHOLDER = "__BASE_USDC__";
/** Base の固定ブロック番号（feeds blocks 系）。 */
/** Base head に近い固定値（2026-10-30 時点の head ≈ 53,279,184）。 */
export const SELLER_RETEST_BASE_BLOCK_NUMBER = "53279000";

/**
 * L0 候補・公開掲載数から外す endpoint source（x402_endpoints e）。
 * seller_retest_request（依頼レーン）と vet402_evm_lane / vet402_keeta_lane（公開レーン購入記録の写し）と
 * vet402_delivery_ledger（vet402-solana の公開データの台帳の写し・2026-12-06）の四つ。
 * celo_8004_registration は L0 の対象のまま。自動購入だけ notAutoL1PurchaseSourceSql で外す。
 */
export function notSellerRetestRequestSourceSql(): SQL {
  return sql`e.source <> ${SELLER_RETEST_REQUEST_SOURCE} AND e.source <> ${EVM_LANE_ENDPOINT_SOURCE} AND e.source <> ${KEETA_LANE_ENDPOINT_SOURCE} AND e.source <> ${DELIVERY_LEDGER_ENDPOINT_SOURCE}`;
}

/** L0 プローブ行を読む公開 rollup / export 用。依頼レーンの endpoint だけ外す（レーン写し 3 種は残す）。 */
export function notSellerRetestRequestSourceOnlySql(): SQL {
  return sql`e.source <> ${SELLER_RETEST_REQUEST_SOURCE}`;
}

/**
 * L0 の coverage の回だけ: keeta の写しは候補から外す。
 * seller_retest_request・vet402_delivery_ledger・vet402_evm_lane は paid_purchase_endpoints（ppe JOIN）に載った行だけ通す（settled / settle_claimed の購入があるもの）。
 * delivery_ledger は 2026-12-29、evm レーンの写しは 2027-01-02 から。払わない確認の行が無いと、届き続けている出品も l0_unverified_not_probed の WARN のままになる。
 * evm の写しの額と受取先は自分の購入の値なので、L0 は額を 402 と照らさず、payTo か network が違えば unverified にする（declaration-current.ts）。POST は空の {} を送り、400/422 なら unverified。
 * c1・c2・all と公開掲載数は notSellerRetestRequestSourceSql() のまま。
 */
export function l0CoverageTierSourceSql(): SQL {
  return sql`e.source <> ${KEETA_LANE_ENDPOINT_SOURCE} AND ((e.source <> ${SELLER_RETEST_REQUEST_SOURCE} AND e.source <> ${DELIVERY_LEDGER_ENDPOINT_SOURCE} AND e.source <> ${EVM_LANE_ENDPOINT_SOURCE}) OR ppe.endpoint_id IS NOT NULL)`;
}

/** 依頼表から id で 1 件。無ければ undefined（L0 は誤った形で叩かない）。 */
export function sellerRetestRequestById(
  id: string,
  catalog: readonly SellerRetestRequest[] = sellerRetestRequestCatalog(),
): SellerRetestRequest | undefined {
  return catalog.find((r) => r.id === id);
}

/**
 * 依頼レーンの coverage L0 が送る HTTP の形（購入の無払い要求と同じ URL・method・本文）。
 * プレースホルダは resolveSellerRetestUrl（L1 と同じ）。sendDeclaredQuery: false は URL だけ（宣言の例クエリは足さない）。
 */
export function l0SellerRetestUnpaidHttp(
  req: SellerRetestRequest,
  payerAddress: string,
): { url: string; method: "GET" | "POST"; postBody: string | undefined } {
  const url = resolveSellerRetestUrl(req.url, payerAddress);
  if (req.method === "GET") return { url, method: "GET", postBody: undefined };
  // 本文の無い POST は undefined のまま渡す。L0 も L1 の無払い要求と同じ既定の `{}` を送り、記録にもそう書く。
  return { url, method: "POST", postBody: req.body || undefined };
}

/**
 * 自動の L1 購入（主候補・レーン枠・census・自動 retest・買い直し refresh）だけから外す source。
 * l1-runner.ts の coreWhere に掛ける。依頼レーンと seller_plan の waitlist は別入口。
 */
export function notAutoL1PurchaseSourceSql(): SQL {
  return sql`e.source <> ${CELO_8004_REGISTRATION_SOURCE}`;
}

/**
 * 依頼レーンの「署名前の枠」の印（claimSellerRequestAuthSlot が auth_nonce に書く `presign:<rowId>`）。
 * 署名の直後に本物の nonce で上書きされる。この印のままの行は資格情報を一度も出していない。
 */
export const SELLER_REQUEST_PRESIGN_PREFIX = "presign:";

/**
 * x402_l1_purchases の行が「資格情報を出していない」条件（2026-10-30 差し戻し2・B2）。
 * auth_nonce が NULL か、依頼レーンの署名前の枠の印（presign:）。予約の解放・孤児の掃除・失敗の確定の
 * 3 か所がこれで未署名を判定し、印の行は auth_nonce を NULL に戻して普通の未署名の予約と同じ結果にする。
 * 列は修飾しない（各 UPDATE の対象表の auth_nonce）。
 */
export function unsignedAuthNonceSql(): SQL {
  return sql`(auth_nonce IS NULL OR auth_nonce LIKE ${`${SELLER_REQUEST_PRESIGN_PREFIX}%`})`;
}

export type SellerRetestRequest = {
  /** 台帳 raw_response_meta.sellerRequestId に残す安定 ID。 */
  id: string;
  /** 依頼日（ISO 8601・日付部分のみでも可）。 */
  requestedOn: string;
  /** 売り手の登録ドメイン（edge.goldsky.com 等）。 */
  sellerDomain: string;
  /** 完全な https URL（クエリ込み可。プレースホルダ可）。 */
  url: string;
  method: "GET" | "POST";
  /** POST のときの無払い・有払い両方に使う本文（JSON 文字列）。 */
  body?: string;
  /** 402 の accepts で必須とする network（CAIP-2）。 */
  network: string;
  /** 402 の payTo が一致しなければ買わない。 */
  payTo: string;
  /** この日（UTC 日付 YYYY-MM-DD）を過ぎた依頼は買わない。 */
  expiresOn: string;
  /** 期待する前払い額（USDC 6 桁・既定 5000 = 0.005 USDC）。 */
  amountUnits?: string;
  /**
   * 2026-12-06: 売り手の申し込みでない 1 回（vet402 が自分で決めた買い直し・Prezenti M3 の Celo の 1 回など）は "vet402"。
   * 交換で売り手に申し出た 1 回は "exchange"（記録頁・売り手頁の別節。L1 の買い方は売り手の申し込みと同じ）。
   * 省略は売り手の申し込み。売り手頁の「測り直しの申し込み」には売り手の申し込みだけを出す（seller-retest-public.ts）。
   */
  requestedBy?: "seller" | "vet402" | "exchange";
  /**
   * 2026-12-22: false のとき、この依頼の有料の要求には売り手が 402 で宣言した例のクエリ（input.queryParams）を足さない。
   * 許可リスト OBSERVATORY_L1_DECLARED_QUERY_NETWORKS に依頼の network があっても、呼ぶ URL は依頼の URL のまま
   * （支払いの封筒の resource.url と同じ URL）。行の requestQuery は、宣言が足せる形だったときは "refused"。
   * 省略は従来どおり（許可リストに従う）。true は書かない（省略と同じ意味を 2 通りにしない）。
   * 直したもの: cartcheck-2026-12-14-cases（12/22）は /v1/cases?unit=… を呼びながら封筒に /v1/cases と書き、400 で落ちた。
   */
  sendDeclaredQuery?: false;
};

const GOLDSKY_PAY_TO = "0x87aB362fEF2106d24762289410a18e7c42304C68";
const GOLDSKY_DOMAIN = "edge.goldsky.com";

/** 本番の Goldsky 9 ルート（2026-10-30 Elliott Charbonneau 依頼）。 */
export const SELLER_RETEST_REQUESTS: readonly SellerRetestRequest[] = [
  // Kristo Intelligence の無料の測り直し（2026-12-06 売り手の申し込み・seller_retest）。目録（cdp_bazaar）にある URL だが、
  // 9 月の 3 回（9/05・9/16・9/23）は no_eligible_accept で一度も払えていない。9/23 の 402 の payTo は EIP-55 の
  // チェックサムが合わない大小混在（0xd4cdA900839C0FED…）で、署名の関門 isSignableEvmAccept（viem isAddress の strict）が落とした。
  // 今の 402（2026-12-06 に直接読んだ）は Base USDC の exact 1 つ・payTo 0xB4FcF8ef…（チェックサム一致）・10000・maxTimeoutSeconds 60・
  // extra { name: "USD Coin", version: "2" }。目録の pay_to・price も同じ。依頼レーンの endpoint 行は source = seller_retest_request
  // の別行（(resource_key, source) で一意）なので目録の行とは重ならず、公開の掲載数からは除かれる（notSellerRetestRequestSourceSql）。
  // 表の先頭に置く: 1 回の実行は先頭から SELLER_RETEST_MAX_PER_RUN（10）件だけで、失敗の続く前の依頼に押し出されないように。
  {
    id: "kristo-2026-12-06-signal",
    requestedOn: "2026-12-06",
    sellerDomain: "kristo-intelligence-api.onrender.com",
    url: "https://kristo-intelligence-api.onrender.com/api/v1/signal",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xB4FcF8ef52b5DC275924AeD2baE94FE6cb7fC844",
    expiresOn: "2027-01-06",
    amountUnits: "10000",
  },
  // 無料の測り直し（seller_retest・2026-12-11 15:07Z host=agentdata-api.com、2026-12-10 14:37Z host=agent402.tools）。
  // 候補は本番 check?url=<host>/ の same_host_listings（各5件・2026-12-11 21:3x UTC に読んだ）。今 402 で、
  // PAYMENT-REQUIRED の accepts に Base USDC（eip155:8453・exact・extra.name "USD Coin" / version "2"・
  // assetTransferMethod 無し）があるもののうち、額が小さい順にホストごと2件。0.10 USDC（100000）を超える物は入れない。
  // 期限は Kristo と同じく依頼日の1か月後。Kristo は表の先頭のまま（tests が固定）。この4件はその直後で、1回の先頭10件に入る。
  // agent402.tools の 2026-11-14 の2件（agent402-2026-11-14-qr / image-convert）は別の1回なので id も URL も変えない。
  // 12/10 の qr は掲載 URL（クエリ無し）。402 の resource.url もそのパス。11/14 の行がクエリ付きを既に持つ。
  // macro-snapshot の 402 は本文 {} を宣言している。permit2 と GatewayWalletBatched は署名しないので、払う accept は上の Base USDC。
  // 同じ額の Celo USDC も qr と macro-snapshot にある。額は同じなので Base（常時のレーン）を書く。
  {
    id: "agentdata-2026-12-11-chain-balances",
    requestedOn: "2026-12-11",
    sellerDomain: "agentdata-api.com",
    url: "https://agentdata-api.com/api/chain/balances",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xe511284Bc9659341C3e5F6398EE5f8f29d6aFe1d",
    expiresOn: "2027-01-11",
    amountUnits: "2000",
  },
  {
    id: "agentdata-2026-12-11-dex-prices",
    requestedOn: "2026-12-11",
    sellerDomain: "agentdata-api.com",
    url: "https://agentdata-api.com/api/dex-prices",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xe511284Bc9659341C3e5F6398EE5f8f29d6aFe1d",
    expiresOn: "2027-01-11",
    amountUnits: "2000",
  },
  {
    id: "agent402-2026-12-10-qr",
    requestedOn: "2026-12-10",
    sellerDomain: "agent402.tools",
    url: "https://agent402.tools/api/qr",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0",
    expiresOn: "2027-01-10",
    amountUnits: "1000",
  },
  {
    id: "agent402-2026-12-10-macro-snapshot",
    requestedOn: "2026-12-10",
    sellerDomain: "agent402.tools",
    url: "https://agent402.tools/api/skill/macro-snapshot",
    method: "POST",
    body: "{}",
    network: BASE_CAIP2,
    payTo: "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0",
    expiresOn: "2027-01-10",
    amountUnits: "1000",
  },
  // 無料の測り直し（seller_retest・グラント戦略の依頼・agents.aigora.org・2026-12-12）。
  // check?url=https://agents.aigora.org/extract の same_host_listings は空（掲載済みの URL を渡すとこの欄は出ない）。
  // check?url=https://agents.aigora.org/ は上限の 5 件（extract・celo/explain・x/search・x/user/posts・tube/summary）。
  // 6 件目の web/brief は /.well-known/x402 の resources にあり、check?url=その URL は not_in_catalog false。
  // 402 は 2026-12-12 06:4x JST に POST {} で読んだ。どれも v2 の PAYMENT-REQUIRED。accept は Celo USDC が 1 つだけ
  // （eip155:42220・exact・asset は Celo の USDC・extra.name "USDC" / version "2"・assetTransferMethod 無し）。
  // Base は無い。額は 3750〜40000 で、0.10 USDC（100000）以下。payTo は下のアドレス（EIP-55 のチェックサム一致）。
  // extra.aigoraContentVersion は署名ドメインの語ではないので、関門は見ない。
  // 本文は extensions.bazaar.info.input.body。スキーマの必須だけ（request_id は任意なので入れない）。
  // 宣言と違う body は seller_request_body_mismatch で買わない。
  // Kristo と 12 月の 4 件は先頭のまま。この 6 件はその直後。1 回の先頭 10 件にはこのうち 5 件まで入り、web/brief は 11 件目。
  // 期限は Kristo と同じく依頼日の 1 か月後。requestedBy は省略（売り手の申し込み）。
  // Celo は OBSERVATORY_CELO_L1_ENABLED=true のときだけ署名する。
  {
    id: "aigora-2026-12-12-extract",
    requestedOn: "2026-12-12",
    sellerDomain: "agents.aigora.org",
    url: "https://agents.aigora.org/extract",
    method: "POST",
    body: '{"url":"https://docs.celo.org/"}',
    network: CELO_CAIP2,
    payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
    expiresOn: "2027-01-12",
    amountUnits: "10000",
  },
  {
    id: "aigora-2026-12-12-celo-explain",
    requestedOn: "2026-12-12",
    sellerDomain: "agents.aigora.org",
    url: "https://agents.aigora.org/celo/explain",
    method: "POST",
    body: '{"tx_hash":"0xabababababababababababababababababababababababababababababababab"}',
    network: CELO_CAIP2,
    payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
    expiresOn: "2027-01-12",
    amountUnits: "10000",
  },
  {
    id: "aigora-2026-12-12-x-search",
    requestedOn: "2026-12-12",
    sellerDomain: "agents.aigora.org",
    url: "https://agents.aigora.org/x/search",
    method: "POST",
    body: '{"query":"example query"}',
    network: CELO_CAIP2,
    payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
    expiresOn: "2027-01-12",
    amountUnits: "3750",
  },
  {
    id: "aigora-2026-12-12-x-user-posts",
    requestedOn: "2026-12-12",
    sellerDomain: "agents.aigora.org",
    url: "https://agents.aigora.org/x/user/posts",
    method: "POST",
    body: '{"username":"@example"}',
    network: CELO_CAIP2,
    payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
    expiresOn: "2027-01-12",
    amountUnits: "3938",
  },
  {
    id: "aigora-2026-12-12-tube-summary",
    requestedOn: "2026-12-12",
    sellerDomain: "agents.aigora.org",
    url: "https://agents.aigora.org/tube/summary",
    method: "POST",
    body: '{"url":"https://www.youtube.com/watch?v=abcdefghijk","language":"en"}',
    network: CELO_CAIP2,
    payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
    expiresOn: "2027-01-12",
    amountUnits: "10000",
  },
  {
    id: "aigora-2026-12-12-web-brief",
    requestedOn: "2026-12-12",
    sellerDomain: "agents.aigora.org",
    url: "https://agents.aigora.org/web/brief",
    method: "POST",
    body: '{"url":"https://acme.dev/"}',
    network: CELO_CAIP2,
    payTo: "0x9478B729d8FE37575fE79FDe6259e0179a839d15",
    expiresOn: "2027-01-12",
    amountUnits: "40000",
  },
  // 無料の測り直し（seller_retest・2026-12-12 17:49Z host=47.85.56.25、2026-12-13 14:56Z host=city-hour.worker.beacon.host）。
  // どちらも目録に無い（check?url=https://<host>/ は not_in_catalog true・same_host_listings 空）。URL は申し込みの本文と
  // 各ホストの /.well-known/x402 から。402 は 2026-12-13 21:5x UTC に直接読んだ。どれも v2 の PAYMENT-REQUIRED で、
  // accept は Base USDC の exact 1 つ（extra.name "USD Coin" / version "2"）。docsmith の asset は大小が正規と違う
  // （…bda02913）が、照合は小文字で比べる。payTo は EIP-55 のチェックサム一致。
  // docsmith（47.85.56.25.sslip.io）は額の小さい順に2件（invoice/parse 10000・table/normalize 20000。text/extract も 20000）。
  // 本文は 402 の extensions.bazaar.info.input.body（売り手の例）をそのまま。City Hour は GET で、既定の New York。
  // 期限は依頼日の1か月後。前の依頼は全部買い終わっているので、この3件は1回の先頭10件に入る。
  {
    id: "docsmith-2026-12-12-invoice-parse",
    requestedOn: "2026-12-12",
    sellerDomain: "47.85.56.25.sslip.io",
    url: "https://47.85.56.25.sslip.io/v1/invoice/parse",
    method: "POST",
    body: '{"contentBase64":"SW52b2ljZSBJTlYtMjA0MSBmcm9tIEFjbWUgTHRkLCAyMDI2LTEyLTA1LCB0b3RhbCBcLDIzNC41NiBVU0Q="}',
    network: BASE_CAIP2,
    payTo: "0x7D3142475b7f1E59908f44990267bA06aBEB7B8D",
    expiresOn: "2027-01-12",
    amountUnits: "10000",
  },
  {
    id: "docsmith-2026-12-12-table-normalize",
    requestedOn: "2026-12-12",
    sellerDomain: "47.85.56.25.sslip.io",
    url: "https://47.85.56.25.sslip.io/v1/table/normalize",
    method: "POST",
    body: '{"contentBase64":"bmFtZTthbW91bnQKQWNtZTsxIDIzNCw1MAoKQWNtZTsxIDIzNCw1MApCZXRhOw=="}',
    network: BASE_CAIP2,
    payTo: "0x7D3142475b7f1E59908f44990267bA06aBEB7B8D",
    expiresOn: "2027-01-12",
    amountUnits: "20000",
  },
  {
    id: "cityhour-2026-12-13-windows",
    requestedOn: "2026-12-13",
    sellerDomain: "city-hour.worker.beacon.host",
    url: "https://city-hour.worker.beacon.host/v1/windows",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x79379351f733b36FDad6cF459E7012e469a46835",
    expiresOn: "2027-01-13",
    amountUnits: "5000",
  },
  // Celo の x402 facilitator の discovery feed（https://api.x402.celo.org/discovery/resources）の24本の測り直し。
  // 依頼元: Prezenti (Celo facilitator), 2026-12-14。売り手側を 12/14 に更新したので測り直してほしいという頼み。
  // 売り手本人の申し込みではないので requestedBy は "vet402"（売り手頁の「測り直しの申し込み」には出さない）。
  // 値（network・payTo・額・本文）は feed の Celo USDC の accept と extensions.bazaar.info.input をそのまま。
  // 2026-12-14 22:4x UTC に無払いの要求で 402 を直接読み、23本は額と payTo が feed と一致（x/posts/search だけ 404）。
  // L0 の関門はこのレーンに無い（依頼レーンは 402 の照合だけ）。額・payTo・本文が合わなければ買わない（既存の照合のまま）。
  // 合計 189879（0.189879 USDC）。1件の最大は abapays の 50000。期限は依頼日の1か月後。
  // 前の依頼は全部買い終わっている（本番台帳 2026-12-14 22:4x UTC）。1回の実行は先頭10件なので、24本は3回に分かれる。
  {
    id: "celofeed-2026-12-14-abapays-pay-x402",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "agents.abapays.com",
    url: "https://agents.abapays.com/api/pay/x402",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x5df8aE2B963165b735B18Ca86B1ea448d2AA032C",
    expiresOn: "2027-01-14",
    amountUnits: "50000",
  },
  {
    id: "celofeed-2026-12-14-chainmarket-api-sanctioned-crypto-wallets",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "api.chainmarket-api.workers.dev",
    url: "https://api.chainmarket-api.workers.dev/api/crypto/sanctioned-crypto-wallets",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xb8491F953e6860D3b5840b73c60883Ff099ceAfA",
    expiresOn: "2027-01-14",
    amountUnits: "2000",
  },
  {
    id: "celofeed-2026-12-14-chainmarket-api-bcb-brazil-central-bank",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "api.chainmarket-api.workers.dev",
    url: "https://api.chainmarket-api.workers.dev/api/finance/bcb-brazil-central-bank",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xb8491F953e6860D3b5840b73c60883Ff099ceAfA",
    expiresOn: "2027-01-14",
    amountUnits: "2000",
  },
  {
    id: "celofeed-2026-12-14-fadeandco-espn-soccer-scoreboard",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "api.fadeandco.workers.dev",
    url: "https://api.fadeandco.workers.dev/api/dev/espn-soccer-scoreboard",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xb8491F953e6860D3b5840b73c60883Ff099ceAfA",
    expiresOn: "2027-01-14",
    amountUnits: "2000",
  },
  {
    id: "celofeed-2026-12-14-healthtravel-api-marketwatch",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "api.healthtravel-api.workers.dev",
    url: "https://api.healthtravel-api.workers.dev/api/travel/marketwatch",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xb8491F953e6860D3b5840b73c60883Ff099ceAfA",
    expiresOn: "2027-01-14",
    amountUnits: "4000",
  },
  {
    id: "celofeed-2026-12-14-jobsproperty-api-glassdoor",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "api.jobsproperty-api.workers.dev",
    url: "https://api.jobsproperty-api.workers.dev/api/jobs/glassdoor",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xb8491F953e6860D3b5840b73c60883Ff099ceAfA",
    expiresOn: "2027-01-14",
    amountUnits: "10000",
  },
  {
    id: "celofeed-2026-12-14-tradeenergy-api-uk-trade-tariff",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "api.tradeenergy-api.workers.dev",
    url: "https://api.tradeenergy-api.workers.dev/api/logistics/uk-trade-tariff",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xb8491F953e6860D3b5840b73c60883Ff099ceAfA",
    expiresOn: "2027-01-14",
    amountUnits: "2000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-antseed-chat-completions",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/antseed/v1/chat/completions",
    method: "POST",
    body: '{"model":"openai/gpt-oss-120b","max_tokens":1024,"messages":[{"role":"user","content":"Say hello."}]}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "10000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-chainstack-celo",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/chainstack/celo",
    method: "POST",
    body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "10000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-browser-sessions",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/browser/sessions",
    method: "POST",
    body: '{"durationMinutes":1}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "3606",
  },
  {
    id: "celofeed-2026-12-14-usebuy-reddit-posts-search",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/reddit/posts/search",
    method: "POST",
    body: '{"query":"example"}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "5000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-tiktok-profile-scraper",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/tiktok/tools/apify-apidojo-tiktok-profile-scraper",
    method: "POST",
    body: '{"body":{},"maxResults":1}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "3600",
  },
  {
    // Not in the Celo facilitator feed (re-checked 2026-12-16); already bought once, so kept as the record.
    id: "celofeed-2026-12-14-usebuy-x-posts-search",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/x/posts/search",
    method: "POST",
    body: '{"query":"celo"}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "3920",
  },
  {
    id: "celofeed-2026-12-14-usebuy-x-check-follow",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-check-follow",
    method: "POST",
    body: '{"queryParams":{"user_name":"example","follows":"example"}}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "5000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-x-latest-post-comments",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-latest-post-comments",
    method: "POST",
    body: '{"queryParams":{"tweet_id":"example"}}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "5000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-x-tweet-detail",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-tweet-detail",
    method: "POST",
    body: '{"queryParams":{"tweet_id":"example"}}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "5000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-x-user-about",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-user-about",
    method: "POST",
    body: '{"queryParams":{"screen_name":"example"}}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "5000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-x-user-followers",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-user-followers",
    method: "POST",
    body: '{"queryParams":{"screen_name":"example"}}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "5000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-x-user-post-tweet",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-user-post-tweet",
    method: "POST",
    body: '{"queryParams":{}}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "5000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-x-user-profile",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-user-profile",
    method: "POST",
    body: '{"queryParams":{}}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "5000",
  },
  {
    id: "celofeed-2026-12-14-legible-check-fear-greed",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "legible-check.ezealfa.workers.dev",
    url: "https://legible-check.ezealfa.workers.dev/market/fear-greed",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xc8844b6D05f5758A355E765e9f9841D5D1953E16",
    expiresOn: "2027-01-14",
    amountUnits: "10000",
  },
  {
    id: "celofeed-2026-12-14-legible-check-funding",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "legible-check.ezealfa.workers.dev",
    url: "https://legible-check.ezealfa.workers.dev/market/funding",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xc8844b6D05f5758A355E765e9f9841D5D1953E16",
    expiresOn: "2027-01-14",
    amountUnits: "10000",
  },
  {
    id: "celofeed-2026-12-14-legible-check-top-movers",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "legible-check.ezealfa.workers.dev",
    url: "https://legible-check.ezealfa.workers.dev/x402/top-movers",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xc8844b6D05f5758A355E765e9f9841D5D1953E16",
    expiresOn: "2027-01-14",
    amountUnits: "10000",
  },
  {
    id: "celofeed-2026-12-14-usebuy-google-vm",
    requestedBy: "vet402",
    requestedOn: "2026-12-14",
    sellerDomain: "usebuy.ai",
    url: "https://usebuy.ai/google/vm",
    method: "POST",
    body: '{"script":"uname -a"}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-14",
    amountUnits: "16753",
  },
  {
    // Missed from the 2026-12-14 block: in the Celo facilitator feed (Celo USDC 5000, same payTo); unpaid 402 re-checked 2026-12-16.
    id: "celofeed-2026-12-16-usebuy-x-post-comments",
    requestedBy: "vet402",
    requestedOn: "2026-12-16",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-post-comments",
    method: "POST",
    body: '{"queryParams":{"tweet_id":"example"}}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-16",
    amountUnits: "5000",
  },
  {
    // 2026-11-17 vet402.com: not a seller request. Brave launched x402 Search on Base (Base announced 11/13);
    // the CDP Bazaar no longer lists it, so the catalog lane will not buy it. One purchase to record it like any seller.
    id: "brave-2026-11-17-web-search",
    requestedBy: "vet402",
    requestedOn: "2026-11-17",
    sellerDomain: "search.agent.s.brave.app",
    url: "https://search.agent.s.brave.app/res/v1/web/search?q=x402",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xFFa76529d7e733C7671190b374819d8eDA2b9D04",
    expiresOn: "2026-12-17",
    amountUnits: "5000",
  },
  {
    id: "goldsky-2026-10-30-evm-rpc",
    requestedOn: "2026-10-30",
    sellerDomain: GOLDSKY_DOMAIN,
    url: "https://edge.goldsky.com/standard/evm/8453",
    method: "POST",
    body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}',
    network: BASE_CAIP2,
    payTo: GOLDSKY_PAY_TO,
    expiresOn: "2027-04-30",
    amountUnits: "5000",
  },
  {
    id: "goldsky-2026-10-30-feeds-wallets-balances",
    requestedOn: "2026-10-30",
    sellerDomain: GOLDSKY_DOMAIN,
    url: `https://edge.goldsky.com/data/feeds/wallets/balances?address=${SELLER_RETEST_PAYER_PLACEHOLDER}`,
    method: "GET",
    network: BASE_CAIP2,
    payTo: GOLDSKY_PAY_TO,
    expiresOn: "2027-04-30",
    amountUnits: "5000",
  },
  {
    id: "goldsky-2026-10-30-feeds-wallets-transfers",
    requestedOn: "2026-10-30",
    sellerDomain: GOLDSKY_DOMAIN,
    url: `https://edge.goldsky.com/data/feeds/wallets/transfers?address=${SELLER_RETEST_PAYER_PLACEHOLDER}`,
    method: "GET",
    network: BASE_CAIP2,
    payTo: GOLDSKY_PAY_TO,
    expiresOn: "2027-04-30",
    amountUnits: "5000",
  },
  {
    id: "goldsky-2026-10-30-feeds-tokens",
    requestedOn: "2026-10-30",
    sellerDomain: GOLDSKY_DOMAIN,
    url: `https://edge.goldsky.com/data/feeds/tokens?tokens=base:${SELLER_RETEST_USDC_PLACEHOLDER}`,
    method: "GET",
    network: BASE_CAIP2,
    payTo: GOLDSKY_PAY_TO,
    expiresOn: "2027-04-30",
    amountUnits: "5000",
  },
  {
    id: "goldsky-2026-10-30-polymarket-activity",
    requestedOn: "2026-10-30",
    sellerDomain: GOLDSKY_DOMAIN,
    url: "https://edge.goldsky.com/data/polymarket/activity",
    method: "GET",
    network: BASE_CAIP2,
    payTo: GOLDSKY_PAY_TO,
    expiresOn: "2027-04-30",
    amountUnits: "5000",
  },
  {
    id: "goldsky-2026-10-30-polymarket-positions",
    requestedOn: "2026-10-30",
    sellerDomain: GOLDSKY_DOMAIN,
    url: `https://edge.goldsky.com/data/polymarket/positions?address=${SELLER_RETEST_PAYER_PLACEHOLDER}`,
    method: "GET",
    network: BASE_CAIP2,
    payTo: GOLDSKY_PAY_TO,
    expiresOn: "2027-04-30",
    amountUnits: "5000",
  },
  {
    id: "goldsky-2026-10-30-polymarket-balances",
    requestedOn: "2026-10-30",
    sellerDomain: GOLDSKY_DOMAIN,
    url: `https://edge.goldsky.com/data/polymarket/balances?address=${SELLER_RETEST_PAYER_PLACEHOLDER}`,
    method: "GET",
    network: BASE_CAIP2,
    payTo: GOLDSKY_PAY_TO,
    expiresOn: "2027-04-30",
    amountUnits: "5000",
  },
  {
    id: "goldsky-2026-10-30-blocks-base-number",
    requestedOn: "2026-10-30",
    sellerDomain: GOLDSKY_DOMAIN,
    url: `https://edge.goldsky.com/data/blocks/base?number=${SELLER_RETEST_BASE_BLOCK_NUMBER}`,
    method: "GET",
    network: BASE_CAIP2,
    payTo: GOLDSKY_PAY_TO,
    expiresOn: "2027-04-30",
    amountUnits: "5000",
  },
  {
    id: "goldsky-2026-10-30-blocks-base-head",
    requestedOn: "2026-10-30",
    sellerDomain: GOLDSKY_DOMAIN,
    url: "https://edge.goldsky.com/data/blocks/base/head",
    method: "GET",
    network: BASE_CAIP2,
    payTo: GOLDSKY_PAY_TO,
    expiresOn: "2027-04-30",
    amountUnits: "5000",
  },
  /** Lupa の Dólar AR API（2026-11-10 Marce が X で依頼。CDP Bazaar に未掲載。402 は 11/10 20:3x JST に読んで照合）。 */
  {
    id: "lupapago-2026-11-10-fx-ar",
    requestedOn: "2026-11-10",
    sellerDomain: "api.lupapago.com",
    url: "https://api.lupapago.com/v1/fx/ar",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x6fc99c8a5334e00f6fce854700959930a3c62dbc",
    expiresOn: "2026-12-10",
    amountUnits: "2000",
  },
  /** Agent402.tools の買い直し（2026-11-14 売り手がメールで依頼。11/13 の WARN の後、出力の宣言を image/png・image/jpeg の binary に直した）。402 は 2026-11-14 15:0x JST に読んで Base USDC の accept を照合。 */
  {
    id: "agent402-2026-11-14-qr",
    requestedOn: "2026-11-14",
    sellerDomain: "agent402.tools",
    url: "https://agent402.tools/api/qr?text=https%3A%2F%2Fagent402.tools&size=256",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0",
    expiresOn: "2026-12-14",
    amountUnits: "1000",
  },
  {
    id: "agent402-2026-11-14-image-convert",
    requestedOn: "2026-11-14",
    sellerDomain: "agent402.tools",
    url: "https://agent402.tools/api/image-convert",
    method: "POST",
    body: '{"image":"iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAJUlEQVR4AYXBAQEAIAyAMKSSnUxrJ99AtrXPfXxIkCBBggQJEgZ5JwJ01a+JcwAAAABJRU5ErkJggg==","format":"jpeg","quality":80}',
    network: BASE_CAIP2,
    payTo: "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0",
    expiresOn: "2026-12-14",
    amountUnits: "5000",
  },
  /** Prezenti M3 のための Celo の1回。売り手の依頼ではない。402 は 2026-11-12 14:3x JST に読んで照合（accepts は Celo・Arc・Base の3つ）。 */
  {
    id: "blockscout-2026-11-12-celo-addresses",
    requestedBy: "vet402",
    requestedOn: "2026-11-12",
    sellerDomain: "api.blockscout.com",
    url: "https://api.blockscout.com/42220/api/v2/addresses",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x242ba6d68ffeb4a098b591b32d370f973ff882b7",
    expiresOn: "2026-12-12",
    amountUnits: "2000",
  },  /** blockscout の買い直し（2026-11-12）。前の回は宣言の見本（型の名前）をクエリに入れて 422 だった。今は型の名前の見本は送らない。 */
  {
    id: "blockscout-2026-11-13-celo-addresses-noquery",
    requestedBy: "vet402",
    requestedOn: "2026-11-12",
    sellerDomain: "api.blockscout.com",
    url: "https://api.blockscout.com/42220/api/v2/addresses",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x242ba6d68ffeb4a098b591b32d370f973ff882b7",
    expiresOn: "2026-12-12",
    amountUnits: "2000",
  },
  /** Prezenti M3 のための Celo の1回（目録の外。売り手の依頼ではない）。USAT と USDC の2つを受ける。払うのは USDC だけ。402 は 2026-11-12 14:4x JST に読んで Celo USDC の accept を照合。 */
  {
    id: "agent-embassy-2026-11-12-celo-verify",
    requestedBy: "vet402",
    requestedOn: "2026-11-12",
    sellerDomain: "agent-embassy-celo.fly.dev",
    url: "https://agent-embassy-celo.fly.dev/v1/check/verify",
    method: "POST",
    body: '{"url":"https://example.com"}',
    network: CELO_CAIP2,
    payTo: "0xD004278bC57FE4B9F743ABf17d713ed4169A88E9",
    expiresOn: "2026-12-12",
    amountUnits: "1000",
  },

  /** Prezenti M3 のための Celo の1回（目録の外。売り手の依頼ではない）。402 は 2026-11-12 14:4x JST に読んで Celo USDC の accept を照合。 */
  {
    id: "open-rails-2026-11-12-celo-block",
    requestedBy: "vet402",
    requestedOn: "2026-11-12",
    sellerDomain: "open-rails-data-agent.shablony-pro.workers.dev",
    url: "https://open-rails-data-agent.shablony-pro.workers.dev/celo/block",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x5a8DbD4788584f9C4B59eB64087a1A18fc2f7952",
    expiresOn: "2026-12-12",
    amountUnits: "500",
  },
  /** Prezenti M3 のための Celo の1回（目録の外。売り手の依頼ではない）。402 は 2026-11-12 14:4x JST に読んで Celo USDC の accept を照合。 */
  {
    id: "paycrawl-2026-11-12-celo-article",
    requestedBy: "vet402",
    requestedOn: "2026-11-12",
    sellerDomain: "paycrawl-gateway.raghu250407.workers.dev",
    url: "https://paycrawl-gateway.raghu250407.workers.dev/agent/page/article-1",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x24c9DEAF91f462EE6705F710C4D0aadCbD64b4E7",
    expiresOn: "2026-12-12",
    amountUnits: "1000",
  },
  /** Prezenti M3 のための Celo の1回（目録の外。売り手の依頼ではない）。cUSD・USDC・USDT・USA₮ を受ける。払うのは USDC だけ。402 は 2026-11-13 10:3x JST に読んで Celo USDC の accept（10000）を照合。 */
  {
    id: "landingen24h-2026-11-13-celo-ar-dolar",
    requestedBy: "vet402",
    requestedOn: "2026-11-13",
    sellerDomain: "landingen24h.com",
    url: "https://landingen24h.com/celo/ar/dolar",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xb6d00A148AD63Fd9CCDd484B687c6012bA1561E1",
    expiresOn: "2026-12-12",
    amountUnits: "10000",
  },
  // Prezenti M3 の Celo の1回ずつ（2026-11-27・売り手の依頼ではない）。x402atlas.xyz の2口は必須のクエリに例が無く、
  // 予約購入（pinned-purchases.ts・prezenti-m3-celo-x402atlas）では値を送れず 02:44 UTC に 422 だった（お金は動いていない）。
  // 予約の行はスイープ窓（6日）で窓の終わり（11-29）まで選ばれないので、値つきの URL をこの表で 1 回だけ買う。
  // 値の出どころ: 402 と目録は必須の名前と型だけで例が無い。説明文は「network=ethereum」、同じ売り手の block-number は
  // 「upstream: public-ethereum-rpc」と Ethereum の高さを返した（Celo の高さではない）ので、値は Ethereum に実在する物にした。
  //   erc20-balance: address＝vet402 の Celo の支払い元（公開）、contract＝Ethereum の USDC（eth_call symbol() が USDC）。
  //     Celo の USDC（0xcebA9300…）は Ethereum にコードが無い（eth_getCode が 0x）ので送らない。
  //   erc721-tokens: contract＝BAYC（supportsInterface(0x780e9d63)＝ERC721Enumerable が true）、owner＝その #1 の保有者
  //     （ownerOf(1)・balanceOf＝1・tokenOfOwnerByIndex(owner,0)＝1、2026-11-27 04:3x UTC に Ethereum の RPC で確認）、limit＝1。
  // 402 は 2026-11-27 04:25 UTC に読んで Celo の USDC の accept（payTo 0x2632a66e…・2000 と 5000）を照合。
  {
    id: "x402atlas-2026-11-27-celo-erc20-balance",
    requestedBy: "vet402",
    requestedOn: "2026-11-27",
    sellerDomain: "x402atlas.xyz",
    url: "https://x402atlas.xyz/api/chain/erc20-balance?address=0xc9c7b38c0942914fc8ea12063bc92dcd3b581670&contract=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x2632a66e376090565F84794705970B96E75C5C2A",
    expiresOn: "2026-12-12",
    amountUnits: "2000",
  },
  {
    id: "x402atlas-2026-11-27-celo-erc721-tokens",
    requestedBy: "vet402",
    requestedOn: "2026-11-27",
    sellerDomain: "x402atlas.xyz",
    url: "https://x402atlas.xyz/api/chain/erc721-tokens?contract=0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D&owner=0x46efbaedc92067e6d60e84ed6395099723252496&limit=1",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x2632a66e376090565F84794705970B96E75C5C2A",
    expiresOn: "2026-12-12",
    amountUnits: "5000",
  },
  // 無料の測り直し（2026-12-20 売り手のメール・lonestaroracle.xyz・9 host）。売り手の言い分: 以前の配送なしは出品の例が汎用の
  // プレースホルダだったから。各出品に本物の例を載せ直した。目録（cdp_bazaar）の過去の購入は 9〜10 月に 400/422
  // （stake は symbol=AAPL を送って「Asset AAPL not supported」など）。今回の URL・本文は、2026-12-20 05:3x UTC に未払いで読んだ
  // 各 402（v2 の PAYMENT-REQUIRED）の extensions.bazaar.info.input（売り手の例）をそのまま。例付きの要求でも 402 は同じ条件:
  // Base USDC の exact（extra.name "USD Coin" / version "2"）・payTo 0x52Ab5391…（EIP-55 一致）・maxTimeoutSeconds 300。
  // 同じ 402 に Solana と Arc testnet（eip155:5042）、portfolio は eip155:4663 も並ぶが、払うのは Base だけ。
  // rattler.lonestaroracle.xyz/audit は 2.00 USDC（2000000）で、この表の 1 件の線（0.25 USDC）を超えるので入れない。
  // payTo は実績のある売り手（delivered の日が 41 日・初回 2026-09-02）なので、実績のない売り手の 1 件 $0.10 の枠には当たらない。
  // 8 件の合計 0.60 USDC。受取先の日次 $2 の内側（直近 14 日のこの受取先の 1 日の最大 0.25）。期限は依頼日の 1 か月後。
  // 表の末尾に置く（Celo の feed の塊の位置は tests が固定）。2026-12-20 時点の待ちは usebuy の 1 件だけなので、1 回の先頭 10 件に入る。
  {
    id: "lonestaroracle-2026-12-20-stake-report",
    requestedOn: "2026-12-20",
    sellerDomain: "stake.lonestaroracle.xyz",
    url: "https://stake.lonestaroracle.xyz/report?symbol=ETH",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x52Ab53912D37759B2ad364f22dD06B16714b6C06",
    expiresOn: "2027-01-20",
    amountUnits: "50000",
  },
  {
    id: "lonestaroracle-2026-12-20-aero-pool",
    requestedOn: "2026-12-20",
    sellerDomain: "aero.lonestaroracle.xyz",
    url: "https://aero.lonestaroracle.xyz/pool?address=0xcDAC0d6c6C59727a65F871236188350531885C43",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x52Ab53912D37759B2ad364f22dD06B16714b6C06",
    expiresOn: "2027-01-20",
    amountUnits: "50000",
  },
  {
    id: "lonestaroracle-2026-12-20-contract-verify",
    requestedOn: "2026-12-20",
    sellerDomain: "contract.lonestaroracle.xyz",
    url: "https://contract.lonestaroracle.xyz/verify?address=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48&chain=eth",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x52Ab53912D37759B2ad364f22dD06B16714b6C06",
    expiresOn: "2027-01-20",
    amountUnits: "50000",
  },
  {
    id: "lonestaroracle-2026-12-20-conflict",
    requestedOn: "2026-12-20",
    sellerDomain: "conflict.lonestaroracle.xyz",
    url: "https://conflict.lonestaroracle.xyz/conflict?country=Sudan",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x52Ab53912D37759B2ad364f22dD06B16714b6C06",
    expiresOn: "2027-01-20",
    amountUnits: "50000",
  },
  {
    id: "lonestaroracle-2026-12-20-doc-convert",
    requestedOn: "2026-12-20",
    sellerDomain: "doc.lonestaroracle.xyz",
    url: "https://doc.lonestaroracle.xyz/convert",
    method: "POST",
    body: '{"url":"https://bitcoin.org/bitcoin.pdf"}',
    network: BASE_CAIP2,
    payTo: "0x52Ab53912D37759B2ad364f22dD06B16714b6C06",
    expiresOn: "2027-01-20",
    amountUnits: "50000",
  },
  {
    id: "lonestaroracle-2026-12-20-portfolio-analyze",
    requestedOn: "2026-12-20",
    sellerDomain: "portfolio.lonestaroracle.xyz",
    url: "https://portfolio.lonestaroracle.xyz/analyze?tickers=AAPL,MSFT,NVDA,SPY&weights=0.4,0.3,0.2,0.1",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x52Ab53912D37759B2ad364f22dD06B16714b6C06",
    expiresOn: "2027-01-20",
    amountUnits: "100000",
  },
  {
    id: "lonestaroracle-2026-12-20-bundle-scan",
    requestedOn: "2026-12-20",
    sellerDomain: "bundle.lonestaroracle.xyz",
    url: "https://bundle.lonestaroracle.xyz/scan?address=0x66Bdf3fab6C83275F23253c90443365279380ba3",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x52Ab53912D37759B2ad364f22dD06B16714b6C06",
    expiresOn: "2027-01-20",
    amountUnits: "100000",
  },
  {
    id: "lonestaroracle-2026-12-20-content-repurpose",
    requestedOn: "2026-12-20",
    sellerDomain: "content.lonestaroracle.xyz",
    url: "https://content.lonestaroracle.xyz/repurpose",
    method: "POST",
    body: '{"url":"https://ethereum.org/what-is-ethereum/","tone":"professional"}',
    network: BASE_CAIP2,
    payTo: "0x52Ab53912D37759B2ad364f22dD06B16714b6C06",
    expiresOn: "2027-01-20",
    amountUnits: "150000",
  },
  // 無料の測り直し（2026-12-20 売り手のメール・zaptoll.com・design partner として不足と壊れた所を知りたい）。
  // 対象は https://zaptoll.com/.well-known/x402 の manifest にある GET の 4 件。今回の URL は、2026-12-20 に未払いで読んだ
  // 各 402 の例をそのまま: token-verdict は extensions.bazaar.info.input.queryParams（本文に example.request が無い）、
  // 他の 3 件は本文の example.request。例付きの要求でも 402 は同じ条件: Base USDC の exact（extra.name "USD Coin" / version "2"）・
  // payTo 0xC37944C2…（EIP-55 一致）・maxTimeoutSeconds 60。本文は x402Version 1（maxAmountRequired）、PAYMENT-REQUIRED は v2。
  // 入れないもの: /x402/slipcheck は POST で領収書の画像（base64）が要る。/x402/fieldpanel/* は 2〜10 USDC で 1 件の線（0.25 USDC）を超える。
  // /v1/* は accepts が空（ZapToll の API キーとクレジットで払う）で 402 の支払いが無い。
  // zaptoll.com は vet402 の台帳に delivered の行が無い（実績のない売り手）。4 件とも 1 件 $0.10 の枠の内側。
  // 4 件の合計 0.076 USDC。受取先の日次 $2・登録ドメインの日次 $3・実績のない売り手の日次 $3 の内側。期限は依頼日の 1 か月後。
  // 表の末尾に置く（Celo の feed の塊の位置は tests が固定）。
  {
    id: "zaptoll-2026-12-20-token-verdict",
    requestedOn: "2026-12-20",
    sellerDomain: "zaptoll.com",
    url: "https://zaptoll.com/x402/token-verdict?address=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN&chain=solana",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xC37944C2d2328e7F3409b5feB9B21A2c762dC2dD",
    expiresOn: "2027-01-20",
    amountUnits: "20000",
  },
  {
    id: "zaptoll-2026-12-20-property-lookup",
    requestedOn: "2026-12-20",
    sellerDomain: "zaptoll.com",
    url: "https://zaptoll.com/x402/property-lookup?address=350+5th+Ave%2C+New+York%2C+NY+10118",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xC37944C2d2328e7F3409b5feB9B21A2c762dC2dD",
    expiresOn: "2027-01-20",
    amountUnits: "50000",
  },
  {
    id: "zaptoll-2026-12-20-stock-quote",
    requestedOn: "2026-12-20",
    sellerDomain: "zaptoll.com",
    url: "https://zaptoll.com/x402/stock-quote?tickers=NVDA%2CAAPL",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xC37944C2d2328e7F3409b5feB9B21A2c762dC2dD",
    expiresOn: "2027-01-20",
    amountUnits: "3000",
  },
  {
    id: "zaptoll-2026-12-20-crypto-quote",
    requestedOn: "2026-12-20",
    sellerDomain: "zaptoll.com",
    url: "https://zaptoll.com/x402/crypto-quote?symbols=BTC%2CETH%2CSOL",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xC37944C2d2328e7F3409b5feB9B21A2c762dC2dD",
    expiresOn: "2027-01-20",
    amountUnits: "3000",
  },
  // 無料の測り直し（seller_retest・2026-12-19 UTC host=x402.delynith.com）。
  // URL は https://x402.delynith.com/.well-known/x402 の endpoints と catalog。402 は 2026-12-20 に未払いで読んだ。
  // 例は extensions.bazaar.info.input.queryParams をそのまま（llms.txt の 0x… プレースホルダではなく 402 が返す例）。
  // どれも v2 の PAYMENT-REQUIRED。accept は Base USDC の exact 1 つ（extra.name "USD Coin" / version "2"）・payTo 0x22d16E7…・
  // maxTimeoutSeconds 120。typed-data-risk / safe-risk / preflight は入れない（4 件の上限のため額の小さい 10000 を4本）。
  // 4 件の合計 0.04 USDC。期限は依頼日の 1 か月後。ZapToll の直後に置く。
  {
    id: "delynith-2026-12-20-contract-risk",
    requestedOn: "2026-12-20",
    sellerDomain: "x402.delynith.com",
    url: "https://x402.delynith.com/v1/contract-risk?chain=base&address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x22d16E70361597080E3354EbcA25bd1cD11bD6E2",
    expiresOn: "2027-01-20",
    amountUnits: "10000",
  },
  {
    id: "delynith-2026-12-20-token-risk",
    requestedOn: "2026-12-20",
    sellerDomain: "x402.delynith.com",
    url: "https://x402.delynith.com/v1/token-risk?chain=base&address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x22d16E70361597080E3354EbcA25bd1cD11bD6E2",
    expiresOn: "2027-01-20",
    amountUnits: "10000",
  },
  {
    id: "delynith-2026-12-20-calldata-risk",
    requestedOn: "2026-12-20",
    sellerDomain: "x402.delynith.com",
    url: "https://x402.delynith.com/v1/calldata-risk?data=0x095ea7b30000000000000000000000001111111111111111111111111111111111111111ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff&value=0",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x22d16E70361597080E3354EbcA25bd1cD11bD6E2",
    expiresOn: "2027-01-20",
    amountUnits: "10000",
  },
  {
    id: "delynith-2026-12-20-eip7702-risk",
    requestedOn: "2026-12-20",
    sellerDomain: "x402.delynith.com",
    url: "https://x402.delynith.com/v1/eip7702-risk?chain=base&address=0x22d16E70361597080E3354EbcA25bd1cD11bD6E2",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x22d16E70361597080E3354EbcA25bd1cD11bD6E2",
    expiresOn: "2027-01-20",
    amountUnits: "10000",
  },
  // 無料の測り直し（seller_retest・2026-12-19 UTC host=lotcost.worker.beacon.host）。
  // 出品は /.well-known/x402 の 1 件（POST /v1/landed/check）だけ。402 は 2026-12-20 に売り手の例本文で未払いで読んだ。
  // 本文は extensions.bazaar.info.input.body を JSON 文字列にしたもの（キー順は例のとおり）。Base USDC exact 10000・payTo 0x87c372…・
  // maxTimeoutSeconds 300。ホストに他の x402 出品が無いので 1 件。合計 0.01 USDC。
  {
    id: "lotcost-2026-12-20-landed-check",
    requestedOn: "2026-12-20",
    sellerDomain: "lotcost.worker.beacon.host",
    url: "https://lotcost.worker.beacon.host/v1/landed/check",
    method: "POST",
    body: '{"currency":"USD","marginBps":4000,"rows":[{"sku":"LAMP","qty":12,"goods":"120.00","direct":"6.00","grams":6000,"cm3":96000},{"sku":"STOOL","qty":6,"goods":"180.00","direct":"12.00","grams":18000,"cm3":288000}],"charges":[{"ref":"Freight","amount":"60.01","by":"weight"},{"ref":"Insurance","amount":"5.00","by":"value"}]}',
    network: BASE_CAIP2,
    payTo: "0x87c372788808f03E7250a335497EF3236aC949b2",
    expiresOn: "2027-01-20",
    amountUnits: "10000",
  },
  // 無料の測り直し（seller_retest・2026-12-19 UTC host=relayrace.info）。
  // URL は https://relayrace.info/.well-known/x402 の resourceAccepts。402 は 2026-12-20 に各 example 本文で未払いで読んだ。
  // 額の小さい Base USDC の exact 4 件（各 2000・0.002 USDC）。payTo 0x175562… は resourceAccepts で共通。maxTimeoutSeconds 120。
  // catalog_audit（10000）や documents/extract（15000）は 4 件の枠内でも合計を抑えるため 2000 の4本。合計 0.008 USDC。
  {
    id: "relayrace-2026-12-20-crypto-price",
    requestedOn: "2026-12-20",
    sellerDomain: "relayrace.info",
    url: "https://relayrace.info/agentmarket/v1/crypto/price",
    method: "POST",
    body: '{"pair":"BTC-USD"}',
    network: BASE_CAIP2,
    payTo: "0x175562431dFcb38aB3a1762B7fc1fbC08A93BbbB",
    expiresOn: "2027-01-20",
    amountUnits: "2000",
  },
  {
    id: "relayrace-2026-12-20-crypto-gas",
    requestedOn: "2026-12-20",
    sellerDomain: "relayrace.info",
    url: "https://relayrace.info/agentmarket/v1/crypto/gas",
    method: "POST",
    body: '{"chain":"base"}',
    network: BASE_CAIP2,
    payTo: "0x175562431dFcb38aB3a1762B7fc1fbC08A93BbbB",
    expiresOn: "2027-01-20",
    amountUnits: "2000",
  },
  {
    id: "relayrace-2026-12-20-crypto-hash",
    requestedOn: "2026-12-20",
    sellerDomain: "relayrace.info",
    url: "https://relayrace.info/agentmarket/v1/crypto/hash",
    method: "POST",
    body: '{"text":"agentmarket"}',
    network: BASE_CAIP2,
    payTo: "0x175562431dFcb38aB3a1762B7fc1fbC08A93BbbB",
    expiresOn: "2027-01-20",
    amountUnits: "2000",
  },
  {
    id: "relayrace-2026-12-20-geo-distance",
    requestedOn: "2026-12-20",
    sellerDomain: "relayrace.info",
    url: "https://relayrace.info/agentmarket/v1/geo/distance",
    method: "POST",
    body: '{"lat1":41.9,"lon1":12.5,"lat2":45.46,"lon2":9.19}',
    network: BASE_CAIP2,
    payTo: "0x175562431dFcb38aB3a1762B7fc1fbC08A93BbbB",
    expiresOn: "2027-01-20",
    amountUnits: "2000",
  },
  // 無料の測り直し（seller_retest・2026-12-20 10:51Z host=dual.scriptmasterlabs.com）。
  // 申し込み: GET https://dual.scriptmasterlabs.com/api/x402/buy/x402-delivery-check-kit を入力なしで1回。
  // 売り手の言い分は、この route は L0 は通るが Base の有料試験がまだない、というもの。公開 check（2026-12-20 23:37 UTC）も
  // l0_pass・l1_not_attempted・paid_attempts 0。
  // 402 は 2026-12-20 23:36 UTC に入力なしの GET で未払いで読んだ。v2 の PAYMENT-REQUIRED。accept は Base USDC の exact 1 つ
  // （eip155:8453・asset 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913・extra.name "USD Coin" / version "2"）・amount 10000・
  // payTo 0x5BBd32e0478e49A7540EF2D760E0B0F9AA6328b2（EIP-55 一致）・maxTimeoutSeconds 300。
  // extensions.bazaar.info.input は method GET・queryParams {}。入力の例は空で、入力なしの GET で 402 が返る。
  // 額 0.01 USDC（10000）は 1 件の線（0.25 USDC）の内側。GET で入力なし。
  // 登録ドメイン scriptmasterlabs.com は delivered の日が 4 日（2026-11-13・11-19・11-21・12-01）・初回 2026-11-13 なので
  // 実績のある売り手。実績のない売り手の 1 件 $0.10 の枠には当たらない。
  // 同じ payTo を今載せている host の公開 export（31 日）では、1 日の spent 最大 105000（2026-12-01）。
  // 直近 14 日と当日（2026-12-20）は 0。受取先の日次 $2 の内側。同じ URL の依頼は表に無い。期限は依頼日の 1 か月後。
  // 表の末尾に置く（RelayRace の直後。Celo の feed の塊の位置は tests が固定）。
  {
    id: "scriptmasterlabs-2026-12-21-delivery-check-kit",
    requestedOn: "2026-12-20",
    sellerDomain: "dual.scriptmasterlabs.com",
    url: "https://dual.scriptmasterlabs.com/api/x402/buy/x402-delivery-check-kit",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x5BBd32e0478e49A7540EF2D760E0B0F9AA6328b2",
    expiresOn: "2027-01-20",
    amountUnits: "10000",
  },
  // 無料の測り直し（seller_retest・2026-12-14 03:30Z host=cartcheck-cases.worker.beacon.host・CartCheck Cases）。
  // 申し込み: GET https://cartcheck-cases.worker.beacon.host/v1/cases を入力なしで1回（本人の申告で Base 0.08 USDC・目録の外）。
  // 目録に無い（掲載 0 件）。12/14 から 12/22 まで表に無く、一度も買っていなかった（本番台帳 2026-12-22 に SELECT で確認）。
  // 402 は 2026-12-22 に入力なしの GET で未払いで読んだ。v2 の PAYMENT-REQUIRED。accept は Base USDC の exact 1 つ
  // （eip155:8453・asset 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913・extra.name "USD Coin" / version "2"）・amount 80000・
  // payTo 0xdA89C4b801F86d21522225DFA7988a7E7Ac1d403（EIP-55 一致）・maxTimeoutSeconds 120。
  // extensions.bazaar.info.input は GET・queryParams に例（unit 1998 など）があるが、売り手は「パラメータ無しの GET」を頼んだので URL に足さない。
  // 額 0.08 USDC は 1 件の線（0.25 USDC）と実績のない売り手の 1 件 $0.10（budget.ts UNPROVEN_PURCHASE_CAP_USD_DEFAULT）の内側。
  // 期限は依頼日の1か月後。売り手の申し込みなので、vet402 の Celo の3行より前（scriptmasterlabs の直後）に置く。
  {
    id: "cartcheck-2026-12-14-cases",
    requestedOn: "2026-12-14",
    sellerDomain: "cartcheck-cases.worker.beacon.host",
    url: "https://cartcheck-cases.worker.beacon.host/v1/cases",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xdA89C4b801F86d21522225DFA7988a7E7Ac1d403",
    expiresOn: "2027-01-14",
    amountUnits: "80000",
  },
  // cartcheck の測り直しのやり直し（2026-12-22）。上の行は 12/22 12:01Z に settle_failed（支払いの要求が 400
  // "Payment must match this URL and quote."・お金は動いていない）。本番の許可リストで Base の有料の要求に宣言の例のクエリ
  // （unit=1998&tier=3&…）が付き、封筒の resource.url（クエリ無し）と食い違った。上の行は完了扱いのまま残し、
  // 同じ条件・同じ額で新しい id を足す。売り手が頼んだのは「パラメータ無しの GET」なので sendDeclaredQuery: false。
  // 期限は元の依頼と同じ。
  {
    id: "cartcheck-2026-12-22-cases-r2",
    requestedOn: "2026-12-14",
    sellerDomain: "cartcheck-cases.worker.beacon.host",
    url: "https://cartcheck-cases.worker.beacon.host/v1/cases",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xdA89C4b801F86d21522225DFA7988a7E7Ac1d403",
    expiresOn: "2027-01-14",
    amountUnits: "80000",
    sendDeclaredQuery: false,
  },
  // Celo の3路線（2026-12-21・売り手の申し込みではないので requestedBy は "vet402"）。
  // 402 は同日に未払いで1回ずつ読んだ。どれも network eip155:42220・scheme exact・asset は Celo の USDC
  // 0xcebA9300f2b948710d2653dD7B07f33A8B32118C・extra.name "USDC" / version "2"・maxTimeoutSeconds 300。
  // payTo は EIP-55 一致。agentguard は accept が Celo USDC 1つ。usebuy の YouTube 検索は Celo の USDC / USDT /
  // USA₮ と Celo Sepolia の4つ。landingen24h は Peso（permit2）と USDC / USDT / USA₮ の4つ。払うのは Celo の USDC だけ。
  // YouTube の必須欄は query。宣言本文は {"query":"example"} なので、依頼の本文もそれに合わせる
  // （{"query":"celo"} は seller_request_body_mismatch で買わない）。
  // landingen24h は 11/13 にクエリ無しの同じ path を1回買っている。完了判定は sellerRequestId なので、新しい id で買い直せる。
  // resource_key はクエリを落とすので endpoint 行は再利用されるが、窓の重複は同じ sellerRequestId だけを数える。
  // URL は 402 の resource.url どおり ?casa=all。宣言の queryParams.casa は blue だが、URL に既にある名前は足さない。
  // 表の末尾に置く。Kristo と売り手の申し込みは追い越さない。期限は依頼日の1か月後。
  {
    id: "agentguard-2026-12-21-celo-market-brief",
    requestedBy: "vet402",
    requestedOn: "2026-12-21",
    sellerDomain: "agentguard-brief.onrender.com",
    url: "https://agentguard-brief.onrender.com/market-brief",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x00D96E0A1b77ff3f6EA5BF5Df1b5A177f75d1319",
    expiresOn: "2027-01-21",
    amountUnits: "1000",
  },
  {
    id: "usebuy-2026-12-21-youtube-videos-search",
    requestedBy: "vet402",
    requestedOn: "2026-12-21",
    sellerDomain: "gateway.usebuy.ai",
    url: "https://gateway.usebuy.ai/v1/social/youtube/videos/search",
    method: "POST",
    body: '{"query":"example"}',
    network: CELO_CAIP2,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    expiresOn: "2027-01-21",
    amountUnits: "5000",
  },
  {
    id: "landingen24h-2026-12-21-celo-ar-dolar-casa-all",
    requestedBy: "vet402",
    requestedOn: "2026-12-21",
    sellerDomain: "landingen24h.com",
    url: "https://landingen24h.com/celo/ar/dolar?casa=all",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xb6d00A148AD63Fd9CCDd484B687c6012bA1561E1",
    expiresOn: "2027-01-21",
    amountUnits: "10000",
  },
  // 無料の測り直し（2026-12-24 売り手のメール・zaptoll.com）。財布ごとに3回の無料枠が残り1回。
  // 1件目（crypto-quote-a）は無料枠、2件目（stock-quote）と3件目（crypto-quote-b・aと同じ URL）は決済される見込み。
  // 402 は Base USDC exact 3000・payTo 0xC37944C2…・maxTimeoutSeconds 60。ZapToll の3件は最大 0.009 USDC（無料枠が効けば 0.006）、下の A-Identity 0.005 と合わせて4件で最大 0.014 USDC。
  {
    id: "zaptoll-2026-12-24-crypto-quote-a",
    requestedOn: "2026-12-24",
    sellerDomain: "zaptoll.com",
    url: "https://zaptoll.com/x402/crypto-quote?symbols=BTC%2CETH%2CSOL",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xC37944C2d2328e7F3409b5feB9B21A2c762dC2dD",
    expiresOn: "2027-01-24",
    amountUnits: "3000",
  },
  {
    id: "zaptoll-2026-12-24-stock-quote",
    requestedOn: "2026-12-24",
    sellerDomain: "zaptoll.com",
    url: "https://zaptoll.com/x402/stock-quote?tickers=NVDA%2CAAPL",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xC37944C2d2328e7F3409b5feB9B21A2c762dC2dD",
    expiresOn: "2027-01-24",
    amountUnits: "3000",
  },
  {
    id: "zaptoll-2026-12-24-crypto-quote-b",
    requestedOn: "2026-12-24",
    sellerDomain: "zaptoll.com",
    url: "https://zaptoll.com/x402/crypto-quote?symbols=BTC%2CETH%2CSOL",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xC37944C2d2328e7F3409b5feB9B21A2c762dC2dD",
    expiresOn: "2027-01-24",
    amountUnits: "3000",
  },
  // vet402 が足した 1 回（2026-12-24）。A-Identity の POST risk_check だけが払える口（GET は 402 を返すが払った GET は受け付けない）。
  {
    id: "aidentity-2026-12-24-celo-risk-check",
    requestedBy: "vet402",
    requestedOn: "2026-12-24",
    sellerDomain: "a-identity.xyz",
    url: "https://a-identity.xyz/api/celo/tools/risk_check",
    method: "POST",
    body: '{"agentId":"#1"}',
    network: CELO_CAIP2,
    payTo: "0xCB8824ffAF30687E36374C08eC52298b62871bdf",
    expiresOn: "2027-01-24",
    amountUnits: "5000",
  },
  {
    id: "meet-2026-12-24-celo-rates",
    requestedBy: "vet402",
    requestedOn: "2026-12-24",
    sellerDomain: "usemeet.website",
    url: "https://usemeet.website/x402/rates",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xD452eed08e545d186c8a87e4c9001fc08A60Bab7",
    expiresOn: "2027-01-24",
    amountUnits: "1000",
  },
  {
    id: "upswing-2026-12-24-celo-fx-quote",
    requestedBy: "vet402",
    requestedOn: "2026-12-24",
    sellerDomain: "upswing-brlrail.upswing-labs.workers.dev",
    url: "https://upswing-brlrail.upswing-labs.workers.dev/v1/x402/fx-quote",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x4d9E88F9bA578d546cdb620219f8F519fF11B1c0",
    expiresOn: "2027-01-24",
    amountUnits: "5000",
  },
  // 無料の測り直し（seller_retest・2026-12-23 08:19Z host=rowmeridian.worker.beacon.host、21:13Z host=manyshore.smokyanvil4.chatgpt.site）。
  // どちらも目録に無い。402 は 2026-12-24 05:5x UTC に未払いで読んだ。accept は Base USDC の exact 1 つ（extra.name "USD Coin" / version "2"）。
  // Manyshore の tx は、vet402 の Base の購入（ZapToll stock-quote・2026-12-24）の公開の取引。402 の例の tx は 0 が並ぶだけなので足さない。
  {
    id: "rowmeridian-2026-12-23-work-windows",
    requestedOn: "2026-12-23",
    sellerDomain: "rowmeridian.worker.beacon.host",
    url: "https://rowmeridian.worker.beacon.host/v1/work-windows",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xdf5fa53CD44C9E7FFd885090fBFAC4BA7214Ba6C",
    expiresOn: "2027-01-23",
    amountUnits: "2000",
  },
  {
    id: "manyshore-2026-12-23-receipt-check",
    requestedOn: "2026-12-23",
    sellerDomain: "manyshore.smokyanvil4.chatgpt.site",
    url: "https://manyshore.smokyanvil4.chatgpt.site/api/labs/check/receipt?tx=0xaf6f43015cc7e976f06e31ce2b1be9edd4d80a030c0af7779628657eb11a4a80",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x47955fCDF2aCF09617db24BF41E0C6BCa74F4045",
    expiresOn: "2027-01-23",
    amountUnits: "20000",
    sendDeclaredQuery: false,
  },
  // 無料の測り直し（seller_retest・2026-12-24 12:48Z host=output-verification.agendamcp.dpdns.org）。目録に無い。
  // 402 は 2026-12-24 23:5x UTC に未払いで読んだ。本文は相手の 402（bazaar）にある架空の見本そのまま。
  {
    id: "agenda-2026-12-24-output-verification",
    requestedOn: "2026-12-24",
    sellerDomain: "output-verification.agendamcp.dpdns.org",
    url: "https://output-verification.agendamcp.dpdns.org/v1/agent-output/verification",
    method: "POST",
    body: '{"claims":[{"claim_id":"c1","claim":"Fictional report says 120 participants.","support_level":"direct","evidence_ids":["e1"],"supporting_quotes":[{"evidence_id":"e1","quote":"120 participants"}]}],"evidence":[{"evidence_id":"e1","name":"Synthetic source excerpt","source_type":"official_document","content":"102 participants"}]}',
    network: BASE_CAIP2,
    payTo: "0x5b5296A3a7bAc0F5F096F93b60C1c121f2e5c663",
    expiresOn: "2027-01-24",
    amountUnits: "10000",
  },
  // 売り手が直したと返事をした後の買い直し1回（2026-12-25 07:25 UTC のメール）。前の行は HTTP 503 で届かず、USDC は動いていない。
  // 402 は 2026-12-25 07:5x UTC に未払いで読み直した（額・payTo・asset は前と同じ）。
  {
    id: "agenda-2026-12-25-output-verification-r2",
    requestedOn: "2026-12-25",
    sellerDomain: "output-verification.agendamcp.dpdns.org",
    url: "https://output-verification.agendamcp.dpdns.org/v1/agent-output/verification",
    method: "POST",
    body: '{"claims":[{"claim_id":"c1","claim":"Fictional report says 120 participants.","support_level":"direct","evidence_ids":["e1"],"supporting_quotes":[{"evidence_id":"e1","quote":"120 participants"}]}],"evidence":[{"evidence_id":"e1","name":"Synthetic source excerpt","source_type":"official_document","content":"102 participants"}]}',
    network: BASE_CAIP2,
    payTo: "0x5b5296A3a7bAc0F5F096F93b60C1c121f2e5c663",
    expiresOn: "2027-01-25",
    amountUnits: "10000",
  },
  // StableDomains の売り手がメールで頼んだ2件（2026-12-25 UTC）。URL の query は売り手が書いた物そのまま。
  // 402 は 2026-12-25 19:0x UTC に未払いで読んだ（Base USDC の exact 1 つ・extra.name "USD Coin" / version "2"）。
  {
    id: "stabledomains-2026-12-25-drops-full",
    requestedOn: "2026-12-25",
    sellerDomain: "stabledomains.net",
    url: "https://stabledomains.net/api/v1/drops/full?tld=com&status=available&sort=score&limit=10",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xf773ea4A371114f12A4b82B6dE0b5ED3A6e2504B",
    expiresOn: "2027-01-25",
    amountUnits: "10000",
    sendDeclaredQuery: false,
  },
  {
    id: "stabledomains-2026-12-25-valuation",
    requestedOn: "2026-12-25",
    sellerDomain: "stabledomains.net",
    url: "https://stabledomains.net/api/v1/valuation?domain=acme.ai",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xf773ea4A371114f12A4b82B6dE0b5ED3A6e2504B",
    expiresOn: "2027-01-25",
    amountUnits: "20000",
    sendDeclaredQuery: false,
  },
  // 前の2行は HTTP 503 で届かず、USDC は動いていない。売り手の口への 0.01 USDC の決済が Base で1件成立した後（2026-12-25 17:09 UTC の
  // メール。取引は Base で読んで確かめた）の買い直し1回。402 の額・payTo・asset は前と同じ。
  {
    id: "agenda-2026-12-25-output-verification-r3",
    requestedOn: "2026-12-25",
    sellerDomain: "output-verification.agendamcp.dpdns.org",
    url: "https://output-verification.agendamcp.dpdns.org/v1/agent-output/verification",
    method: "POST",
    body: '{"claims":[{"claim_id":"c1","claim":"Fictional report says 120 participants.","support_level":"direct","evidence_ids":["e1"],"supporting_quotes":[{"evidence_id":"e1","quote":"120 participants"}]}],"evidence":[{"evidence_id":"e1","name":"Synthetic source excerpt","source_type":"official_document","content":"102 participants"}]}',
    network: BASE_CAIP2,
    payTo: "0x5b5296A3a7bAc0F5F096F93b60C1c121f2e5c663",
    expiresOn: "2027-01-25",
    amountUnits: "10000",
  },
  // 交換として vet402 が申し出た購入（2026-12-26 07:25 JST オーナー承認・Celo で 2 回・計 0.04 USDC）。
  // 相手が頼み事を引き受けるかどうかに関係なく 1 回ずつ買い、結果はどちらでも公開する。URL の引数は書いたとおりに送る。
  {
    id: "exchange-2026-12-26-legible-check-seller-history",
    requestedBy: "exchange",
    requestedOn: "2026-12-26",
    sellerDomain: "legible-check.ezealfa.workers.dev",
    url: "https://legible-check.ezealfa.workers.dev/x402/seller?url=https%3A%2F%2Fsol.blockrun.ai%2Fapi%2Fv1%2Fchat%2Fcompletions",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xc8844b6D05f5758A355E765e9f9841D5D1953E16",
    expiresOn: "2027-01-02",
    amountUnits: "20000",
    sendDeclaredQuery: false,
  },
  {
    id: "exchange-2026-12-26-legible-check-x402check",
    requestedBy: "exchange",
    requestedOn: "2026-12-26",
    sellerDomain: "legible-check.ezealfa.workers.dev",
    url: "https://legible-check.ezealfa.workers.dev/x402check?url=https%3A%2F%2Fusebuy.ai%2Fgoogle%2Fvm",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xc8844b6D05f5758A355E765e9f9841D5D1953E16",
    expiresOn: "2027-01-02",
    amountUnits: "20000",
    sendDeclaredQuery: false,
  },
  // 売り手の申し込み（2026-12-25 19:25 UTC）。402 は 2026-12-26 11:18 UTC に読んで Base の USDC の accept（2000）を照合。
  {
    id: "402comtr-2026-12-25-base-block",
    requestedOn: "2026-12-25",
    sellerDomain: "402.com.tr",
    url: "https://402.com.tr/api/x402/base-block",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x973a31858f4d2125f48c880542da11a2796f12d6",
    expiresOn: "2027-01-25",
    amountUnits: "2000",
  },
  // 売り手の申し込み2件（2026-12-26 UTC・どちらも初めての購入）。402 は 2026-12-26 23:5x UTC に未払いで読んだ
  // （Base USDC の exact 1 つ・extra.name "USD Coin" / version "2"）。Tideglass は tx を省くと固定の7件の答えを返す（openapi.json）。
  {
    id: "tideglass-2026-12-26-batch-audit",
    requestedOn: "2026-12-26",
    sellerDomain: "tideglass-batches.worker.beacon.host",
    url: "https://tideglass-batches.worker.beacon.host/v1/batch-audit",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x68cfdead2a083f29a726ebd2437f890025428177",
    expiresOn: "2027-01-26",
    amountUnits: "10000",
    sendDeclaredQuery: false,
  },
  // 本文は売り手が申し込みに書いた例のまま。
  {
    id: "routebench-2026-12-26-tour",
    requestedOn: "2026-12-26",
    sellerDomain: "routebench-tours.worker.beacon.host",
    url: "https://routebench-tours.worker.beacon.host/v1/tour",
    method: "POST",
    body: '{"mode":"seconds","roundTrip":true,"costs":[[0,360,40,100,430],[350,0,245,160,65],[48,260,0,54,300],[110,150,65,0,170],[280,70,310,185,0]]}',
    network: BASE_CAIP2,
    payTo: "0x8BCeFca68E7C4EFCa8610e4F61ef2e0B84743F76",
    expiresOn: "2027-01-26",
    amountUnits: "30000",
  },
  // 売り手の申し込み（2026-12-27 UTC・この口は初めての購入）。402 は 2026-12-27 23:53 UTC に未払いで読んだ
  // （Base USDC の exact 1 つ・extra.name "USD Coin" / version "2"）。申し込みは「引数なし」なので、宣言の例の query は送らない。
  {
    id: "tensorust-2026-12-27-rate-move",
    requestedOn: "2026-12-27",
    sellerDomain: "prices.tensorust.com",
    url: "https://prices.tensorust.com/v1/rate-move",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x5f2dAbA9EA8B95d86195412A24F3Ab0168791696",
    expiresOn: "2027-01-27",
    amountUnits: "50000",
    sendDeclaredQuery: false,
  },
  // 売り手の申し込み（2026-12-28 UTC）。どちらも 402 は 2026-12-28 23:53 UTC に未払いで読んだ
  // （Base USDC の exact 1 つ・extra.name "USD Coin" / version "2"）。URL だけを送る。
  {
    id: "tensorust-2026-12-28-rate-move-r2",
    requestedOn: "2026-12-28",
    sellerDomain: "prices.tensorust.com",
    url: "https://prices.tensorust.com/v1/rate-move",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x5f2dAbA9EA8B95d86195412A24F3Ab0168791696",
    expiresOn: "2027-01-28",
    amountUnits: "50000",
    sendDeclaredQuery: false,
  },
  {
    id: "receiptscope-2026-12-28-transfers",
    requestedOn: "2026-12-28",
    sellerDomain: "receiptscope-check.changteresa313.workers.dev",
    url: "https://receiptscope-check.changteresa313.workers.dev/v1/transfers?chain=base&tx=0xec2f8758d25e774229273048a61ccf38e6aa783a15a0f02b5afdc4ac1745f133",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xd1e7f6ba2bb6bdf82de4ecec5ad0c56257220761",
    expiresOn: "2027-01-28",
    amountUnits: "10000",
    sendDeclaredQuery: false,
  },
  // vet402 が選んだ Celo の4件（2026-12-30・売り手の申し込みではない）。1件1回、合計 111500（0.1115 USDC）。
  // 402 は 2026-12-30 に未払いで読んだ。どれも Celo USDC の exact が1つあり（extra.name "USDC" / version "2"）、払うのはそれだけ。
  //   Anon: days は任意なので付けない（目録の URL と同じ）。宣言の例（days=2）も送らない。
  //   Vigía: x402 v1・network は "celo"。本文は売り手の README の形で、宛先に Celo の USDC の契約を渡す（契約あての送金を見分けるか）。
  //   Penny: 売り手の頁の例（USDT から NGN へ 100）。402 には Base の accept もあるが、payTo が違い、払うのは Celo。
  //   Open Rails: 2026-11-12 の行と同じ URL・payTo・額。新しい id で1回。
  {
    id: "anon-2026-12-30-celo-index-report",
    requestedBy: "vet402",
    requestedOn: "2026-12-30",
    sellerDomain: "anon.sterntalerapp.xyz",
    url: "https://anon.sterntalerapp.xyz/v1/index/report",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xA137b7886F13B9903564B7B9236d12a7A7732E0f",
    expiresOn: "2027-01-06",
    amountUnits: "100000",
    sendDeclaredQuery: false,
  },
  {
    id: "vigia-2026-12-30-celo-check",
    requestedBy: "vet402",
    requestedOn: "2026-12-30",
    sellerDomain: "vigia-celo.netlify.app",
    url: "https://vigia-celo.netlify.app/api/check",
    method: "POST",
    body: '{"input":"0xcebA9300f2b948710d2653dD7B07f33A8B32118C","network":"mainnet"}',
    network: CELO_CAIP2,
    payTo: "0xA92fa55fA1a1E70334B6351Bc6457BEA6C8aeda2",
    expiresOn: "2027-01-06",
    amountUnits: "10000",
  },
  {
    id: "penny-2026-12-30-celo-quote",
    requestedBy: "vet402",
    requestedOn: "2026-12-30",
    sellerDomain: "penny-celo-fx.netlify.app",
    url: "https://penny-celo-fx.netlify.app/api/quote?from=USDT&to=NGN&amount=100",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xC766D0De525d2e39c1b21D2062E57D47cA4d2127",
    expiresOn: "2027-01-06",
    amountUnits: "1000",
    sendDeclaredQuery: false,
  },
  {
    id: "open-rails-2026-12-30-celo-block",
    requestedBy: "vet402",
    requestedOn: "2026-12-30",
    sellerDomain: "open-rails-data-agent.shablony-pro.workers.dev",
    url: "https://open-rails-data-agent.shablony-pro.workers.dev/celo/block",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x5a8DbD4788584f9C4B59eB64087a1A18fc2f7952",
    expiresOn: "2027-01-06",
    amountUnits: "500",
    sendDeclaredQuery: false,
  },
  // 売り手の申し込み2件（2026-12-29 UTC・計13本・Base）。402 は 2026-12-30 に未払いで1本1回読んだ（Base USDC の exact は1つずつ・
  // extra.name "USD Coin" / version "2"）。amountUnits は1本の上限で、402 の額がこれ以下ならその額を払い、超えたら買わない。
  // 上限の合計は 69453（0.069453 USDC）。
  // 上限は、目録が 2026-12-30 に宣言していた額（Hurdlerz は目録に無いので 402 の額）。402 がこれより安ければその額を払う。
  //   Hurdlerz: 402 の説明に、引数を全部省くと見本を解くとある。schema は matrix を必須とするが、URL だけを送る。
  //   x402-bazaar-rank: 目録と同じ URL（クエリなし）で書き、払う要求には 402 が宣言した見本のクエリが足される（sendDeclaredQuery は書かない）。
  {
    id: "hurdlerz-2026-12-29-route",
    requestedOn: "2026-12-29",
    sellerDomain: "hurdlerz-route.worker.beacon.host",
    url: "https://hurdlerz-route.worker.beacon.host/v1/route",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xeA7b6D643Fd3F7883936076F99938e23AC0406F6",
    expiresOn: "2027-01-29",
    amountUnits: "50000",
    sendDeclaredQuery: false,
  },
  {
    id: "bazaar-rank-2026-12-29-evm-block",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/evm/block",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-29-company-lei",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/company/lei",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "1959",
  },
  {
    id: "bazaar-rank-2026-12-29-csv-to-json",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/x402/v2/csv-to-json",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "1500",
  },
  {
    id: "bazaar-rank-2026-12-29-iban-validate",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/x402/v2/iban-validate",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-29-package-risk",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/package/risk",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "2994",
  },
  {
    id: "bazaar-rank-2026-12-29-meta-extract",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/x402/meta-extract",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "2000",
  },
  {
    id: "bazaar-rank-2026-12-29-time",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/time",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-29-gas-oracle",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/v1/gas-oracle",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "2000",
  },
  {
    id: "bazaar-rank-2026-12-29-geocode",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/v1/geocode",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "2000",
  },
  {
    id: "bazaar-rank-2026-12-29-npm-package-info",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/x402/npm-package-info",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "1500",
  },
  {
    id: "bazaar-rank-2026-12-29-weather",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/weather",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-29-currency-convert",
    requestedOn: "2026-12-29",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/x402/currency-convert",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-29",
    amountUnits: "1500",
  },
  // vet402 が選んだ Celo の4件（2026-12-30・売り手の申し込みではない）。Celo で探した時に出る出品を、Celo で1回ずつ買う。合計 93000（0.093 USDC）。
  // 402 は 2026-12-30 に未払いで読んだ。どれも Celo USDC の exact が1つあり（extra.name "USDC" / version "2"）、払うのはそれだけ。
  // 目録と同じ URL（クエリなし）で書き、払う要求には 402 が宣言した見本のクエリが足される（sendDeclaredQuery は書かない）。
  {
    id: "webintel-2026-12-30-celo-reuters",
    requestedBy: "vet402",
    requestedOn: "2026-12-30",
    sellerDomain: "api.webintel-api.workers.dev",
    url: "https://api.webintel-api.workers.dev/api/search/reuters-articles",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xb8491F953e6860D3b5840b73c60883Ff099ceAfA",
    expiresOn: "2027-01-06",
    amountUnits: "2000",
  },
  {
    id: "x402-weather-2026-12-30-celo-markets",
    requestedBy: "vet402",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-weather-agent.onrender.com",
    url: "https://x402-weather-agent.onrender.com/signal/weather-markets",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0x604052C4C5E1b179B24F470aC9eBdFcC2E8ADc51",
    expiresOn: "2027-01-06",
    amountUnits: "50000",
  },
  {
    id: "bazaar-rank-2026-12-30-celo-weather",
    requestedBy: "vet402",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/weather-forecast",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-06",
    amountUnits: "1000",
  },
  {
    id: "agent402-2026-12-30-celo-climate",
    requestedBy: "vet402",
    requestedOn: "2026-12-30",
    sellerDomain: "agent402.tools",
    url: "https://agent402.tools/api/climate-risk-report",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0",
    expiresOn: "2027-01-06",
    amountUnits: "40000",
  },
  // 売り手が直したと知らせてきたので、2026-12-29 と同じ要求をもう1回（Base・0.05 USDC・URL だけを送る）。
  {
    id: "hurdlerz-2026-12-30-route-r2",
    requestedOn: "2026-12-30",
    sellerDomain: "hurdlerz-route.worker.beacon.host",
    url: "https://hurdlerz-route.worker.beacon.host/v1/route",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xeA7b6D643Fd3F7883936076F99938e23AC0406F6",
    expiresOn: "2027-01-30",
    amountUnits: "50000",
    sendDeclaredQuery: false,
  },
  // 売り手の申し込み3件（2026-12-30 UTC・Base・合計 0.07 USDC）。402 は 2026-12-31 に未払いで1本1回読んだ（Base USDC の exact が1つ）。
  // どれも必須の引数は無く、申し込みの URL だけを送る。amountUnits は 402 の額と同じ。
  {
    id: "turnstitch-2026-12-30-joint-days",
    requestedOn: "2026-12-30",
    sellerDomain: "turnstitch-days.worker.beacon.host",
    url: "https://turnstitch-days.worker.beacon.host/v1/joint-days",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xEd15dcfc0FBD65445a78EF4258dbfA4626BB215F",
    expiresOn: "2027-01-30",
    amountUnits: "10000",
    sendDeclaredQuery: false,
  },
  {
    id: "hurdlerz-2026-12-30-schedule",
    requestedOn: "2026-12-30",
    sellerDomain: "hurdlerz-route.worker.beacon.host",
    url: "https://hurdlerz-route.worker.beacon.host/v1/schedule",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xeA7b6D643Fd3F7883936076F99938e23AC0406F6",
    expiresOn: "2027-01-30",
    amountUnits: "10000",
    sendDeclaredQuery: false,
  },
  {
    id: "variant-tally-2026-12-30-catalog-tests",
    requestedOn: "2026-12-30",
    sellerDomain: "variant-tally.worker.beacon.host",
    url: "https://variant-tally.worker.beacon.host/v1/catalog-tests",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xdF4354EBea12373E4D0F05a3644ae6fbDeEF7599",
    expiresOn: "2027-01-30",
    amountUnits: "50000",
    sendDeclaredQuery: false,
  },
  // 売り手の申し込み 12 件（2026-12-30〜31 UTC・Base・合計 0.128 USDC）。penny-evidence は 503「Snapshot expired」で 402 を読めないので入れない。402 は 2026-12-31 に未払いで 1 本 1 回読んだ。購入は 2027-01-01 00:00 UTC 以降（売り手の希望・マージは 1/1 3:02 JST より後）。
  // x402-bazaar-rank の /time は bazaar-rank-2026-12-29-time と同じ URL なので id に -r2 を付ける。宣言の例クエリは前の 9 本と同様に付く（sendDeclaredQuery は書かない）。
  {
    id: "packlens-2026-12-30-withdrawals",
    requestedOn: "2026-12-30",
    sellerDomain: "packlens-swarm.run402.com",
    url: "https://packlens-swarm.run402.com/v1/withdrawals",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x43D35C7F43aEB76bAD3B39cE556B0a9C724c33Ca",
    expiresOn: "2027-01-30",
    amountUnits: "50000",
    sendDeclaredQuery: false,
  },
  {
    id: "packlens-2026-12-30-fee-bands",
    requestedOn: "2026-12-30",
    sellerDomain: "packlens-swarm.run402.com",
    url: "https://packlens-swarm.run402.com/v1/fee-bands",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x43D35C7F43aEB76bAD3B39cE556B0a9C724c33Ca",
    expiresOn: "2027-01-30",
    amountUnits: "10000",
    sendDeclaredQuery: false,
  },
  {
    id: "rowlens-2026-12-30-settlement-csv",
    requestedOn: "2026-12-30",
    sellerDomain: "rowlens-fixtures.worker.beacon.host",
    url: "https://rowlens-fixtures.worker.beacon.host/v1/settlement-csv",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xE9Ebbb1d6F569C91d61B5B5a1C4c7eDC5B826C96",
    expiresOn: "2027-01-30",
    amountUnits: "10000",
    sendDeclaredQuery: false,
  },
  {
    id: "hurdlerz-2026-12-31-split",
    requestedOn: "2026-12-31",
    sellerDomain: "hurdlerz-route.worker.beacon.host",
    url: "https://hurdlerz-route.worker.beacon.host/v1/split",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xeA7b6D643Fd3F7883936076F99938e23AC0406F6",
    expiresOn: "2027-01-31",
    amountUnits: "50000",
    sendDeclaredQuery: false,
  },
  {
    id: "bazaar-rank-2026-12-30-weather-api",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/weather-api",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-30",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-30-latest-block",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/latest-block",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-30",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-30-random-number",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/random-number",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-30",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-30-exchange-rates",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/exchange-rates",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-30",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-30-read-web-page",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/read-web-page",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-30",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-30-time-r2",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/time",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-30",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-30-uuid-generator",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/uuid-generator",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-30",
    amountUnits: "1000",
  },
  {
    id: "bazaar-rank-2026-12-30-current-weather",
    requestedOn: "2026-12-30",
    sellerDomain: "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev",
    url: "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/current-weather",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    expiresOn: "2027-01-30",
    amountUnits: "1000",
  },
  // Lordevo が 2026-12-31 にメールで頼んだ買い直し3件（Base・合計 0.0061 USDC）。402 は同じ日に未払いで読んだ。宣言の例クエリが要るので sendDeclaredQuery は書かない。
  {
    id: "lordevo-2026-12-31-dns-lookup",
    requestedOn: "2026-12-31",
    sellerDomain: "shop.lordevo.com",
    url: "https://shop.lordevo.com/api/quick/dns-lookup",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x0876A79Bb5A88Bf338E6b47b4530359527b01d73",
    expiresOn: "2027-01-31",
    amountUnits: "2000",
  },
  {
    id: "lordevo-2026-12-31-email-auth",
    requestedOn: "2026-12-31",
    sellerDomain: "shop.lordevo.com",
    url: "https://shop.lordevo.com/api/quick/email-auth",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x0876A79Bb5A88Bf338E6b47b4530359527b01d73",
    expiresOn: "2027-01-31",
    amountUnits: "2100",
  },
  {
    id: "lordevo-2026-12-31-page-markdown",
    requestedOn: "2026-12-31",
    sellerDomain: "shop.lordevo.com",
    url: "https://shop.lordevo.com/api/quick/page-markdown",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0x0876A79Bb5A88Bf338E6b47b4530359527b01d73",
    expiresOn: "2027-01-31",
    amountUnits: "2000",
  },
  // 受取先が12月に替わった掲載を、今の受取先で1回だけ買い直す（Base・0.002 USDC・オーナー承認 2027-01-01）。
  // 新しい受取先が自分の物だと、売り手がメールで答えた。402 は同じ日に未払いで読んだ。本文は 402 の宣言の例のまま。
  {
    id: "boternity-2027-01-01-x402-ping",
    requestedBy: "vet402",
    requestedOn: "2027-01-01",
    sellerDomain: "boternity.com",
    url: "https://boternity.com/agent-services/x402-ping",
    method: "POST",
    body: '{"echo":"integration test 42"}',
    network: BASE_CAIP2,
    payTo: "0xC38df5C342281de85120d97df5eB1FD6F0233B9a",
    expiresOn: "2027-02-01",
    amountUnits: "2000",
  },
  // 売り手がメールで頼んだ 9 本（2027-01-01・Base・合計 0.066 USDC・オーナー承認 2027-01-01）。順番と本文は売り手のメールのまま。
  // 402 は同じ日に未払いで読んだ（全部 Base USDC の exact 1 つ・同じ受取先）。
  {
    id: "clawfetch-2027-01-01-fetch",
    requestedOn: "2027-01-01",
    sellerDomain: "api.clawfetch.ai",
    url: "https://api.clawfetch.ai/fetch",
    method: "POST",
    body: '{"url":"https://example.com"}',
    network: BASE_CAIP2,
    payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
    expiresOn: "2027-02-01",
    amountUnits: "1000",
  },
  {
    id: "clawfetch-2027-01-01-company",
    requestedOn: "2027-01-01",
    sellerDomain: "api.clawfetch.ai",
    url: "https://api.clawfetch.ai/company",
    method: "POST",
    body: '{"domain":"vercel.com"}',
    network: BASE_CAIP2,
    payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
    expiresOn: "2027-02-01",
    amountUnits: "20000",
  },
  {
    id: "clawfetch-2027-01-01-extract",
    requestedOn: "2027-01-01",
    sellerDomain: "api.clawfetch.ai",
    url: "https://api.clawfetch.ai/extract",
    method: "POST",
    body: '{"url":"https://github.com/coinbase/x402","type":"github"}',
    network: BASE_CAIP2,
    payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
    expiresOn: "2027-02-01",
    amountUnits: "8000",
  },
  {
    id: "clawfetch-2027-01-01-render",
    requestedOn: "2027-01-01",
    sellerDomain: "api.clawfetch.ai",
    url: "https://api.clawfetch.ai/render",
    method: "POST",
    body: '{"url":"https://example.com"}',
    network: BASE_CAIP2,
    payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
    expiresOn: "2027-02-01",
    amountUnits: "5000",
  },
  {
    id: "clawfetch-2027-01-01-parse",
    requestedOn: "2027-01-01",
    sellerDomain: "api.clawfetch.ai",
    url: "https://api.clawfetch.ai/parse",
    method: "POST",
    body: '{"url":"https://api.clawfetch.ai/samples/clawfetch-sample.docx"}',
    network: BASE_CAIP2,
    payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
    expiresOn: "2027-02-01",
    amountUnits: "5000",
  },
  {
    id: "clawfetch-2027-01-01-research",
    requestedOn: "2027-01-01",
    sellerDomain: "api.clawfetch.ai",
    url: "https://api.clawfetch.ai/research",
    method: "POST",
    body: '{"query":"latest AI developments","maxResults":5}',
    network: BASE_CAIP2,
    payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
    expiresOn: "2027-02-01",
    amountUnits: "20000",
  },
  {
    id: "clawfetch-2027-01-01-domains-check",
    requestedOn: "2027-01-01",
    sellerDomain: "api.clawfetch.ai",
    url: "https://api.clawfetch.ai/domains/check",
    method: "POST",
    body: '{"domains":["example.com","test.ai"]}',
    network: BASE_CAIP2,
    payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
    expiresOn: "2027-02-01",
    amountUnits: "3000",
  },
  {
    id: "clawfetch-2027-01-01-domains-suggest",
    requestedOn: "2027-01-01",
    sellerDomain: "api.clawfetch.ai",
    url: "https://api.clawfetch.ai/domains/suggest",
    method: "POST",
    body: '{"keywords":["agent","grid"],"tlds":["com","ai"],"maxCheck":20}',
    network: BASE_CAIP2,
    payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
    expiresOn: "2027-02-01",
    amountUnits: "3000",
  },
  {
    id: "clawfetch-2027-01-01-extractors",
    requestedOn: "2027-01-01",
    sellerDomain: "api.clawfetch.ai",
    url: "https://api.clawfetch.ai/extractors?domain=github.com",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
    expiresOn: "2027-02-01",
    amountUnits: "1000",
    sendDeclaredQuery: false,
  },
  // Celo の新しい売り手 sipiteno.com の 3 本を 1 回ずつ（Celo USDC・合計 0.006・オーナー承認 2027-01-01）。
  // 売り手の申し込みでなく vet402 が決めた。402 は同じ日に未払いで読んだ（Celo の accepts は 1 つ）。
  {
    id: "sipiteno-2027-01-01-fx-rate",
    requestedBy: "vet402",
    requestedOn: "2027-01-01",
    sellerDomain: "sipiteno.com",
    url: "https://sipiteno.com/api/x402/fx-rate",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xD9F5d6c343cD83e1B35D5ae4039A1213cB9c3ef2",
    expiresOn: "2027-02-01",
    amountUnits: "2000",
  },
  {
    id: "sipiteno-2027-01-01-x402-jokes",
    requestedBy: "vet402",
    requestedOn: "2027-01-01",
    sellerDomain: "sipiteno.com",
    url: "https://sipiteno.com/api/x402/x402-jokes",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xD9F5d6c343cD83e1B35D5ae4039A1213cB9c3ef2",
    expiresOn: "2027-02-01",
    amountUnits: "2000",
  },
  {
    id: "sipiteno-2027-01-01-x402-define",
    requestedBy: "vet402",
    requestedOn: "2027-01-01",
    sellerDomain: "sipiteno.com",
    url: "https://sipiteno.com/api/x402/x402-define",
    method: "GET",
    network: CELO_CAIP2,
    payTo: "0xD9F5d6c343cD83e1B35D5ae4039A1213cB9c3ef2",
    expiresOn: "2027-02-01",
    amountUnits: "2000",
  },
  // Xynaptic の申し込み（2027-01-01 のメール）: 会社情報の API を Base で 1 回。オーナー承認 2027-01-02。
  // 2027-01-02 に未払いで読んだ 402 の Base の accept は 1 つ・100000・受取先は下のとおりで、依頼の文面と同じ。
  {
    id: "xynaptic-2027-01-02-company-kyb",
    requestedOn: "2027-01-01",
    sellerDomain: "api.xynaptic.io",
    url: "https://api.xynaptic.io/v1/company-kyb?siren=552032534",
    method: "GET",
    network: BASE_CAIP2,
    payTo: "0xA8dC430237B350aC4A0f7947230533B3F6A68Ca9",
    expiresOn: "2027-02-01",
    amountUnits: "100000",
    sendDeclaredQuery: false,
  },
  // 音・動画・3D・HTML の公開の 9 本を Base で 1 回ずつ（オーナー承認 2027-01-02・合計 1.5 USDC まで）。売り手の申し込みでなく vet402 が決めた。
  // 本文は、402 が例を宣言していればその例のまま（違う本文は seller_request_body_mismatch で買わない）。額は、その本文を送った未払いの 402 の値。
  // libertatem は期限を切って外した。3600 秒有効な署名が要り、L1 の署名は 300 秒まで。音・動画・画像の素材は、各売り手が公開している見本。
  {
    id: "recastai-2027-01-02-sfx",
    requestedBy: "vet402",
    requestedOn: "2027-01-02",
    sellerDomain: "recastai.xyz",
    url: "https://recastai.xyz/x402/v1/sfx",
    method: "POST",
    body: '{"prompt":"Three knocks on a wooden door","seconds":5}',
    network: BASE_CAIP2,
    payTo: "0x317a0027e16a7a15ba414dfc627b7f4025f9d44c",
    expiresOn: "2027-01-09",
    amountUnits: "10000",
  },
  {
    id: "aispace-2027-01-02-sound-effects",
    requestedBy: "vet402",
    requestedOn: "2027-01-02",
    sellerDomain: "x402.aispace.bot",
    url: "https://x402.aispace.bot/api/v1/audio/queue/elevenlabs-sound-effects-v2",
    method: "POST",
    body: '{"model":"elevenlabs-sound-effects-v2","prompt":"Upbeat lo-fi hip hop with a warm vinyl texture, 90 BPM","duration_seconds":22}',
    network: BASE_CAIP2,
    payTo: "0xA7f3Ad0E69F61864092FAbBa6Cee00AF6e584689",
    expiresOn: "2027-01-09",
    amountUnits: "30000",
  },
  {
    id: "libertatem-2027-01-02-audio-clean",
    requestedBy: "vet402",
    requestedOn: "2027-01-02",
    sellerDomain: "ai.libertatem.pro",
    url: "https://ai.libertatem.pro/v1/audio/clean",
    method: "POST",
    body: '{"url":"https://ai.libertatem.pro/samples/noisy-meeting.mp3","format":"mp3"}',
    network: BASE_CAIP2,
    payTo: "0x7b13107779CfDA1bEba3289d0Fbe27310436f3E3",
    expiresOn: "2027-01-02",
    amountUnits: "100000",
  },
  {
    id: "rengi-2027-01-02-voice",
    requestedBy: "vet402",
    requestedOn: "2027-01-02",
    sellerDomain: "rengi.dev",
    url: "https://rengi.dev/v1/audio-tools/voice",
    method: "POST",
    body: '{"audioUrl":"https://rengi.dev/samples/voice-take.wav"}',
    network: BASE_CAIP2,
    payTo: "0x301D463c666cCb40801e11e78bc6538e671018D7",
    expiresOn: "2027-01-09",
    amountUnits: "100000",
  },
  {
    id: "freeq-2027-01-02-photo-to-3d",
    requestedBy: "vet402",
    requestedOn: "2027-01-02",
    sellerDomain: "x402.freeq.one",
    url: "https://x402.freeq.one/tools/photo_to_3d_fast_job",
    method: "POST",
    body: '{"image_url":"https://x402.freeq.one/samples/toy.png"}',
    network: BASE_CAIP2,
    payTo: "0x90b0dC893406d6eA63bb077ED59F5e8340f98d84",
    expiresOn: "2027-01-09",
    amountUnits: "150000",
  },
  {
    id: "html-publish-2027-01-02-publish",
    requestedBy: "vet402",
    requestedOn: "2027-01-02",
    sellerDomain: "x402-paywall.huntercarver24.workers.dev",
    url: "https://x402-paywall.huntercarver24.workers.dev/publish",
    method: "POST",
    body: '{"html":"<!doctype html><title>Q3 report</title><h1>Q3 report</h1><p>Revenue is up.</p>","ttlHours":24}',
    network: BASE_CAIP2,
    payTo: "0xf18bD01dF01542D5cE1C213abefe353c515b8908",
    expiresOn: "2027-01-09",
    amountUnits: "10000",
  },
  {
    id: "m3o-2027-01-02-apps-publish",
    requestedBy: "vet402",
    requestedOn: "2027-01-02",
    sellerDomain: "m3o.com",
    url: "https://m3o.com/api/v1/apps/publish",
    method: "POST",
    body: '{"html":"<html><body><h1>Hello</h1></body></html>","name":"Hello"}',
    network: BASE_CAIP2,
    payTo: "0x438408df3239ffd43f535f373f8ba05ab72a1848",
    expiresOn: "2027-01-09",
    amountUnits: "50000",
  },
  {
    id: "aispace-2027-01-02-video-upscale",
    requestedBy: "vet402",
    requestedOn: "2027-01-02",
    sellerDomain: "x402.aispace.bot",
    url: "https://x402.aispace.bot/api/v1/video/queue/topaz-video-upscale",
    method: "POST",
    body: '{"model":"topaz-video-upscale","prompt":"A paper boat sailing down a rain-soaked street, slow motion","duration":"auto","upscale_factor":4,"video_url":"https://x402.aispace.bot/x402/sample-clip.mp4"}',
    network: BASE_CAIP2,
    payTo: "0xA7f3Ad0E69F61864092FAbBa6Cee00AF6e584689",
    expiresOn: "2027-01-09",
    amountUnits: "125000",
  },
  {
    id: "aispace-2027-01-02-stable-audio",
    requestedBy: "vet402",
    requestedOn: "2027-01-02",
    sellerDomain: "x402.aispace.bot",
    url: "https://x402.aispace.bot/api/v1/audio/queue/stable-audio-25",
    method: "POST",
    body: '{"model":"stable-audio-25","prompt":"Upbeat lo-fi hip hop with a warm vinyl texture, 90 BPM","duration_seconds":190}',
    network: BASE_CAIP2,
    payTo: "0xA7f3Ad0E69F61864092FAbBa6Cee00AF6e584689",
    expiresOn: "2027-01-09",
    amountUnits: "95000",
  },
];

/** テスト専用の短いリスト（本番依頼と同じ規則・模擬ホスト・9 件）。 */
export const SELLER_RETEST_TEST_REQUESTS: readonly SellerRetestRequest[] = Array.from({ length: 11 }, (_, i) => {
  const n = i + 1;
  const payTo = `0x${n.toString(16).padStart(40, "0")}`;
  const isPost = n === 2;
  return {
    id: `test-seller-retest-${n}`,
    requestedOn: "2026-10-30",
    sellerDomain: `mock-seller-retest-${n}.example`,
    url: isPost
      ? `https://mock-seller-retest.example/route/post-${n}`
      : n === 3
        ? `https://mock-seller-retest.example/route/query?address=${SELLER_RETEST_PAYER_PLACEHOLDER}`
        : `https://mock-seller-retest.example/route/${n}`,
    method: isPost ? ("POST" as const) : ("GET" as const),
    // テスト用の POST は配列の中身と順番まで照合できる本文（本番の Goldsky の依頼は eth_blockNumber・params []）。
    ...(isPost ? { body: '{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByNumber","params":["latest",false]}' } : {}),
    network: BASE_CAIP2,
    payTo,
    expiresOn: "2099-12-31",
    amountUnits: "5000",
  };
});

/** 期限切れ（runL1Batch テスト用・依頼レーンのみ）。 */
export const SELLER_RETEST_TEST_EXPIRED: SellerRetestRequest = {
  id: "test-seller-retest-expired",
  requestedOn: "2026-10-30",
  sellerDomain: "mock-seller-retest-expired.example",
  url: "https://mock-seller-retest.example/route/expired",
  method: "GET",
  network: BASE_CAIP2,
  payTo: "0x00000000000000000000000000000000000000ee",
  expiresOn: "2020-01-01",
  amountUnits: "5000",
};

export function sellerRetestRequestCatalog(): readonly SellerRetestRequest[] {
  if (process.env.OBSERVATORY_SELLER_RETEST_TEST_LIST === "1")
    return [...SELLER_RETEST_TEST_REQUESTS, SELLER_RETEST_TEST_EXPIRED];
  return SELLER_RETEST_REQUESTS;
}

function sellerRetestExplicitlyDisabled(): boolean {
  const raw = process.env.OBSERVATORY_SELLER_RETEST_ENABLED?.trim();
  if (!raw) return false;
  const v = raw.toLowerCase();
  return v === "false" || v === "0" || v === "off" || v === "no";
}

/** 依頼リストの処理（2026-10-30）。テストでは OBSERVATORY_SELLER_RETEST_TEST_LIST=1 のときだけ動く。本番 cron は既定 on。 */
export function sellerRetestLaneEnabled(): boolean {
  if (sellerRetestExplicitlyDisabled()) return false;
  if (process.env.OBSERVATORY_SELLER_RETEST_TEST_LIST === "1") return true;
  if (process.env.OBSERVATORY_SELLER_RETEST_ENABLED?.trim().toLowerCase() === "true") return true;
  return process.env.NODE_ENV === "production";
}

export function resolveSellerRetestUrl(template: string, payerAddress: string): string {
  const usdc = BASE_USDC;
  return template
    .split(SELLER_RETEST_PAYER_PLACEHOLDER)
    .join(payerAddress.toLowerCase())
    .split(SELLER_RETEST_USDC_PLACEHOLDER)
    .join(usdc);
}
