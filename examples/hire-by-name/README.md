# Hire by name, inside one limit

An agent hires another one by name, and that one hires more. One ledger on disk holds the limit, so the amounts of everybody below count once and never pass it. This example runs on one computer. The signature is made with a public test key and is not sent.

```bash
npm ci --prefix packages/sdk && npm run build --prefix packages/sdk
node examples/hire-by-name/run-hire.mjs
```

It prints one line of JSON for each step.

| Who hires | Name | Amount | What happens |
|---|---|---|---|
| agent | `host:weather.example.com` | 400,000 of 1,000,000 | The payee is fixed |
| weather | `host:radar.example.com` | 300,000 | Fits, is read again and signed |
| weather | `host:maps.example.com` | 200,000 | Refused. Only 100,000 is left |
| weather | `host:alerts.example.com` | 100,000 | Another address is asked for right before signing, so nothing is signed and the amount comes back |

Start it again with the same `HIRE_BY_NAME_DIR` after a crash. A request that was allowed to sign is never signed a second time. When the agent's signature is not on file, the amount stays taken and a person decides. A run that stopped before its hires were written starts again in a new folder.

The exit code is 0 when the hire is signed and on the ledger, 3 when a person has to decide, and 1 when a check failed.
