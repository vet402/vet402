## 2027-01-01 HISTOR の記事（/blog/histor-mcp-tool-changes・.md）

- 本文は `src/lib/answers/histor.ts`。HISTOR の作者が全文を見て公開を了承した文なので、一字も変えない。`tests/histor-post-0101.test.ts` が、了承された文の SHA-256 と照合する。
- 了承された文は、言葉つきのリンクを本文の中に持つ。記事の本文で `[言葉](https の URL)` を使えるようにした（`inlineParts` の `link`）。`.md` はそのままの文字を返す。
