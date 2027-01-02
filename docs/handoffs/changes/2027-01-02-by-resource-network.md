## 2027-01-02 by-resource の任意 network クエリ

- `GET /api/v1/delivery/by-resource` に任意の `network`（CAIP-2 または公開 slug）を足した。送ったときだけ応答に CAIP-2 の `network` を写す。網が無ければ `delivery: null` で他網へ逃げない。
- `network` を送らない呼び方は応答を変えない。annotate とスナップショット lookup の行の選び方も変えない。