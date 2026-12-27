/**
 * Test-only loader hook: stall or reject StdioServerTransport.prototype.send (no product env vars).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const mode = process.env.VET402_TEST_STDIO_SEND_MODE ?? "";

if (mode === "stall" || mode === "reject") {
  StdioServerTransport.prototype.send = async function stallSend(message) {
    if (mode === "reject") throw new Error("stdio send rejected");
    // Tells the parent which answer is being held, so it can stop the process at that exact point.
    process.stderr.write(`VET402_TEST_SEND_STALLED ${message?.id ?? ""}\n`);
    await new Promise(() => {});
  };
}