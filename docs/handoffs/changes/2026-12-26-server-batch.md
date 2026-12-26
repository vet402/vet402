## 2026-12-26 server-batch

- Badge embeds: unread SVG (`record unavailable`, no-store) when vet402 cannot read records, instead of “not yet measured”.
- Cron failures: shared `cronFailure` returns `cron_failed` plus `job`; raw errors stay in logs only (14 routes).
- Spending halt: `halt_flag_unreadable` is a fixed symbol without driver text.
- Copy: diagnose ALLOW scope, WARN facilitator note, ApiDocsRest middleware facilitator paragraph; rules-text regenerated.
- Endpoint badge: a failed read of the split by side, or an unreachable rate-limit store, gives the same unread image. The halt read keeps the driver text in the redacted log.
