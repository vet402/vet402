import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const DEFAULT_SITE = "vet402.com";

/**
 * @param {(args: Record<string, unknown>, state: { calls: number }) => Promise<{ content: { type: string, text: string }[], isError?: boolean, structuredContent?: Record<string, unknown> }>} behavior
 */
export function startMockPublicApprovalMcp(behavior, { siteHost = DEFAULT_SITE } = {}) {
  const state = { calls: 0, lastArgs: null };
  const app = createMcpExpressApp();
  app.post("/mcp", async (req, res) => {
    const server = new McpServer({ name: "mock-vet402-approval", version: "0" }, { capabilities: {} });
    server.registerTool(
      "request_payment_approval",
      {
        description: "mock vet402 approval MCP",
        inputSchema: {
          url: z.string(),
          method: z.string(),
          network: z.string(),
          max_amount_usd: z.number(),
        },
      },
      async (args) => {
        state.calls += 1;
        state.lastArgs = args;
        return behavior(args, state);
      },
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on("close", () => {
        transport.close().catch(() => undefined);
        server.close();
      });
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: String(error instanceof Error ? error.message : error) },
          id: null,
        });
      }
    }
  });
  return new Promise((resolve, reject) => {
    const httpServer = app.listen(0, "127.0.0.1", (err) => {
      if (err) {
        reject(err);
        return;
      }
      const port = httpServer.address().port;
      resolve({
        mcpUrl: `http://127.0.0.1:${port}/mcp`,
        siteHost,
        approveId: (id) => `https://${siteHost}/approve/${id}`,
        state,
        close: () =>
          new Promise((done) => {
            httpServer.close(() => done());
          }),
      });
    });
  });
}

export function okApprovalBody(mock, id = "test_appr", token = "tok_once") {
  const expires = new Date(Date.now() + 900_000).toISOString();
  return {
    content: [{ type: "text", text: JSON.stringify({ approval_url: mock.approveId(id), approval_id: id, expires_at: expires, retrieval_token: token }) }],
    structuredContent: {
      approval_url: mock.approveId(id),
      approval_id: id,
      expires_at: expires,
      retrieval_token: token,
    },
  };
}