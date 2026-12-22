# Install log, 2026-11-30 (A-L7)

> 2026-12-22: the skills CLI route in this log is no longer recommended. /docs/mcp now saves SKILL.md directly.

Each channel was installed into an empty `HOME`, then the first `check_x402_seller` call was made against the server the channel connects to. Times are UTC on 2026-11-30. The plugin source was `vet402/vet402-plugin` at commit `d3f2a8a` (branch `feat/distribution-manifests`), used as a local directory because that branch is not on `main` yet. After it lands on `main`, the same commands run against `vet402/vet402-plugin` on GitHub.

| Channel | Version | Command | Result | Time to installed |
| --- | --- | --- | --- | --- |
| Claude Code | 2.1.332 | `claude plugin validate`, `claude plugin marketplace add <plugin>`, `claude plugin install vet402@vet402` | Validation passed. Plugin installed with the skills `check-x402-before-paying` and `fix-my-x402-endpoint` and `mcp.json` pointing at `https://vet402.com/mcp` | 1 s |
| Gemini CLI | 0.71.1 | `gemini extensions install <plugin> --consent` | `vet402 (1.1.0)` enabled, MCP server `vet402` (`httpUrl` `https://vet402.com/mcp`), both skills listed | 2 s |
| skills CLI | 1.9.1 | `npx skills add <plugin> --all -y` | `check-x402-before-paying` and `fix-my-x402-endpoint` written to `.agents/skills/` | 1 s |
| Cursor | not run | deeplink `cursor://anysphere.cursor-deeplink/mcp/install?name=vet402&config=...` | The config decodes to the same object as the `.cursor/mcp.json` example (tests/agent-skill-well-known.test.ts). Cursor itself was not opened | n/a |
| Claude Desktop and Claude.ai | not run | custom connector with `https://vet402.com/mcp` | Same URL as the other channels. Needs a signed-in app, not run here | n/a |

First tool call, 00:20:22Z:

```
POST https://vet402.com/mcp  tools/call check_x402_seller {"url":"https://vet402.com/api/v1/x402/check"}
event: message
data: {"result":{"content":[{"type":"text","text":"{\"evidence_age\":null, ... \"not_in_catalog\":true, ... \"same_host_listings\":[...]
elapsed 3.63s
```

The installers do not run an agent turn, so the call above was made with curl against the URL every channel is configured with. An agent session that calls the tool itself needs a signed-in client and was not run.
