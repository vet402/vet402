# 2026-11 Solana 月次の固定データ

`tests/solana-report-2026-11.test.ts` は、このディレクトリを `reproduce-solana-month.py --from-dir` に渡す。`npm test` はこの中のファイルを読むだけで、`https://vet402.com` には繋がない。

## 絞り方

元の本文は `GET /api/v1/reports/2026-11.csv`（見出しなし）。SHA-256 が `content/reports/solana-2026-11.json` の `source.contentSha256` と一致する物だけを使う。2026-12-03 のその値は `97a1a9a5164240123938c0427308dff87b8e85c3d6cfeffc9ef33c2429efe91c`、行数は 5193。

残す行は `status` が `settled` で、`network` が `solana` で始まる行。この月の `monthNotEstablished` は、その行の `delivery` と `delivery_reason` から出る。列は凍結 CSV の全列で、順も同じ。見出しは付けない。

`delivery.csv?days=366` と `export.csv?days=366` は、スクリプトが毎回読む。この月の凍結は `delivery` 列を持つので、`month_not_established` はそちらの 366 日ファイルを使わない。固定データは見出し行だけで、隣の `.headers` に `x-vet402-truncated: false` を置く。累計（running totals）は、この見出しだけでは再現しない。

ファイル名はスクリプトの `local_body_path` と同じ規則。クエリはパスの末尾に `__q_` を付けて足す（`delivery.csv?days=366` は `delivery.csv__q_days=366`）。

## 作り直す

凍結 CSV と JSON が手元にあるとき:

```
python3 tests/fixtures/solana-2026-11/generate.py --csv <凍結CSV> --json <凍結JSON>
```

引数なしは `https://vet402.com` から凍結の JSON と CSV だけを取る。366 日の export と delivery は取らない。SHA-256 が上の公開値と違うときは書き出さずに止まる。
