## 2026-12-26 server-batch

- Badge embeds: unread SVG (`record unavailable`, no-store) when vet402 cannot read records, instead of “not yet measured”.
- Cron failures: shared `cronFailure` returns `cron_failed` plus `job`; raw errors stay in logs only (14 routes).
- Spending halt: `halt_flag_unreadable` is a fixed symbol without driver text.
- Copy: diagnose ALLOW scope, ApiDocsRest middleware facilitator paragraph. The WARN sentence in rules-text stays as it is: dated integrity text quotes it.
- Endpoint badge: a failed read of the split by side, or an unreachable rate-limit store, gives the same unread image. The halt read keeps the driver text in the redacted log.
- The payee, agent and host badges do the same. A failed read used to show "Unverified" for five minutes, or a 404.
- `index-owners` keeps its per-index error text, now redacted.
