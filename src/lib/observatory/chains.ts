// ============================================================
// vet402 Observatory L0 — chain identity normalization.
//
// The catalog's raw `network` field is inconsistent: Bazaar items declare
// the SAME chain both as its CAIP-2 id ("eip155:8453") and a legacy slug
// ("base") — verified live 2026-08-14 (14,296 vs 455 rows for the identical
// chain). Every consumer that needs a per-chain COUNT must go through
// chainLabel() or it silently undercounts the chain with the split identity.
// ============================================================

/** 表に書いた名前だけを引く。呼び手の書いた constructor や __proto__ で、表に無い物を拾わない。 */
const own = (table: Readonly<Record<string, string>>, key: string): string | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

const KNOWN: Record<string, string> = {
  "eip155:1": "Ethereum",
  "eip155:8453": "Base",
  base: "Base",
  "eip155:84532": "Base Sepolia",
  "base-sepolia": "Base Sepolia",
  "eip155:56": "BSC",
  "eip155:42161": "Arbitrum",
  "eip155:137": "Polygon",
  "eip155:8217": "Kaia",
  "eip155:196": "X Layer",
  // Arc（Circle のステーブルコイン L1）。実測 2026-09-17（RPC）: mainnet 5042・testnet 5042002。
  "eip155:5042": "Arc",
  arc: "Arc",
  "eip155:5042002": "Arc Testnet",
  "arc-testnet": "Arc Testnet",
  // 2026-09-17: 4663 は Robinhood Chain（Arbitrum Orbit・本番網）。RPC の eth_chainId で実測
  // （https://rpc.mainnet.chain.robinhood.com → 0x1237、IoTeX https://babel-api.mainnet.iotex.io → 0x1251=4689）。
  // それまで "IoTeX" と誤表示していた（稼働中 822 件が 2 番目以降の accept で宣言）。
  "eip155:4663": "Robinhood Chain",
  "eip155:4689": "IoTeX",
  // Tempo（Stripe + Paradigm・MPP の決済チェーン、2026-09-17）。x402 の壁は無く、
  // vet402 は MPP 方言（mpp-payer.ts）で観測する。Moderato はテストネット。
  "eip155:4217": "Tempo",
  "eip155:42431": "Tempo Moderato",
  // 2026-09-17 XRPL レーン。CAIP-2 の xrpl 名前空間は NetworkID（mainnet 0 / testnet 1 / devnet 2）。
  // カタログには `xrpl:0`（1,636 件・2026-09-17 実測）と非標準の `xrpl:mainnet`（1 件）が居る。
  "xrpl:0": "XRPL",
  "xrpl:1": "XRPL Testnet",
  "xrpl:2": "XRPL Devnet",
  // 2026-09-29 監査 5 周目: 「Mainnets only」の L0 チェーン別表に eip155:11142220（Celo Sepolia・カタログに 1 件）が
  // 載っていた。未知の id は mainnet と見なされていた（isTestnet は既知のテストネット名だけを落とす）。
  // よく出る EVM テストネットを名前で持ち、下の isMainnet は「mainnet と分かっている id」だけを通す。
  "eip155:42220": "Celo",
  "eip155:11142220": "Celo Sepolia",
  "eip155:44787": "Celo Alfajores",
  "eip155:11155111": "Ethereum Sepolia",
  "eip155:17000": "Ethereum Holesky",
  "eip155:80002": "Polygon Amoy",
  "eip155:421614": "Arbitrum Sepolia",
  "eip155:11155420": "Optimism Sepolia",
  "eip155:10": "Optimism",
  "eip155:43114": "Avalanche",
  "eip155:43113": "Avalanche Fuji",
  "eip155:97": "BSC Testnet",
  "eip155:1952": "X Layer Testnet",
  "eip155:195": "X Layer Testnet",
  // 2026-12-02 Keeta レーン（vet402-solana remeasure・keeta:21378 mainnet NetworkID）。
  "keeta:21378": "Keeta",
};

/** XRPL mainnet の CAIP-2（NetworkID 0）。台帳・別枠・照合はこの完全一致だけを XRPL と扱う（2026-09-17 レビュー #1）。 */
export const XRPL_MAINNET_CAIP2 = "xrpl:0";

/** Solana genesis hashes (case-sensitive base58) — lower-casing would corrupt them, so match separately. */
const SOLANA_MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SOLANA_DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

/**
 * 2026-09-02 監査 A3: /observatory/state「Mainnets only」に Solana devnet の active 33 件が
 * 混ざっていた（TESTNET_LABELS が Base Sepolia だけ）。devnet はテストネット。
 */
const TESTNET_LABELS = new Set([
  "Base Sepolia",
  "Solana Devnet",
  "Arc Testnet",
  "Tempo Moderato",
  "XRPL Testnet",
  "XRPL Devnet",
  "Celo Sepolia",
  "Celo Alfajores",
  "Ethereum Sepolia",
  "Ethereum Holesky",
  "Polygon Amoy",
  "Arbitrum Sepolia",
  "Optimism Sepolia",
  "Avalanche Fuji",
  "BSC Testnet",
  "X Layer Testnet",
  "Algorand Testnet",
]);

/**
 * Algorand の genesis hash（CAIP-2 の reference・大文字小文字と記号を区別する）。
 * ラベルは既存どおり `Algorand (<id>)` のまま（公開面の表記を変えない）で、mainnet かどうかだけをここで決める。
 */
const ALGORAND_MAINNET = "algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=";
const ALGORAND_TESTNET = "algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=";

/** Human label for a raw CAIP-2 / legacy network identifier. Never guesses — unknown ids pass through verbatim so nothing is silently mislabeled. */
export function chainLabel(network: unknown): string {
  if (typeof network !== "string" || network === "") return "unknown";
  if (network === `solana:${SOLANA_MAINNET_GENESIS}`) return "Solana";
  if (network === `solana:${SOLANA_DEVNET_GENESIS}`) return "Solana Devnet";
  const key = network.toLowerCase();
  if (key === "solana-devnet") return "Solana Devnet";
  const known = own(KNOWN, key);
  if (known) return known;
  if (network === ALGORAND_TESTNET) return "Algorand Testnet";
  if (key.startsWith("algorand:")) return `Algorand (${network})`;
  return network;
}

/**
 * カタログ・封筒双方に残る v1 スラグを CAIP-2 に寄せる（§5「方言差は観測属性に
 * 持つ」——ネットワークの同一性は表記で変わらない）。未知の値はそのまま返す。
 */
export function toCaip2(network: unknown): string | null {
  if (typeof network !== "string" || network === "") return null;
  const key = network.toLowerCase();
  if (key === "base") return "eip155:8453";
  if (key === "base-sepolia") return "eip155:84532";
  if (key === "celo") return "eip155:42220";
  if (key === "polygon") return "eip155:137";
  if (key === "kaia") return "eip155:8217";
  if (key === "arc") return "eip155:5042";
  if (key === "arc-testnet") return "eip155:5042002";
  if (key === "solana" || key === "solana-mainnet") return `solana:${SOLANA_MAINNET_GENESIS}`;
  if (key === "solana-devnet") return `solana:${SOLANA_DEVNET_GENESIS}`;
  // XRPL（2026-09-17）: 壁が `xrpl` / `xrpl:mainnet` と書く非標準表記を mainnet の CAIP-2 に寄せる。
  if (key === "xrpl" || key === "xrpl:mainnet") return "xrpl:0";
  return network;
}

/**
 * Public name for a chain. `chainLabel()` stays the join key (JSON `chain`,
 * `isMainnet`, L0/L1 grouping). Screens, `l1.byChain[].label`, and generated
 * public sentences use this function and no other list of names.
 *
 * Named chains: Base, Solana, Tempo, XRPL, Celo, Arc, Stellar, BNB Chain,
 * Arbitrum One, Avalanche C-Chain. Any other id falls through to `chainLabel()`
 * so an unknown chain is not given a name it does not have.
 */
const PUBLIC_CHAIN_LABELS: Record<string, string> = {
  Base: "Base",
  "eip155:8453": "Base",
  base: "Base",
  Solana: "Solana",
  [`solana:${SOLANA_MAINNET_GENESIS}`]: "Solana",
  solana: "Solana",
  "solana-mainnet": "Solana",
  Tempo: "Tempo",
  "eip155:4217": "Tempo",
  tempo: "Tempo",
  XRPL: "XRPL",
  "xrpl:0": "XRPL",
  xrpl: "XRPL",
  "xrpl:mainnet": "XRPL",
  Celo: "Celo",
  "eip155:42220": "Celo",
  celo: "Celo",
  Arc: "Arc",
  "eip155:5042": "Arc",
  arc: "Arc",
  "stellar:pubnet": "Stellar",
  stellar: "Stellar",
  Stellar: "Stellar",
  BSC: "BNB Chain",
  "eip155:56": "BNB Chain",
  bsc: "BNB Chain",
  bnb: "BNB Chain",
  "BNB Chain": "BNB Chain",
  Arbitrum: "Arbitrum One",
  "eip155:42161": "Arbitrum One",
  arbitrum: "Arbitrum One",
  "Arbitrum One": "Arbitrum One",
  Avalanche: "Avalanche C-Chain",
  "eip155:43114": "Avalanche C-Chain",
  avalanche: "Avalanche C-Chain",
  "Avalanche C-Chain": "Avalanche C-Chain",
  Polygon: "Polygon",
  "eip155:137": "Polygon",
  polygon: "Polygon",
  Kaia: "Kaia",
  "eip155:8217": "Kaia",
  kaia: "Kaia",
  "Robinhood Chain": "Robinhood Chain",
  "eip155:4663": "Robinhood Chain",
  // 2026-11-27 Hedera レーン。Stellar と同じく KNOWN には足さない（isMainnet と L0 の公開集計の鍵を動かさない）。
  "hedera:mainnet": "Hedera",
  hedera: "Hedera",
  Hedera: "Hedera",
  "keeta:21378": "Keeta",
  keeta: "Keeta",
  Keeta: "Keeta",
};

/** Canonical CAIP-2 for each public name. One id per chain, not the alias that happened to arrive first. */
const PUBLIC_CHAIN_NETWORKS: Record<string, string> = {
  Base: "eip155:8453",
  Solana: `solana:${SOLANA_MAINNET_GENESIS}`,
  Tempo: "eip155:4217",
  XRPL: "xrpl:0",
  Celo: "eip155:42220",
  Arc: "eip155:5042",
  Stellar: "stellar:pubnet",
  "BNB Chain": "eip155:56",
  "Arbitrum One": "eip155:42161",
  "Avalanche C-Chain": "eip155:43114",
  Polygon: "eip155:137",
  Kaia: "eip155:8217",
  "Robinhood Chain": "eip155:4663",
  Hedera: "hedera:mainnet",
  Keeta: "keeta:21378",
};

/**
 * 公開の鎖の表。正準 CAIP は PUBLIC_CHAIN_NETWORKS。
 * canonicalNetworkId の別名表とは別なので、表に鎖を足して別名を足さないと試験が落ちる。
 */
export function publicChainCanonRows(): { label: string; network: string; spellings: string[] }[] {
  const spellingsByLabel = new Map<string, string[]>();
  for (const [spelling, label] of Object.entries(PUBLIC_CHAIN_LABELS)) {
    const list = spellingsByLabel.get(label);
    if (list) list.push(spelling);
    else spellingsByLabel.set(label, [spelling]);
  }
  const labels = new Set<string>([...Object.keys(PUBLIC_CHAIN_NETWORKS), ...spellingsByLabel.keys()]);
  return [...labels].map((label) => ({
    label,
    network: own(PUBLIC_CHAIN_NETWORKS, label) ?? "",
    spellings: spellingsByLabel.get(label) ?? [],
  }));
}

/**
 * 3.8b の 10 鎖（公開名と CAIP-2）。要件 3.8b が固定した IG の内訳の 10 で、名前で列挙する。
 * PUBLIC_CHAIN_NETWORKS から導かない: 2026-11-11 に Robinhood Chain が公開の鎖に入ったが、
 * 3.8b は「Robinhood を足して 11 にしない」「Polygon と Monad は 3.11 の公開の後」と書く。
 */
const TRACEABLE_PUBLIC_CHAIN_LABELS = [
  "Base",
  "Solana",
  "Tempo",
  "XRPL",
  "Celo",
  "Arc",
  "Stellar",
  "BNB Chain",
  "Arbitrum One",
  "Avalanche C-Chain",
] as const;

export function traceablePublicChains(): { label: string; network: string }[] {
  return TRACEABLE_PUBLIC_CHAIN_LABELS.map((label) => {
    const network = own(PUBLIC_CHAIN_NETWORKS, label);
    if (!network) throw new Error(`traceablePublicChains: ${label} has no public CAIP-2`);
    return { label, network };
  });
}

/** Public name. Accepts a CAIP-2 id, a legacy slug, or a `chainLabel()` key such as `BSC`. */
export function publicChainLabel(networkOrChain: unknown): string {
  if (typeof networkOrChain !== "string" || networkOrChain === "") return chainLabel(networkOrChain);
  const lower = networkOrChain.toLowerCase();
  const caip = toCaip2(networkOrChain);
  const joined = chainLabel(caip ?? networkOrChain);
  for (const key of [networkOrChain, lower, caip, joined]) {
    const label = key ? own(PUBLIC_CHAIN_LABELS, key) : undefined;
    if (label) return label;
  }
  return joined;
}

/**
 * Canonical CAIP-2 for a chain key or a raw network id.
 * Unknown ids that already look like CAIP-2 pass through. A name with no id returns null.
 */
export function chainNetwork(networkOrChain: unknown): string | null {
  if (typeof networkOrChain !== "string" || networkOrChain === "") return null;
  const label = publicChainLabel(networkOrChain);
  const listed = own(PUBLIC_CHAIN_NETWORKS, label);
  if (listed) return listed;
  for (const [k, v] of Object.entries(KNOWN)) {
    if (v === label && k.includes(":")) return k;
  }
  if (label === "Solana") return `solana:${SOLANA_MAINNET_GENESIS}`;
  if (label === "Solana Devnet") return `solana:${SOLANA_DEVNET_GENESIS}`;
  const caip = toCaip2(networkOrChain);
  if (typeof caip === "string" && caip.includes(":")) return caip;
  if (networkOrChain.includes(":")) return networkOrChain;
  return null;
}

/** `l1.byChain` / L0 `byChain` identity. `chain` is the join key and does not change. */
export function chainIdentity(chain: string): { chain: string; label: string; network: string } {
  return {
    chain,
    label: publicChainLabel(chain),
    network: chainNetwork(chain) ?? chain,
  };
}

export function isTestnet(network: unknown): boolean {
  return TESTNET_LABELS.has(chainLabel(network));
}

/**
 * mainnet と**分かっている** id か（2026-09-29 監査 5 周目）。「Mainnets only」の表（L0 の byChain）はこれで絞る。
 * isTestnet の否定では足りない: 名前を持たない id（例 eip155:11142220 を名前で持つ前）はテストネットとも
 * 言えないので mainnet の表に入っていた。ここでは、名前を持つ mainnet（KNOWN の値のうちテストネットでないもの・
 * Solana mainnet・XRPL mainnet）と Algorand mainnet の genesis だけを mainnet とし、それ以外（未知の id）は落とす。
 * 落とした件数は state API の byChainUnclassified に出す（黙って消さない）。
 */
export function isMainnet(network: unknown): boolean {
  if (typeof network !== "string" || network === "") return false;
  if (network === ALGORAND_MAINNET) return true;
  const label = chainLabel(network);
  if (TESTNET_LABELS.has(label)) return false;
  if (label === "Solana") return true;
  return MAINNET_LABELS.has(label);
}

const MAINNET_LABELS = new Set(Object.values(KNOWN).filter((l) => !TESTNET_LABELS.has(l)));

// ------------------------------------------------------------
// 受領証（tx）へのリンク。2026-09-02 敵対的監査: /decisions・/impact に受領証リンクが
// なく、endpoint 頁は basescan 固定で Solana の tx が壊れたリンクになっていた。
// 行き先はチェーンで決まり、形が合わない tx には URL を作らない（壊れたリンクを
// 出すより「—」の方が正直）。
// ------------------------------------------------------------
const EVM_TX_RE = /^0x[0-9a-fA-F]{64}$/;
/** Solana signature: base58, 64 bytes → 86–88 chars. */
const SOLANA_TX_RE = /^[1-9A-HJ-NP-Za-km-z]{86,88}$/;
/** XRPL transaction hash: 32 bytes as bare hex（0x 無し・慣例は大文字）。 */
const XRPL_TX_RE = /^[0-9A-Fa-f]{64}$/;
/** Stellar transaction hash: 32 bytes as bare hex（0x 無し）。 */
const STELLAR_TX_RE = /^[0-9A-Fa-f]{64}$/;
/** Hedera transaction id（`0.0.x@秒.ナノ秒` か `0.0.x-秒-ナノ秒`）。 */
const HEDERA_TX_ID_RE = /^0\.0\.([0-9]{1,19})[@-]([0-9]{1,19})[.-]([0-9]{1,9})$/;

const EVM_EXPLORERS: Record<string, string> = {
  Base: "https://basescan.org/tx/",
  Polygon: "https://polygonscan.com/tx/",
  Kaia: "https://kaiascan.io/tx/",
  // 2026-09-17 Arc レーン。testnet の explorer は確かめていないので載せない（壊れたリンクより「—」）。
  Arc: "https://explorer.arc.io/tx/",
  Tempo: "https://explore.tempo.xyz/tx/",
  // 2026-10-10 Celo レーン。mainnet（eip155:42220）だけ——ラベル "Celo Sepolia" / "Celo Alfajores" はここに無いので
  // テストネットの tx にはリンクを作らない（Arc と同じ: 壊れたリンクより「—」）。
  Celo: "https://celoscan.io/tx/",
  // 2026-10-21: BSC mainnet（eip155:56）。chainLabel は "BSC"。"BSC Testnet"（eip155:97）はここに無いので
  // テストネットの tx にはリンクを作らない。
  BSC: "https://bscscan.com/tx/",
  // 2026-10-22 Arbitrum レーン。mainnet（eip155:42161）だけ——ラベル "Arbitrum Sepolia" はここに無いので
  // テストネットの tx にはリンクを作らない（Celo と同じ: 壊れたリンクより「—」）。
  Arbitrum: "https://arbiscan.io/tx/",
  // 2026-10-26 Avalanche レーン。mainnet（eip155:43114）だけ。ラベル "Avalanche Fuji" はここに無いので
  // テストネットの tx にはリンクを作らない（Arbitrum と同じ: 壊れたリンクより「—」）。
  Avalanche: "https://snowtrace.io/tx/",
};

/**
 * Network a receipt link should name. The purchase row's network is the chain
 * that was paid. Null falls back to the catalog network.
 */
export function receiptNetwork(paid: string | null | undefined, catalog: string | null | undefined): string | null {
  // 空文字は欠落と同じ（metrics-rollup.ts の nullif(pu.network, '') と揃える。点検 低3）。
  const p = typeof paid === "string" && paid !== "" ? paid : null;
  const c = typeof catalog === "string" && catalog !== "" ? catalog : null;
  return p ?? c ?? null;
}

/** 購入表の「Payment chain」列の公開名。正は publicChainLabel。chainLabel の結合キーは変えない。 */
export function paymentChainLabel(network: string): string {
  return publicChainLabel(network);
}

/**
 * 名前・短い id・CAIP を、観測所の network 絞り込みが同じ鎖として扱うための綴り。
 * chainLabel の戻り値は変えない（isMainnet と l1.byChain の鍵を動かさない）。
 * "bnb" / "bsc" は eip155:56、"stellar" は stellar:pubnet。テストネットは別の鍵のまま。
 */
const FILTER_ALIAS_TO_CANONICAL: Record<string, string> = {
  bnb: "eip155:56",
  bsc: "eip155:56",
  stellar: "stellar:pubnet",
  hedera: "hedera:mainnet",
  celo: "eip155:42220",
  ethereum: "eip155:1",
  arbitrum: "eip155:42161",
  optimism: "eip155:10",
  avalanche: "eip155:43114",
  tempo: "eip155:4217",
  // 公開ラベル（空白を含む）と、PUBLIC_CHAIN_LABELS にあってここへ無かった slug。
  // 小文字のキーが正準 CAIP。新しい公開の鎖は、ここへ slug と公開ラベルを足さないと試験が落ちる。
  "bnb chain": "eip155:56",
  "arbitrum one": "eip155:42161",
  "avalanche c-chain": "eip155:43114",
  "robinhood chain": "eip155:4663",
  keeta: "keeta:21378",
  polygon: "eip155:137",
  kaia: "eip155:8217",
};

const NETWORK_FILTER_SPELLINGS: readonly string[] = [
  ...Object.keys(KNOWN),
  `solana:${SOLANA_MAINNET_GENESIS}`,
  `solana:${SOLANA_DEVNET_GENESIS}`,
  "solana",
  "solana-mainnet",
  "solana-devnet",
  "stellar:pubnet",
  "stellar",
  "hedera:mainnet",
  "hedera",
  "bnb",
  "bsc",
  "celo",
  "polygon",
  "kaia",
  "xrpl",
  "xrpl:mainnet",
  "ethereum",
  "arbitrum",
  "optimism",
  "avalanche",
  "tempo",
];

/**
 * 既知の CAIP-2 を、台帳が保存している綴りへ大小だけ畳む。
 * Solana の genesis は base58 なので、知っているハッシュだけ正準の大小を返し、未知の参照は小文字にしない。
 * Algorand の genesis はここへ入れない（大小が別の鎖になる）。
 */
let knownCaipByLower: Map<string, string> | null = null;

function knownCaipFold(raw: string): string | null {
  if (!knownCaipByLower) {
    const map = new Map<string, string>();
    const add = (id: string) => {
      const key = id.toLowerCase();
      if (!map.has(key)) map.set(key, id);
    };
    for (const id of Object.values(PUBLIC_CHAIN_NETWORKS)) add(id);
    add(`solana:${SOLANA_MAINNET_GENESIS}`);
    add(`solana:${SOLANA_DEVNET_GENESIS}`);
    add("stellar:pubnet");
    add("hedera:mainnet");
    for (const id of Object.values(FILTER_ALIAS_TO_CANONICAL)) add(id);
    for (const key of Object.keys(KNOWN)) if (key.includes(":")) add(key);
    knownCaipByLower = map;
  }
  return knownCaipByLower.get(raw.toLowerCase()) ?? null;
}

/**
 * 絞り込み・既知判定・pick・課金の鎖・キャッシュ鍵・冪等材料が使う、1 つの正規化。
 * 別名と slug は正準 CAIP-2。既知の CAIP は大小を畳む。未知の文字列は trim したまま。
 */
export function canonicalNetworkId(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  const key = trimmed.toLowerCase();
  const alias = own(FILTER_ALIAS_TO_CANONICAL, key);
  if (alias) return alias;
  const slug = toCaip2(trimmed);
  if (slug && slug !== trimmed) return slug;
  return knownCaipFold(trimmed) ?? slug ?? trimmed;
}

function networkGroupKey(raw: string): string {
  return paymentChainLabel(canonicalNetworkId(raw)).toLowerCase();
}

/** 配達フィード等の `network` クエリが、観測所の絞り込みで認識される鎖か。 */
export function isKnownNetworkFilterInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const key = networkGroupKey(trimmed);
  for (const spelling of NETWORK_FILTER_SPELLINGS) {
    if (networkGroupKey(spelling) === key) return true;
  }
  return false;
}

/**
 * Network 列の title。絞り込みの鎖がカタログの network と違う行は、購入の network で入ったと書く。
 * カタログの network が絞り込みに入る行は、今までどおり台帳の id を title にする。
 */
export function networkFilterCellTitle(catalogNetwork: string | null, filter: string | null): string | undefined {
  if (!filter) return catalogNetwork ?? undefined;
  const catalogHit =
    !!catalogNetwork && networkFilterIds(filter).some((id) => id.toLowerCase() === catalogNetwork.toLowerCase());
  if (catalogHit) return catalogNetwork ?? undefined;
  const catalog = catalogNetwork ? ` Catalog network: ${catalogNetwork}.` : "";
  return `In this filter because a purchase network matched.${catalog}`;
}

/**
 * Network 列の見える語。公開名は publicChainLabel。台帳の id は title（networkFilterCellTitle）に残す。
 */
export function networkFilterCellLabel(catalogNetwork: string | null, filter: string | null): string {
  if (filter) {
    const catalogHit =
      !!catalogNetwork && networkFilterIds(filter).some((id) => id.toLowerCase() === catalogNetwork.toLowerCase());
    if (!catalogHit) return paymentChainLabel(canonicalNetworkId(filter));
  }
  return catalogNetwork ? publicChainLabel(catalogNetwork) : "—";
}

/** 絞り込みの入力と同じ鎖を指す、台帳に現れうる network 文字列。未知の id はそれ自身だけ。 */
export function networkFilterIds(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const key = networkGroupKey(trimmed);
  const out = new Set<string>();
  for (const spelling of NETWORK_FILTER_SPELLINGS) {
    if (networkGroupKey(spelling) === key) {
      out.add(spelling);
      out.add(canonicalNetworkId(spelling));
    }
  }
  out.add(canonicalNetworkId(trimmed));
  if (!/\s/.test(trimmed)) out.add(trimmed);
  return [...out].sort();
}

/** ネットワークごとの USDC（6 decimals）の識別子。配達フィードの price_usd 照合用。 */
const NETWORK_USDC_ASSET: Record<string, string> = {
  "eip155:8453": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  "eip155:5042": "0x3600000000000000000000000000000000000000",
  "eip155:42220": "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
  "eip155:42161": "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
  "eip155:43114": "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e",
};

/** EURC on EVM chains vet402 may record in L1 purchases (6 decimal stablecoin units, spec P2-2). */
const NETWORK_EURC_ASSET: Record<string, string> = {
  "eip155:8453": "0x60a3e35cc4ba33e8699b11cfa08cb3788595954c",
  "eip155:43114": "0xc891eb4cbdeff6e073e859e987815ed1505c2acd",
};

export function usdcAssetForNetwork(network: string | null | undefined): string | null {
  if (!network) return null;
  const id = (toCaip2(network) ?? network).toLowerCase();
  return own(NETWORK_USDC_ASSET, id) ?? null;
}

export function eurcAssetForNetwork(network: string | null | undefined): string | null {
  if (!network) return null;
  const id = (toCaip2(network) ?? network).toLowerCase();
  return own(NETWORK_EURC_ASSET, id) ?? null;
}

/** Block-explorer URL for a settlement tx on the given network, or null when the chain has no explorer here or the tx is not well-formed for it. */
export function explorerTxUrl(network: unknown, tx: unknown): string | null {
  if (typeof tx !== "string" || tx === "") return null;
  // "polygon" などの v1 スラグは KNOWN に無いので、先に CAIP-2 へ寄せてからラベルを引く。
  const caip = toCaip2(network);
  const label = chainLabel(caip);
  if (label === "Solana") {
    return SOLANA_TX_RE.test(tx) ? `https://solscan.io/tx/${tx}` : null;
  }
  if (label === "XRPL") {
    return XRPL_TX_RE.test(tx) ? `https://livenet.xrpl.org/transactions/${tx}` : null;
  }
  // stellar:pubnet は chainLabel が id をそのまま返す。KNOWN に "Stellar" を足すと
  // isMainnet と L0/L1 の公開集計の鍵まで動くので、リンクだけ id の完全一致で作る。
  // stellar:testnet などは一致しない（壊れたリンクより「—」）。
  if (caip === "stellar:pubnet") {
    return STELLAR_TX_RE.test(tx) ? `https://stellar.expert/explorer/public/tx/${tx}` : null;
  }
  // hedera:mainnet も Stellar と同じく id の完全一致でだけリンクを作る（testnet は「—」）。HashScan は mirror node の表記で引く。
  if (caip === "hedera:mainnet") {
    const m = HEDERA_TX_ID_RE.exec(tx);
    return m ? `https://hashscan.io/mainnet/transaction/0.0.${m[1]}-${m[2]}-${m[3].padStart(9, "0")}` : null;
  }
  const base = own(EVM_EXPLORERS, label);
  if (!base) return null;
  return EVM_TX_RE.test(tx) ? `${base}${tx}` : null;
}

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const XRPL_ADDRESS_RE = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;
const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;
const HEDERA_ACCOUNT_RE = /^0\.0\.[0-9]{1,19}$/;

/**
 * その network の財布の識別子として形が正しいか（2026-11-30 /wallets）。EVM は 0x + 40 hex、Solana は base58、
 * XRPL は r で始まる classic address、Stellar は G で始まる公開鍵、Hedera は 0.0.<番号>。
 * 台帳の payer に入る `solana_key_missing` などの印は false。
 */
export function isWalletAddressFor(network: unknown, address: unknown): boolean {
  if (typeof address !== "string" || address === "") return false;
  const caip = toCaip2(network);
  if (!caip) return false;
  if (caip.startsWith("eip155:")) return EVM_ADDRESS_RE.test(address);
  if (caip.startsWith("solana:")) return SOLANA_ADDRESS_RE.test(address);
  if (caip.startsWith("xrpl:")) return XRPL_ADDRESS_RE.test(address);
  if (caip.startsWith("stellar:")) return STELLAR_ADDRESS_RE.test(address);
  if (caip.startsWith("hedera:")) return HEDERA_ACCOUNT_RE.test(address);
  return false;
}

/**
 * Block-explorer URL for a wallet address (2026-11-30 /wallets). Same hosts and the same mainnet-only rule as
 * explorerTxUrl, so a testnet or a chain without an explorer here gets null rather than a broken link.
 */
export function explorerAddressUrl(network: unknown, address: unknown): string | null {
  if (!isWalletAddressFor(network, address)) return null;
  const a = address as string;
  const caip = toCaip2(network);
  const label = chainLabel(caip);
  if (label === "Solana") return `https://solscan.io/account/${a}`;
  if (label === "XRPL") return `https://livenet.xrpl.org/accounts/${a}`;
  if (caip === "stellar:pubnet") return `https://stellar.expert/explorer/public/account/${a}`;
  if (caip === "hedera:mainnet") return `https://hashscan.io/mainnet/account/${a}`;
  const base = own(EVM_EXPLORERS, label);
  if (!base || !caip?.startsWith("eip155:")) return null;
  return `${base.replace(/\/tx\/$/, "/address/")}${a}`;
}

/** Hosts `explorerTxUrl` actually emits. A tx link on a public page has to be one of these. */
const PUBLIC_EXPLORER_HOSTS = new Set<string>([
  ...Object.values(EVM_EXPLORERS).map((prefix) => new URL(prefix).host),
  "solscan.io",
  "livenet.xrpl.org",
  "stellar.expert",
  "hashscan.io",
]);

/** True when `url` is https and its host is an explorer this repo already links to. */
export function isPublicExplorerTxUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  return PUBLIC_EXPLORER_HOSTS.has(parsed.host);
}
