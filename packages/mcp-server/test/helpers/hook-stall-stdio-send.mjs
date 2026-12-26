/**
 * Test-only loader hook: stall or reject StdioServerTransport.prototype.send (no product env vars).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const mode = process.env.VET402_TEST_STDIO_SEND_MODE ?? "";

if (mode === "stall" || mode === "reject") {
  StdioServerTransport.prototype.send = async function stallSend(_message) {
    if (mode === "reject") throw new Error("stdio send rejected");
    await new Promise(() => {});
  };
}