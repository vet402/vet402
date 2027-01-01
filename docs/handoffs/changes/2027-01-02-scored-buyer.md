## 2027-01-02 Pure functions that score a bought forecast against a public observation

- `packages/sdk/src/scored-buyer/` checks a forecast that is fixed before the day starts, reads observations from api.weather.gov, takes the day's maximum, scores each shop by absolute error and returns the next split between two shops.
- The split moves by 10 points at most once a week, after 14 scored days, and only when the difference is more than 2.5 standard errors. No amount is an input or an output.
- A day with more than two hours between usable reports is not scored, whatever the reports show. A real page of observations is a test fixture.
- Nothing imports these files yet. They are not in the package exports, the CLI or the docs, and they make no request and no payment.
- verified: unit
