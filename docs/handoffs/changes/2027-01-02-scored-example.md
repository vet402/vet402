## 2027-01-02 An example that runs all parts of the scored forecast buyer together

`examples/scored-forecast-buyer` connects the stored history, the payment journal, `safePay`, the chain reader and the saved weather observations. Its command line only prints the plan. `packages/sdk/test/scored-days.test.mjs` runs it for 36 simulated days with real files, a simulated chain and shops that fail, and kills the process at four points of a payment.
