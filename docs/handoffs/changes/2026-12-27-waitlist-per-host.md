## 2026-12-27 申し込みを、host ごと・日ごとに残す
- waitlist_entries は (email, interest) で1行だった。同じメールの2通目は、別の host でも次の月でも書かれず、答えは 201 Recorded だった。
- 一意を (email, interest, host, UTC の日) に変えた。同じ日に同じ host を2回送った時だけ1行にまとめる。
- route は変えていない（ON CONFLICT DO NOTHING は索引を名指ししていない）。答えの Recorded が、いつも本当になる。
- 当てる順: scripts/sql/2026-12-29-waitlist-per-host-day.sql を先に、デプロイを後に（required.json が求める）。
