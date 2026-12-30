/** The text behind "Copy agent prompt". The visitor pastes it into their own agent. */
export const AGENT_SETUP_PROMPT = `Set up vet402 so you can buy paid APIs for me.

1. Add the MCP server https://vet402.com/mcp (no key needed).
2. When I name a job, call find_x402_sellers. Use its sellers list. Skip untested: vet402 shows no paid test of those now.
3. Before any payment, call check_x402_seller on the URL you picked. Pay only on ALLOW. On anything else, stop and tell me why.
4. That server does not pay. To pay, show me this line for my own terminal:
   cd ~ && npx -y vet402@latest setup
   It makes a small wallet with limits and adds the server vet402-wallet. On Windows, or when I bring my own key, help me add the local server instead with: /bin/sh -c "cd ~ && exec npx -y -p @vet402/mcp-server@0.6.0 vet402-mcp". On Windows, run npm install -g @vet402/mcp-server@0.6.0 and use vet402-mcp as the command, without args. I put that key and my spending limits in its settings myself. Never ask me to paste a key in chat. Then use its find_and_pay with mode "quote", show me the price, and buy only after I say yes.
5. After a payment, call check_after_payment on https://vet402.com/mcp with the network and the transaction hash, and show me who received the money.`;
