## 2027-01-02 What a forecast buyer does now, from its whole history

- `packages/sdk/src/scored-buyer/day.ts` has two pure functions. `nextDayActions` takes the settings and everything stored so far and returns what to buy, fix, anchor, observe and review. `shopDayCaps` splits a daily budget by the shares of the two shops.
- On a UTC day it asks both shops for the local day two dates later, so the daily record can be anchored before that day starts. A purchase made that UTC day at either of the two shops whose outcome is open stops every other purchase of that day.
- Only forecasts anchored before their day count, and only days with an answer for both shops in every city are compared.
- Nothing imports this file yet. It is not in the `exports` of the package, and it makes no request and no payment.

verified: unit, property
