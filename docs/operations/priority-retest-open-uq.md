# Paid priority re-measure: the open-request index and refunds (2026-12-09)

Two operator tasks for `POST /api/v1/sellers/priority-retest`:
applying the partial unique index before the route reopens, and listing the requests to refund.
Neither one moves money. The refund itself is sent by hand.

## 1. Apply the partial unique index (owner approval first)

Why it is needed: the intake inserts the request row as a reservation before it settles the payment
(`reservePriorityRetest` in `src/lib/observatory/priority-retest.ts`). The index
`priority_retest_requests_open_uq` allows one open row (`pending` or `l0_done`) per `(url, method)`,
so the second of two simultaneous requests for one listing is refused with `409 already_queued` before settle.
Until the index exists, the reservation insert fails and the intake answers `503 not_accepting_yet` without settling.

Why not `CREATE INDEX CONCURRENTLY`: the table is small (0 rows in production on 2026-12-09), the step runs with
`lock_timeout '3s'` inside one transaction, and a duplicate makes the whole transaction roll back with no index left.
`CONCURRENTLY` cannot run inside a transaction and leaves an invalid index behind when it fails.

Why the reservation goes in before settle (and not "settle, then insert, refuse on a unique violation"):
inserting after settle turns the losing request of a race into "paid, no row". Inserting before settle can only leave
"row, not paid" (settle refused and the release `DELETE` also failed). That row keeps `payment_ref = reserved:<from>:<nonce>`,
the hourly run never measures it (no money spent on it), and it is closed as `refused` after 15 minutes so the operator can
check on chain whether that authorization nonce was used.

Steps (the database URL stays in the environment, never on screen or in a file in the repo).
Run them from a clean checkout of the latest `origin/main`, so step 3 applies the SQL file that matches the deployed code
(an older checkout can carry an older copy of the file):

```sh
# 0) A clean checkout of the latest origin/main (not a working tree with local edits).
git fetch origin && git worktree add --detach /tmp/vet402-open-uq origin/main && cd /tmp/vet402-open-uq
git log -1 --format='%H %cs' -- scripts/sql/2026-12-09-priority-retest-open-uq.sql   # the file's last commit

# 1) Confirm which database the URL points at. Stop unless it prints the production database name you expect.
psql "$DATABASE_URL" -X -A -t -c "SELECT current_database(), current_user, inet_server_addr();"

# 2) The index cannot be built while two open rows share one listing. Expect 0 rows.
psql "$DATABASE_URL" -X -c "SELECT url, method, count(*) FROM priority_retest_requests WHERE status IN ('pending', 'l0_done') GROUP BY url, method HAVING count(*) > 1;"

# 3) Apply (one transaction, lock_timeout 3s, safe to re-run).
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-09-priority-retest-open-uq.sql

# 4) Confirm the index exists with the WHERE clause.
psql "$DATABASE_URL" -X -A -t -c "SELECT indexdef FROM pg_indexes WHERE indexname = 'priority_retest_requests_open_uq';"
```

If step 2 returns rows, do not apply. Report the rows (url, method, count) and decide which open request to close first.

When done, remove the checkout: `cd - && git worktree remove /tmp/vet402-open-uq`.

### Undo (roll back the index)

Drop the index only with the paid route paused (`PRIORITY_RETEST_PAUSED = true` in
`src/lib/observatory/priority-retest-price.ts`, deployed). With the index gone, the reservation insert fails
(`ON CONFLICT` has no matching index, PG error code `42P10` in the `priority_retest_reserve_failed` log line) and the
intake answers `503 not_accepting_yet` without settling, so a paused route and a missing index both fail closed.

Rolling the code back: only to a commit whose `src/lib/observatory/priority-retest-price.ts` has `PRIORITY_RETEST_PAUSED = true` (check with `git grep "PRIORITY_RETEST_PAUSED = true" <commit>`), such as `b6d169f3` on origin/main. Older code settles before it inserts,
so with the index in place the loser of a race is charged with no row.

```sh
psql "$DATABASE_URL" -X -A -t -c "SELECT current_database(), current_user, inet_server_addr();"   # confirm first
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "SET lock_timeout = '3s'; DROP INDEX IF EXISTS priority_retest_requests_open_uq;"
psql "$DATABASE_URL" -X -A -t -c "SELECT count(*) FROM pg_indexes WHERE indexname = 'priority_retest_requests_open_uq';"   # expect 0
```

Going back to code from before 2026-12-09 (the version that inserted the row after settle, without a reservation):
that code does not read the index, so it runs with or without it. Before deploying it, close or finish every row whose
`payment_ref` starts with `reserved:` (the old hourly run does not know the prefix and would measure them as paid requests):

```sh
psql "$DATABASE_URL" -X -c "SELECT id, status, requested_at FROM priority_retest_requests WHERE payment_ref LIKE 'reserved:%' AND status IN ('pending', 'l0_done');"
```

Expect 0 rows. Otherwise let the hourly run close them as `refused` (it closes a reservation once it is 15 minutes old)
and check again. They then show in the refund list as `paymentConfirmed: false`. The old code also counts done from any paid attempt on the listing, not only the one made
for the request, so keep the route paused while the old code is live.

## 2. List the requests to refund (read only)

The public promise (terms section 17, `/sellers/plan`, the API docs and the 402 description): when a paid priority
re-measure closes as `expired` or `refused`, the operator returns the same amount of USDC by hand to the wallet that paid,
within 7 days.

```sh
./node_modules/.bin/tsx scripts/priority-retest-refunds.ts            # reads DATABASE_URL from the environment
./node_modules/.bin/tsx scripts/priority-retest-refunds.ts --db-url-file <path>   # or the DATABASE_URL= line of a file
```

The script opens the connection read only (`default_transaction_read_only=on`) and stops if the transaction is not read only.
It prints one JSON line per request: `id`, `payer`, `amountAtomic` (USDC, 6 decimals), `status`, `reason`,
`paymentConfirmed`, `paymentRef`, `requestedAt`, `l1DueAt`, `refundBy`, `isOwnWallet`. It never prints the database URL.

- `paymentConfirmed: false` means `payment_ref` is `unknown:<from>:<nonce>` or `reserved:<from>:<nonce>`: the settle result
  was not recorded. Check on Base that the authorization nonce was used before sending anything. Then take the transaction
  that used the nonce and check that it is not the `payment_ref` of another request, and not a row in
  `x402_overage_payments` (`SELECT 1 FROM x402_overage_payments WHERE tx = '<tx>'`). If it is, that payment already bought
  another request: return nothing for this row.
- `refundBy` is `requestedAt` + 7 days. The table has no closed-at column, so this is the earliest the 7 days can end.
- `isOwnWallet: true` is a payment from a vet402 wallet. Nothing to return.
- The table has no "refunded" mark. Keep the refund transaction next to the request id in the operator's records.

## 3. Rotating CDP_API_KEY_SECRET

The request id is an HMAC of the signer and nonce keyed by `CDP_API_KEY_SECRET` (`priorityRetestSignatureId`), and the
primary key on that id is what refuses one signed payment for two requests. After a rotation, a signature already used
gets a new id, so it can reserve again (it can never settle twice on chain, so it ends as refused with an unknown
payment). Pause the paid route before rotating the key, and when you refund an unconfirmed row afterwards, do the
transaction check in section 2 (it catches a payment that already bought another request).
