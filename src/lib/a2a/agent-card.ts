// ============================================================
// A2A agent card for the well-known path.
// 入口: agentCardForSettled。
// ============================================================
import { keylessDailyNote } from "@/lib/api/keyless-limits";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import { FIND_MAX_ALTERNATIVES } from "@/lib/find/rank";
import { HOME_H1, homeBodyForSettledCount } from "@/lib/og/home-copy";
import { agentTrustProfileEnabled, protectRankingBlendEnabled } from "@/lib/protect/config";
import { SITE_URL } from "@/lib/site-url";

/**
 * A2A agent card for the well-known path.
 * supportedInterfaces points at the hosted MCP endpoint, which is JSON-RPC and
 * exists as the /mcp rewrite. Skills name HTTP routes that exist today.
 * There is no paid find route, so the card does not name one.
 */
export function agentCardForSettled(settled: number | null) {
  const site = SITE_URL;
  const funnelOn = trustLayerStructuredNextActionEnabled();
  const trustProfileOn = agentTrustProfileEnabled();
  const version =
    funnelOn || trustProfileOn || protectRankingBlendEnabled() ? "2026-12-18" : "2026-12-12";

  const safePayPlanSkill = funnelOn
    ? {
        id: "safe_pay_plan",
        name: "Safe Pay Plan with Protect Escrow",
        description:
          "Generate a pre-payment plan with automatic routing to @vet402/sdk protect_pay delivery-verified escrow via MCP safe_pay_plan.",
        tags: ["x402", "escrow", "payments", "protect"],
        examples: [`MCP safe_pay_plan at ${site}/mcp`],
      }
    : {
        id: "safe_pay_plan",
        name: "Plan an x402 payment",
        description:
          "Returns the payment plan for one x402 URL through MCP safe_pay_plan (see examples). " +
          "vet402 holds no key and this tool does not pay.",
        tags: ["x402", "payments"],
        examples: [`MCP safe_pay_plan at ${site}/mcp`],
      };

  const skills = [
    {
      id: "find",
      name: "Find an API that delivers",
      description:
        "Which x402 API will actually deliver for this task? " +
        `Free GET ${site}/api/v1/find?q= takes one string of 3 to 80 characters and matches it to listing URLs and descriptions. ` +
        "A row needs a vet402 paid test in the last 30 days and a delivered rate of at least 80%. " +
        `At most ${FIND_MAX_ALTERNATIVES} rows come back. No account and no API key. ` +
        `find_x402_sellers at ${site}/mcp uses the same ranking and accepts a limit up to 10.`,
      tags: ["x402", "find"],
      examples: [`GET ${site}/api/v1/find?q=weather`],
    },
    {
      id: "check",
      name: "Check a seller",
      description:
        "Did this x402 seller deliver when vet402 paid it? " +
        `Free GET ${site}/api/v1/check?url= returns ALLOW, WARN or BLOCK from purchases vet402 made with its own money, with the transaction linked where one exists.${keylessDailyNote()} ` +
        `Paid GET ${site}/api/v1/paid/check?url= is 0.002 USDC on Base, with no account. vet402 does not charge that call when it has no record of the URL. ` +
        `check_x402_seller at ${site}/mcp reads the free record.`,
      tags: ["x402", "check"],
      examples: [`GET ${site}/api/v1/check?url=https://api.exa.ai/search`],
    },
  ];

  if (trustProfileOn) {
    skills.push({
      id: "agent_trust_profile",
      name: "Get Agent Trust Profile",
      description:
        `Retrieve a signed agent-level trust profile unifying ERC-8004 agentId, origin, payTo, and Protect escrow outcomes via GET ${site}/api/v1/agent-trust or MCP get_agent_trust_profile.`,
      tags: ["x402", "erc-8004", "identity", "reputation"],
      examples: [`GET ${site}/api/v1/agent-trust?origin=https://api.exa.ai`],
    });
  }

  skills.push(safePayPlanSkill);

  return {
    name: "vet402",
    description: `${HOME_H1}. ${homeBodyForSettledCount(settled)}`,
    version,
    documentationUrl: `${site}/docs`,
    provider: {
      organization: "vet402",
      url: site,
    },
    supportedInterfaces: [
      {
        url: `${site}/mcp`,
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0",
      },
    ],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["application/json"],
    skills,
  };
}