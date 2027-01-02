## 2027-01-02 Forecast shares for three to five shops

- `nextSharesMany` in `packages/sdk/src/scored-buyer/shares.ts` compares every pair of shops on the days both have a score, and moves 10 points for the clearest pair. It is not exported from the package.
- `nextShares` for two shops is unchanged, and two shops passed to the new function go through it.
- More pairs mean more chance differences, so the bar for t rises with the number of shops. `packages/sdk/scripts/simulate-shares.mjs` picks the lowest bar that moves equal shops no more often than the two-shop rule does (2000 trials, seed 1223):

| shops | t | equal shops, any move: rho 0 | 0.3 | 0.5 | one worse shop, share went down: rho 0 | 0.3 | 0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | 2.5 | 0.069 | 0.218 | 0.405 | 0.893 | 0.854 | 0.838 |
| 3 | 3.5 | 0.026 | 0.150 | 0.395 | 0.768 | 0.793 | 0.813 |
| 4 | 4 | 0.010 | 0.143 | 0.400 | 0.675 | 0.752 | 0.807 |
| 5 | 4.5 | 0.009 | 0.113 | 0.391 | 0.536 | 0.666 | 0.757 |
