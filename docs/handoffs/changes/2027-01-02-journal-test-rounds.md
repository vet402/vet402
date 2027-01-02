## 2027-01-02 Start each round of the journal test together

- In `packages/sdk/test/journal-once.test.mjs`, several processes try to create the same record. On a busy computer one of them could run ahead and create all of them, and then the test failed its own check that they ran at the same time. Now no process starts a round before every process has come to it. What the test asks of the journal did not change.

verified: unit
