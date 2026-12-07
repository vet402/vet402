## 2026-12-07 waitlist の申し込みに utm_source を残す

- **何を**: `ReservationForm` が頁の URL の `utm_source` を読み、`POST /api/v1/waitlist` の本文に `utm_source` として送る。route は `[A-Za-z0-9_-]{1,64}` だけを残し、それ以外は捨てる（拒否はしない）。残し先は note の見出し行で、`host=<ホスト>` の次（ホストが無ければ先頭）に `utm_source=<値>`。読み出しは `utmSourceFromWaitlistNote`。note は 500 字以内のまま（自由記述の側を削る）。自由記述が `host=` か `utm_source=` で始まるときは `> ` を前に付けて見出しと取り違えないようにした。IP・生の URL は残さない。
- **なぜ**: Eliza のプラグイン 0.1.2 の見張りのリンク（`/watch?...&utm_source=elizaos-plugin`）から来た `seller_watch` の申し込みを 12/13 の判定で数えるため。
- **影響**: 列もマイグレーションも足していない。utm_source の無い申し込みは今までと同じ note になる。集計は `select coalesce(substring(note from '^(?:host=[^\n]*\n)?utm_source=([A-Za-z0-9_-]{1,64})(?:\n|$)'), '(none)') as utm_source, interest, count(*) from waitlist_entries group by 1, 2 order by 3 desc`。form は `src/lib/waitlist/utm.ts`（import なし）だけを読み、host の解析（drizzle）を頁のバンドルに持ち込まない。
