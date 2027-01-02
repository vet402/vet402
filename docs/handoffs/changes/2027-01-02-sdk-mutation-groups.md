## 2027-01-02 Run the SDK mutation tests in three groups

Each mutation ran a file that takes about a minute before it could stop. The test files are now in three groups, from quick to slow, and a mutation stops at the first red group.
Every test file is in exactly one group, and the script refuses to start when one is missing or named twice. The mutations, the tests and the rule that all mutations have to be killed are the same.
One of the jobs still reached the limit of 20 minutes in its last full test run, so the limit is now 30 minutes. A job still fails when a mutation survives.
