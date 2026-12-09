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

Why the reservation goes in before settle (and not "settle, then insert, refuse on a unique violation"):
inserting after settle turns the losing request of a race into "paid, no row". Inserting before settle can only leave
"row, not paid" (settle refused and the release `DELETE` also failed). That row keeps `payment_ref = reserved:<from>:<nonce>`,
the hourly run never measures it (no money spent on it), and it is closed as `refused` after 15 minutes so the operator can
check on chain whether that authorization nonce was used.

Steps (the database URL stays in the environment, never on screen or in a file in the repo):

```sh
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
  was not recorded. Check on Base that the authorization nonce was used before sending anything.
- `refundBy` is `requestedAt` + 7 days. The table has no closed-at column, so this is the earliest the 7 days can end.
- `isOwnWallet: true` is a payment from a vet402 wallet. Nothing to return.
- The table has no "refunded" mark. Keep the refund transaction next to the request id in the operator's records.
