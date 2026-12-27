# MCP buyer demo

**What this demo will show:** Cursor or Claude calls the hosted vet402 MCP server to check an x402 URL before payment.

**Status:** planned. This folder has no code yet, so there is nothing to run here.

## Use the MCP server today

- [MCP setup guide](../../docs/mcp-setup.md) (Cursor, Claude Desktop, Claude Code)
- [Hosted MCP reference](https://vet402.com/docs/mcp)
- [@vet402/mcp-server package README](../../packages/mcp-server/README.md)

Hosted endpoint (no API key): `https://vet402.com/mcp`. Without a key, calls to tools other than `check_x402_seller` count toward the first 100 free calls per IP each UTC day.
