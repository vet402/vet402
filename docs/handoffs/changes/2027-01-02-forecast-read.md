## 2027-01-02 Pure functions that read a daily high temperature from a paid forecast response body

- `packages/sdk/src/scored-buyer/read-forecast.ts`, `local-day.ts`, `places.ts`, and `query.ts` map four response shapes to a single temperature in 0.1 °C units and the shop-stated window, using station coordinates from api.weather.gov and IANA timezones from the same source.
- Nothing imports these files yet. They are not in the package exports, the CLI, or the public docs, and they perform no HTTP requests and no payment.