## 2027-01-02 vet402-pay, the check before each payment for Python (not on PyPI)

`packages/python-pay` turns the program on `/docs/python.md` into something a Python agent can import. `x402_http_client(client, max_units=..., journal=...)` is an `httpx.AsyncClient` whose x402 payments are checked with vet402 first. It works with the official `x402` 2.32.0, USDC on Base, version 2 only. The key stays in the caller's `x402Client`.

- Nothing is signed unless vet402 answers ALLOW and names the offer. The cheapest such offer is signed once per call.
- A note is on disk before signing, one file per request. It goes away after a good answer that was read to the end, and it stays when the result is unknown. Then the same request is refused, also after a restart or `kill -9`.
- `daily_units` caps one UTC day over the processes on one machine that share the journal.
- Differences from the page's program: several calls can run at once on one client, a redirect to another URL is not paid, and offers paid through Permit2 are left out.

`packages/python-sdk` stays the read-only package that it was. CI does not run the new tests yet.

verified: unit
