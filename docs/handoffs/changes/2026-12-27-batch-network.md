## 2026-12-27 batch-network（一括 check の出品選択）

### 変えたもの

- `POST /api/v1/check/batch` の各要素は、トップレベルの `network` または `payment_requirements.network`（両方あるときは後者）で `parseListingNetworkQuery` を通し、`GET /api/v1/check?network=` と同じ出品を読む。無効な網は要素だけ `invalid_network`。`network_unmatched` と `delivered_on_network` は GET が出すときだけ batch の要素にも出す（`note` は GET/presign と同様 batch の固定欄には入れない。not_in_catalog 用の note も従来どおり batch には無い）。
- 重複除去の鍵は `url`・`method`・正準化した出品網。通し直し（名簿）にも同じ網を渡す。
- 署名の受取票（`checkCanonicalInput`）は GET と同じ 3 行（`network` 行は付けない。GET も付けていないため）。

### 触っていないもの

- 判定規則・額・支払い・無料枠の数え方。`src/lib/protect`・`src/lib/mcp/tools.ts` の本体。

### 試験

- `tests/batch-network.test.ts`（parse / dedupe）
- `tests/batch-network.pg.test.ts`（設計の表・GET との並列比較）
- 既存 `tests/block-list.pg.test.ts` の golden は main から作った見本のまま。network_unmatched 場面の batch だけ、意図した違いとして `tests/helpers/block-list-golden.ts` に答えの全体を書いて比べる