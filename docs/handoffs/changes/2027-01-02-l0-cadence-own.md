## 2027-01-02 Coverage runs probe delivered listings first

- Six daily coverage cron runs now prepend up to 200 active delivered listings (stale or missing L0) via a five-second bounded SELECT that does not scan the full catalog. It runs beside the main candidate SELECT, so the select budget is unchanged. When the main SELECT finishes first, probing starts up to five seconds later. Class-five priority on the morning l0-probe run is unchanged.
- Cron summaries and the one-line run log include `deliveredCadenceSelected`. Priority candidate SELECT may use up to twenty seconds before the priority stage is skipped for that run; the cap still appears in `capped` when hit.
