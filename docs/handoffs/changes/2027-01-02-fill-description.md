## 2027-01-02 Discovery descriptions from sibling listings and L0 402

- Empty catalog descriptions on `/discovery/resources` and `/discovery/search` can be filled at read time from another active row with the same resource URL, or from the newest L0 probe within 30 days. Filled rows set `extensions.vet402.description_source` to `same_url_listing` or `seller_402`.
- L0 probes store `resourceDescription` on `raw_response_meta` when the 402 envelope carries seller text (v2 `resource.description`, else v1 `accepts[0].description`). No new network calls and no new DB columns.
- `GET /api/v1/find` and MCP find apply the same fill for `seller_description` without `description_source`. Existing non-empty descriptions and seller-text sanitization are unchanged.
