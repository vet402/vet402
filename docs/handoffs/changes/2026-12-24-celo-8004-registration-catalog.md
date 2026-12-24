## 2026-12-24 Celo ERC-8004 登録から見つけた x402 売り手を目録に載せる（L0 のみ）

## なぜ

Celo の ERC-8004 登録から x402 の売り手が見つかったが、facilitator の掲示板や売り手の /.well-known に載っていないものがある。未払い 402（L0）の対象にするため、手で確かめた URL だけを別の出どころとして同期する。この PR では 1 件も買わない。

## 変えたもの

- `src/lib/observatory/celo-8004-registrations.ts` — 手書き一覧・402 プローブ・`syncCelo8004Registrations`（source = `celo_8004_registration`）。
- `src/lib/observatory/seller-well-known.ts` — 402 本文の method を absent / GET / POST / rejected に分類。無効な宣言は載せず `method_rejected` を数える。
- `src/lib/observatory/seller-retest-requests.ts` — `notAutoL1PurchaseSourceSql()` で自動 L1 だけ `celo_8004_registration` を外す。L0・公開掲載数は `notSellerRetestRequestSourceSql()` のまま celo を含める。
- `src/lib/observatory/l1-runner.ts` — `coreWhere` に `notAutoL1PurchaseSourceSql()` を足す。
- `src/lib/observatory/listing-sources.ts` / `src/components/site/faq-data.ts` — resolver と FAQ（EIP-8004 の URL は規格説明であり同期の取得先ではない旨）。

## 手で確かめた一覧（未払い 1 回・2026-12-24 JST）

| registration | URL | method | unpaid status | network (402) | amount (402) |
| --- | --- | --- | --- | --- | --- |
| 9339 | https://ajo-ai-tan.vercel.app/api/invoke | POST | 402 | eip155:42220 | 50000 `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` (USDC) |
| 9759 | https://a-identity.xyz/api/celo/tools/risk_check | POST | 402 | eip155:42220 | 5000 `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` (USDC) |
| 9973 | https://anon.sterntalerapp.xyz/v1/index/report | GET | 402 | eip155:42220 | 100000 `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` (USDC) |
| 9978 | https://vigia-celo.netlify.app/api/check | GET | 402 | celo → eip155:42220 | 10000 `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` (USDC・v1 の maxAmountRequired) |
| 9992 | https://naira-rate-api.onrender.com/v1/rates | GET | 402 | eip155:42220 | 10000 `0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771` |
| 10034 | https://contest-radar-celo.vercel.app/api/scan | GET | 402 | eip155:42220 | 10000 `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` (USDC) |
| 10044 | https://usemeet.website/x402/rates | GET | 402 | celo → eip155:42220 | 1000 `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e` (USDT が先頭・USDC も同額・v1 の maxAmountRequired) |
| 10134 | https://hexbox-scout.hexboxtools.workers.dev/v1/brief/full | GET | 402 | eip155:42220 | 20000 `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` (USDC) |
| 10154 | https://upswing-brlrail.upswing-labs.workers.dev/v1/x402/fx-quote | GET | 402 | eip155:42220 | 5000 `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e` |
| 10214 | https://penny-celo-fx.netlify.app/api/quote | GET | 402 | eip155:42220 | 1000 `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` (USDC) |
| 10286 | https://lapak-agent.pages.dev/caption-pack | POST | 402 | eip155:42220 | 990000 `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e` |

額と payTo は同期時の 402 から読み、コードには書かない。

## 載せなかった物（20 件中）

| registration | URL | 理由 |
| --- | --- | --- |
| 9665 | https://comprabtc-api.vercel.app/api/execute | お金を動かす execute 口のため除外 |
| 9669 | https://api.hashproof.dev/issueCredential | 証明を発行する口のため除外 |
| 9687 | https://agents.abapays.com/api/pay/x402 | 目録に別経路で既にある |
| 9883 | https://open-rails-data-agent.shablony-pro.workers.dev/celo/block | 依頼レーン（seller_retest）で既に扱う |
| 9885 | https://newbotlabor--254ecdfcc2de11f19b541607ee4eb77e.web.val.run/api/x402/preflight | 未払い 402 が安定しない（材料で not in list） |
| 9886 | https://apexfaucet.xyz/api/x402/token-rug-gate | 材料で not in list |
| 10016 | https://celo-transaction-trace.onrender.com/decode | Celo Sepolia 向けの口のため mainnet 一覧から外す |
| 10060 | https://tidewatchapp.toradle.ai/api/pay/brief | 材料で mainnet Celo accept 未確認 |
| 10358 | https://asin-hhc.org/verify/premium | 材料で Celo network 未確認 |

## 買わない

自動の L1（`l1-runner.ts` の `coreWhere` を使う主候補・レーン枠・census・自動 retest・買い直し refresh）だけ `notAutoL1PurchaseSourceSql` で外す。依頼レーン（`seller_retest_request`）と売り手枠の waitlist は別入口。

## 試験

- `tests/celo-8004-registrations.test.ts`
- `tests/celo-8004-registrations.pg.test.ts`
- `tests/seller-well-known.test.ts`（method 分類・tool.method の POST 補正）