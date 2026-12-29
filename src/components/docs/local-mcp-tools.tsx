// The tools @vet402/mcp-server registers. tests/local-mcp-tools-doc.test.ts compares these names with the
// server.tool registrations in packages/mcp-server/src/index.ts, so this list cannot fall behind the package.
import { Fragment } from "react";

/** Can sign and pay when a payer key is configured. */
export const LOCAL_MCP_PAYING_TOOLS = ["pay_if_trusted", "safe_pay", "find_and_pay"] as const;
/** Read only. No API key needed. */
export const LOCAL_MCP_READING_TOOLS = ["check_resource_decision", "diagnose_x402_url", "audit_seller_code", "wallet_status"] as const;
/** Need an API key. */
export const LOCAL_MCP_KEYED_TOOLS = [
  "check_agent_trust",
  "check_wallet_trust",
  "check_payee_trust",
  "explain_trust_score",
  "attest_x402_payment",
] as const;
export const LOCAL_MCP_TOOLS: readonly string[] = [
  ...LOCAL_MCP_PAYING_TOOLS,
  ...LOCAL_MCP_READING_TOOLS,
  ...LOCAL_MCP_KEYED_TOOLS,
];

export function LocalToolNames({ names }: { names: readonly string[] }) {
  return (
    <>
      {names.map((name, i) => (
        <Fragment key={name}>
          {i === 0 ? "" : i === names.length - 1 ? " and " : ", "}
          <code>{name}</code>
        </Fragment>
      ))}
    </>
  );
}
