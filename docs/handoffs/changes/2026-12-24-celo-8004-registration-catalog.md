## 2026-12-24 Celo ERC-8004 登録から見つけた x402 売り手を目録に載せる（L0 のみ）

## なぜ

Celo の ERC-8004 登録から x402 の売り手が見つかったが、facilitator の掲示板や売り手の /.well-known に載っていないものがある。未払い 402（L0）の対象にするため、手で確かめた URL だけを別の出どころとして同期する。この PR では 1 件も買わない。

## 変えたもの

- `src/lib/observatory/celo-8004-registrations.ts` — 手書き一覧・402 プローブ・`syncCelo8004Registrations`（source = `celo_8004_registration`）。
- `src/lib/observatory/seller-well-known.ts` — 402 本文の `tool.method` 先頭語と bazaar の method が試した HTTP method と違うとき、宣言どおり GET/POST で載せる。
- `src/lib/observatory/seller-retest-requests.ts` — `notSellerRetestRequestSourceSql()` に `celo_8004_registration`（L1 候補・自動測り直し・公開掲載数から外す）。
- `src/lib/observatory/listing-sources.ts` / `src/components/site/faq-data.ts` — resolver と FAQ の出どころに 1 行（登録を推薦しない旨を明記）。
- `src/app/api/cron/catalog-sync-aux/route.ts` — Rail402 の後に同期（失敗しても他を止めない）。

## 買わない

自動の L1 と自動の測り直しから外す。買うのは `seller-retest-requests.ts` に人が書いた依頼だけ（a-identity の risk_check など既存の Celo 依頼はそのまま）。

## 試験

- `tests/celo-8004-registrations.test.ts`
- `tests/celo-8004-registrations.pg.test.ts`
- `tests/seller-well-known.test.ts`（tool.method の POST 補正）