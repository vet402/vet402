## 2027-01-05 A question naming Celo gets a verdict when the listed 402 accepts Celo

- **What**: when `network=eip155:42220` is named and no listing row of the URL is on Celo, vet402 reads the listing on another network if its `accepts` pass the same gate as vet402's own Celo purchases. ALLOW needs a delivered Celo purchase in the last 30 days to a recipient the listed 402 names on Celo. Without one the answer is at most WARN with `network_not_delivered`. Every recipient named on Celo goes through the sanctions list.
- **Rules**: `2027-01-05.1`, effective 2027-01-05T00:00:00.000Z. Before that time the answer stays `network_unmatched`.
- **Surfaces**: check (GET, POST, batch, presign, MCP), `resources/{id}/decision?network=`, resolve. Find and sellers.json are unchanged. A question naming another chain, or no chain, is unchanged.
