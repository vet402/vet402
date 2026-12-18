# JPYC と Polygon の L1 購入レーン（設計メモのみ）

実装はこのドキュメントの範囲外。vet402 が **読む**（diagnose・固定資産表）ところは別ブランチで先行する。ここでは将来 L1 で **Polygon 上の USDC と JPYC を買う**ときの接続点を書く。

## スコープ

- Polygon（`eip155:137`）での L1 購入を有効にするときの変更箇所の列挙
- `budget.ts` の `CappedChain` / `CHAIN_DAILY_CAPS` への追加
- 日次上限・財布・署名経路の前提
- JPYC の EIP-3009（`DOMAIN_SEPARATOR`・`authorizationState`）を `eth_call` で確かめる手順

購入コード・budget.ts・x402-payer へのパッチは行わない。

## 固定資産（読取側との一致）

| ネットワーク | 資産 | コントラクト | 桁 |
| --- | --- | --- | --- |
| `eip155:137` | USDC（Circle native） | `0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359` | 6 |
| `eip155:137` | JPYC | `0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29` | 18 |

JPYC の同一アドレスは Ethereum / Avalanche / Kaia でも公式に案内されている（出典: [JPYC 公式・偽トークン注意喚起](https://corporate.jpyc.co.jp/news/posts/Notice)、[faq.jpyc.co.jp 偽 JPYC 警告](https://faq.jpyc.co.jp/s/article/fake-jpyc-warning)）。Polygon 上のトークン頁: [polygonscan.com/token/0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29](https://polygonscan.com/token/0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29)。

## `budget.ts` への追加（将来）

1. **`CappedChain` 型**に `polygon`（必要なら `jpyc` をチェーン別ではなく資産別フラグで切るかは購入経路の分割方針で決める）を足す。
2. **`CHAIN_DAILY_CAPS`** に例として次の形の行を足す（数値は運用で決め、ここには既定を書かない）:
   - `polygon`: `networkLike: "eip155:137"`（完全一致。Amoy 等のテストネットを巻き込まない）
   - `env`: 例 `L1_POLYGON_DAILY_CAP_USD`
3. **`cappedChainFor("eip155:137")`** が `polygon` を返すよう分岐を足す。
4. **`l1-runner.ts` の `LANE_NETWORK` / `laneExclusionClause`** に Polygon を足し、既存レーンと同様に「その network の accept だけを買う」漏斗を維持する。
5. **日次上限の単位**: 既存 EVM USDC レーンと同様、DB 台帳は 6 桁 USD 原子で追う。JPYC を買う場合は **JPYC 額を USD 換算しない**で別カウンタにするか、上限を「JPYC 原子」で持つかを先に決める（換算するなら換算元レートの出典と更新時刻を公開面に書く義務が生じる）。

## インフラ前提

- `POLYGON_RPC_URL` が設定されていること（`src/lib/chain/chains.ts` の `defaultRpc` は空。未設定時は索引・クライアントは enabled にならない）。
- `EVM_INDEX_CHAINS` の Polygon 行は既に `rpcEnv: "POLYGON_RPC_URL"`。L1 開始時は **決済索引**と **payer の RPC** が同じ env を指すか、意図的に分けるかを決める。
- 財布: 既存 EVM レーンと同様、チェーンごとの hot wallet / キー管理。Polygon 用の支払人アドレスと POL（ガス）残高監視を足す。

## Polygon USDC の EIP-3009

Arc / Celo 等と同じ型の確認:

1. `name()` / `version()` で EIP-712 ドメイン語を実測する（Base の "USD Coin" と Polygon USDC が同一とは限らない）。
2. `authorizationState(owner, nonce)` が存在し、使い済み nonce が再署名されないことを確認する。
3. `transferWithAuthorization` の受領ログが `eip155:137` 上で payTo・額・資産アドレスと一致するか、遅延回収レーン（`recover-late.ts` のチェーン表）に Polygon 行を足してから確認する。

## JPYC の EIP-3009 可否（`eth_call` 手順）

実装前に Polygon RPC（または Ethereum 主網）でコントラクト `0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29` に対し次を実行する。

### 1. インターフェースの有無

```text
authorizationState(address,bytes32) → bool
DOMAIN_SEPARATOR() → bytes32
```

`eth_call` で selector が返るか。無ければ EIP-3009 購入経路は使わず、別の `assetTransferMethod`（許可されたものだけ）を設計する。

### 2. DOMAIN_SEPARATOR の安定性

- `DOMAIN_SEPARATOR()` を2回読み、同一であること。
- 可能なら `eip712Domain()`（EIP-5267）が実装されていれば、chainId が `137`（Polygon で試す場合）と一致すること。

### 3. authorizationState の挙動

- 未使用の `bytes32` nonce とテスト用 `owner` で `authorizationState` が `false` であること。
- 本番購入後、同じ nonce で `true` になること（テストネットまたは極小額の本番1回）。

### 4. 署名ドメインと `extra`

seller の 402 `extra.name` / `extra.version` が 1–3 の実測と一致しない accept は、既存 EVM レーンと同様 **拒否**する（`hasCanonicalUsdcDomain` 相当を JPYC 用に分岐する）。

### 5. 18 桁と価格照合

- カタログ・402 の `amount` は JPYC **原子単位**（10^18）。
- L0/L1 の価格一致判定で USDC 6 桁に寄せない（診断の `quoteAtomic` と同じ原則）。

## `x402-payer` / `EVM_PAY_CHAINS`（将来）

- `evmChainFor("eip155:137")` が non-null になるのは **フラグと品質ゲートの後**（Arc と同型の `OBSERVATORY_*_L1_ENABLED` パターン）。
- USDC と JPYC で **別ピン行**にするか、1 チェーン2資産を `selectAccept` がどう選ぶかを決める（漏斗: カタログ宣言と一致しない accept は買わない）。

## 公開面

- `/x402/chains/polygon`、`/x402/chains/kaia`、`/x402/chains/jpyc` は読取専用として先に出る。L1 開始時は `GuideChain.l1Lane` を true にし、台帳に `l1.byChain` が載るタイミングで文言を切り替える。
- 数字は台帳読取のみ（固定値をページに書かない）。

## 検証チェックリスト（実装時）

- [ ] `env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/diagnose-jpyc-polygon.test.ts`
- [ ] `env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/polygon-chain-read.test.ts`
- [ ] Polygon 有効化後: `settlements` 索引の partial/skipped 開示
- [ ] 1 回の極小額 JPYC 購入で nonce-bound 再読まで通す（本番フラグ ON 時）

## Kaia（`eip155:8217`）読取レーン

Polygon と同じ段の L0: diagnose で Kaia 上の **固定 JPYC** を読み、公開面に `/x402/chains/kaia` を出す。L1 購入・決済索引への USDC 行は、Circle 一次が無い限り足さない。

### 固定資産（一次確認）

| ネットワーク | 資産 | コントラクト | 桁 | 出典 |
| --- | --- | --- | --- | --- |
| `eip155:8217` | JPYC | `0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29` | 18 | [faq.jpyc.co.jp 偽 JPYC 警告（Kaia ChainID 8217 の表）](https://faq.jpyc.co.jp/s/article/fake-jpyc-warning)、[kaiascan.io/token/0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29](https://kaiascan.io/token/0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29) |
| `eip155:8217` | USDC（Circle native） | **PINS 未掲載** | — | [Circle USDC contract addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses) に Kaia 行なし（2026-12-18 確認）。Kaiascan 上の `USDC` ラベル付き ERC-20 は二次情報のみとし、vet402 の固定表には載せない。 |

`src/lib/chain/chains.ts` に chain id `8217`・`KAIA_RPC_URL`・空の `defaultRpc` を登録。未設定時は `isChainEnabled` が false のまま壊れない。

### L0 フィクスチャ（api.k-agentpay.com）

`tests/fixtures/k-agentpay-seoul-now-402.json` は 2026-12-18 に `GET https://api.k-agentpay.com/v1/seoul/now?place=Myeongdong&lang=en` の 402 本体から Kaia JPYC accept 1 件だけを抜いた形。`extra.assetTransferMethod: eip3009`・18 桁 `amount`・`asset` が上記 JPYC アドレス（checksum 無視で一致）。

### Kaia の手数料代払い（fee delegation）と x402 facilitator（設計のみ）

Kaia にはチェーン組み込みの **fee delegation** があり、送信者が KAIA を持たずに、代払いアカウントがガスを負担するトランザクション型が使える（一次: [Integrate Kaia Fee Delegation Service](https://docs.kaia.io/build/tutorials/integrate-fee-delegation-service/)、[Build Fee Delegation Example](https://docs.kaia.io/build/tutorials/fee-delegation-example/)。本番エンドポイント例: `https://fee-delegation.kaia.io`）。

x402 の `exact` + EIP-3009 では、**買い手はオフチェーン署名だけ**送り、**ファシリテータが `transferWithAuthorization` をオンチェーンで実行**する。買い手 EOA に KAIA が無くても、ファシリテータ側ウォレットがガス（KAIA）を払えば決済は成立する。これは Polygon 等の通常 EVM と同型。

fee delegation が足すのは **別経路**である。送信者が `FeeDelegatedValueTransfer` 型で署名し、代行サーバが再署名してブロードキャストする流れは、トークン転送そのものではなく **ネイティブ KAIA 送金**向けのパターンがドキュメントの中心である。JPYC の EIP-3009 1 トランザクションを、買い手無ガスで済ませる本命は **ファシリテータが submit する形**であり、公開例では api.k-agentpay.com 系の facilitator が verify/settle でガスを負担する（参考実装の説明: [k-agentpay/kaia-x402](https://github.com/k-agentpay/kaia-x402)）。

fee delegation サービスは API キー・ホワイトリスト・DApp 残高前提であり、x402 facilitator と **直接同一ではない**が、運用者が「ユーザー KAIA 不要」を徹底する別レイヤとして併用しうる。vet402 L1 を Kaia で開く前に、採用するのがファシリテータ単体か、Kaia 公式代払い API か、を決め、whitelist と残高監視を誰が持つかを書く。

### JPYC `eth_call` 実測（公開 RPC・読取のみ）

コントラクトは全チェーンで同一アドレスの **EIP-1967 プロキシ**（実装 `0xafac17fc3936a29ca2d2787ced3c5d1c52007d2e`、2026-12-18・Ethereum / Kaia で `eth_getCode` 一致）。

| ネットワーク | 公開 RPC（実測日 2026-12-18） | `name()` | `decimals()` | `version()` | `DOMAIN_SEPARATOR()` | `authorizationState(0x00…01, 0x00…00)` |
| --- | --- | --- | --- | --- | --- | --- |
| `eip155:1` | `https://ethereum.publicnode.com` | `JPY Coin` | `18` | **revert** | **revert** | `false` |
| `eip155:137` | `https://polygon-bor-rpc.publicnode.com` | `JPY Coin` | `18` | **revert** | **revert** | `false` |
| `eip155:43114` | `https://api.avax.network/ext/bc/C/rpc` | `JPY Coin` | `18` | **revert** | **revert** | `false` |
| `eip155:8217` | `https://public-en.node.kaia.io` | `JPY Coin` | `18` | **revert** | **revert** | `false` |

補足:

- `transferWithAuthorization(...)` は `eth_call` 無引数で **revert（nonpayable として存在）**。Polygon / Kaia で同じ。
- 402 の `extra.name` / `extra.version`（例: k-agentpay の `JPY Coin` / `1`）は、オンチェーン `version()` が無いため **実装側ドメイン組み立てと突合**が必要。L1 購入前は極小額またはテストネットで署名検証を一度通す。
- diagnose の check id `asset_usdc` は後方互換名。意味は **固定済み決済資産（USDC または JPYC）** で、応答に `label: "Pinned settlement asset"` を付ける（2026-12 読取ブランチ）。

### Kaia 検証チェックリスト（読取）

- [ ] `env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/kaia-chain-read.test.ts`
- [ ] `env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/diagnose-k-agentpay-kaia.test.ts`
- [ ] `env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/diagnose-jpyc-polygon.test.ts`