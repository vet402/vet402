## 2026-12-26 登記まで会社の名乗りを外す（operator-name）

- **何を**: `OPERATOR_IS_REGISTERED = false` と `src/lib/operator.ts` の公開名・cite・JSON-LD 関数で、登記前は「vet402 Inc.」「株式会社vet402」「a company established in Japan」を公開面・配布物から外した。登記日は印を true にするだけで同じ経路が会社名に切り替わる。静的な package.json / LICENSE 類は一覧を `tests/operator-notation.test.ts` が見張る。
- **なぜ**: 会社登記が済むまで法人を名乗らない（オーナー 2026-12-26）。特商法 `/legal/notice` の KIZUNA 個人事業表記と terms・pricing の sole proprietorship 行は意図どおり未変更。
- **影響**: 公開コピー・API `cite`・メタデータ・npm パッケージ author / LICENSE 表記。`/legal/notice` は触っていない。