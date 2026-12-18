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

- `/x402/chains/polygon` と `/x402/chains/jpyc` は読取専用として先に出る。L1 開始時は `GuideChain.l1Lane` を true にし、台帳に `l1.byChain` が載るタイミングで文言を切り替える。
- 数字は台帳読取のみ（固定値をページに書かない）。

## 検証チェックリスト（実装時）

- [ ] `env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/diagnose-jpyc-polygon.test.ts`
- [ ] `env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/polygon-chain-read.test.ts`
- [ ] Polygon 有効化後: `settlements` 索引の partial/skipped 開示
- [ ] 1 回の極小額 JPYC 購入で nonce-bound 再読まで通す（本番フラグ ON 時）