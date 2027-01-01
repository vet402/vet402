## 2027-01-01 Name the test files that were still running when the SDK mutation check times out

- When a test run in the SDK mutation check is stopped at the time limit, the log now names the test files that had not finished. Before, it printed an empty report.
- The time limit, the tests and the mutations are unchanged.
- verified: manual, with a sample test file that never ends
