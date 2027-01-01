## 2027-01-05 Celo accept verdict from raw_accepts on another-network listing

- **What**: When `network=eip155:42220` names Celo and there is no active listing row on that network, vet402 may still return a payer verdict if an active listing on another network declares a Celo accept that passes the same gate as L1 Celo purchases, no catalog row names Celo in the network column, and the listing is fresh enough for L1 candidates. Counts and verified terms then come from Celo purchases on that anchor only.
- **Rules**: `2027-01-05.1` (`CELO_ACCEPT_VERDICT_RULES_ROW`), effective `2027-01-05T00:00:00.000Z`.
- **Surfaces**: `checkSeller` (GET/POST check, batch, presign, MCP), `GET /api/v1/resources/{id}/decision?network=`. Resolve, find, and sellers.json are unchanged.
- **Tests**: `tests/celo-accept-0102.test.ts`, `tests/celo-accept-verdict-0102.pg.test.ts`.