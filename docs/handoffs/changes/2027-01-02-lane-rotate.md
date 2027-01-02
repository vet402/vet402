## 2027-01-02 Every host in a purchase lane gets its turn

- A listing that is skipped before a payment leaves no row, so it was first in line again on the next run and the hosts behind it never came up.
- `laneFloorPick` in `src/lib/observatory/l1-runner.ts` still takes the first half of a lane's slots from the top of the same order. The other slots go around the hosts, one listing per host, and a host moves to its next listing on each lap. The position comes from the clock (one step per 6 hours).
- The lane query reads up to 200 rows, so that hosts behind a large seller are in the list. The order, the price and daily limits, the two listings per host and every check before a payment are unchanged.
- Celo and Avalanche keep their own order, which already puts hosts that were not tried first.
