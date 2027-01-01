## 2027-01-02 Discovery descriptions from sibling listings and L0 402

- `/discovery/resources` and `/discovery/search` fill a missing description at read time, from another active row with the same resource URL or, if none passes the seller-text checks, from the newest L0 probe of the last 30 days that stored one. Filled rows set `extensions.vet402.description_source` to `same_url_listing` or `seller_402`.
- Missing means empty, whitespace, or text that the seller-text checks reject. Every other description keeps its bytes. A filled description is the text the checks return.
- L0 probes store `resourceDescription` on `raw_response_meta` when the 402 carries seller text (v2 `resource.description`, else v1 `accepts[0].description`). No new network calls and no new DB columns.
- `GET /api/v1/find` and MCP find apply the same fill for `seller_description` without `description_source`.
