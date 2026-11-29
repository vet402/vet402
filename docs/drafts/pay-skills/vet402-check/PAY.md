name: vet402-check
category: security
description: Check an x402 seller before an agent pays it. vet402 buys from public x402 catalogs with its own wallets and returns allow, warn or block with the purchase record behind the answer.
use_case: Call before paying an unfamiliar x402 endpoint, to see whether paid calls to that seller returned content.
price: 0.002 USDC per call on Solana or Base
Spend-aware usage: One call per seller URL is enough for most agents. The same answer is free and keyless at https://vet402.com/api/v1/check with a per-minute limit per IP. This paid route is for agents that need the answer without that limit.