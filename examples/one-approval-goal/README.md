# One approval, shop after shop until one delivers

The owner signs once for a purpose, a total and a deadline. The agent then buys inside that total until a shop delivers. This example runs the whole way on a local anvil with public test keys and test tokens.

```bash
npm ci --prefix packages/sdk && npm run build --prefix packages/sdk
node examples/one-approval-goal/run-goal.mjs
```

It needs [anvil](https://getfoundry.sh) and prints one line of JSON for each step.

| Shop | What it does | What happens |
|---|---|---|
| shop1 | Refuses before it is paid | The money goes back to the owner |
| shop2 | Takes the payment and sends an empty answer | It counts as spent, and the next shop is tried |
| shop3 | Takes the payment and sends the forecast | Done |

At the end it compares the balances on the chain with the goal to the last unit, takes the permission back, shows that the contract refuses another pull, and puts the last purchase on one sheet.

- The shops answer inside the script. The test token has no transfer by signature, so each shop's payment is a plain transfer of the signed amount.
- No shop here promises a refund. For a shop that does, the goal stops and asks a person when nothing arrives.
- Start it again with the same `ONE_APPROVAL_GOAL_DIR` and chain (`ONE_APPROVAL_GOAL_RPC`) after a crash. It goes on where it stopped and pays no shop twice. When it cannot tell whether a payment went through, it asks a person.

The exit code is 0 when all of this held, 3 when a person is asked, and 1 when a check failed.
