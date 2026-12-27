## 2026-12-28 URL の頭に https://vet402.com/ を付けると短い判定が文字で返る

- **何を**: `https://vet402.com/https://api.exa.ai/search` が、判定と理由・最後に届いた日・件数・値段と払い先・次にする事・記録・JSON の順の text/plain を返す。`src/proxy.ts` → `src/lib/url-prefix/` → `src/app/check/text/route.ts`。ブラウザの画面の移動（Sec-Fetch-Dest: document）は `/check?url=` へ 307。
- **なぜ**: ページを読む道具しか持たない AI と、URL を手で打つ人のため。Accept に text/html があるだけではブラウザと言えない（Claude Code の WebFetch は `text/markdown, text/html, */*` を送る。2026-12-28 実測）。
- **影響**: 中身は GET /api/v1/check と同じ handler（毎分の枠・1日の無料枠・名簿・60秒のキャッシュが共通）。数える名前だけ `rest:url-prefix`。支払いのヘッダは handler の前で落とし、枠を超えたら 402 でなく 429 と文字。問い合わせの文字列・user:pass・# は受けた所で捨てる。ただし `//` を畳む 308（Vercel と Next がアプリの前に返す）の Location と、Vercel の要求ログには、打たれた文字がそのまま残る。https:// の無い形は受けない（無いファイルの 404 が「記録なし」の 200 に変わるため）。
