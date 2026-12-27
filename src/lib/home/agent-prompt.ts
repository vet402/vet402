/** The text behind "Copy agent prompt". The visitor pastes it into their own agent. */
export const AGENT_SETUP_PROMPT = `Set up vet402 so you can buy paid APIs for me.

1. Add the MCP server https://vet402.com/mcp (no key needed).
2. When I name a job, call find_x402_sellers to list APIs that delivered in a paid test.
3. Before any payment, call check_x402_seller on the URL you picked. Stop on WARN or BLOCK and tell me why.
4. That server does not pay. To pay, follow https://vet402.com/connect and ask me first. I choose the wallet and the spending limit.
5. After a payment, call check_after_payment and show me who received the money.`;
