## 2027-01-02 Order untested listings by fit, name other chains, and read 90 days in MCP find

Free find and the MCP tool find_x402_sellers now order untested listings the way they order sellers, and mark a URL that still has a part to fill in.
With pay_network and no seller, both answers can name chains where a seller for the job delivered and the check answers ALLOW or WARN. The field is left out when that read fails.
The MCP tool now reads tests 30 to 90 days old when the last 30 days list no seller, no listing was removed by a BLOCK check, and pay_network, max_usd, capability_tags and protect_supported are absent, as free find does. A listing tested in the last 30 days is not brought back. Answers from the 30-day window keep their fields.
