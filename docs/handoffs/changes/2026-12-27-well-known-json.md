## 2026-12-27 seller well-known: per-host manifest path and url field
- `listing-sources.ts`: `aemb.pro` と `priorseal.xyz` をホスト一覧に足し、ホストごとの manifest 道（`aemb.pro` は `/.well-known/x402.json`、ほか3件は `/.well-known/x402`）を表で持つ。公開 URL はその道から並べる。
- `seller-well-known.ts`: 取得先をホスト表の URL に合わせ、`resources[]` の `url` 欄を `resource` の次に読む（両方あるときは `resource` 優先）。