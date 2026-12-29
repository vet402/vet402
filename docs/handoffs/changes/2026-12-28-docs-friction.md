## 2026-12-28 AI が迷う所の直し（止まっている口・短い openapi・額の単位）

### 何を
- 既定で止まっている 11 口を、配る openapi・`/docs/api.md`・404 の案内から外した。表は `src/lib/docs/off-routes.ts`（道 → 旗の関数）。正典の `docs/openapi.yaml` には `x-vet402-status: "off"` を残す。旗を上げた配備では、同じ口が自動で載る。
- `/openapi-core.json`: check・find・resolve・after-pay・decision・track-record だけの openapi（約 7,000 トークン）。正典から作る（`src/lib/docs/openapi-core.ts`）。
- `verified_terms.amount` の単位を openapi と SKILL.md に書いた。台帳は 6 桁の整数で、402 と比べる時は BNB Chain で 10^12 倍、Stellar で 10 倍。Hedera（台帳はドルの値、402 は tinybar）と XRPL（`verified_terms` は null）は比べられないので、払わずに利用者へ聞く。払う前の照合に asset を足した。
- 公開文から環境変数の名前を外し、「既定では止まっている」と書いた。
- openapi の説明を引用符で囲んだ。
- 大きいファイルの案内に大きさを書いた。
- 鍵の案内メール・ホームの部品・README などの curl の URL を単一引用符にそろえた。ホームの見た目は変えていない。

### なぜ
止まっている口・大きいファイル・額の単位を、入口で先に伝えるため。

### 直す時
- 旗で止める口を足したら `OFF_BY_DEFAULT_ROUTES` と openapi の印の両方に足す。片方だけだと `tests/docs-friction-1228.test.ts` が落ちる。
- openapi の `{ … }` の中の説明に読点を書く時は、説明を二重引用符で囲む。

### 影響
- 本番の変数・DB の変更なし。
- `SKILL.md`（agent-skills）の中身が変わった。plugin リポ（vet402-plugin）にも同じバイトの物を出してから本番へ出す。
