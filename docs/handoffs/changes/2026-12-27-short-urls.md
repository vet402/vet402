## 2026-12-27 short legal and contact URLs
- `next.config.ts`: `/terms`, `/privacy`, `/legal`, `/tokushoho`, `/contact` を恒久 308 で正典の legal パスへ転送（クエリは Next の既定どおり引き継ぎ）。
- `not-found.tsx` と payee・agent・rwa の `not-found.tsx`: `robots` を noindex/follow、`alternates.canonical` を `null` にして layout の `./` を打ち消す。