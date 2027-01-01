## 2027-01-01 共有 payTo・価格の掲載では掲載単位の外部決済件数を公開しない

同じ payee_id で同じ網・額・資産の別 resource 掲載があるとき、索引の endpoint_id 付き件数は「この URL への支払い」と言えない。`sharedListingPayeeForEndpoint` で EXISTS 検出し、判定は内部 facts のまま、`presentDecision` と facts ルート・check・find・MCP で決済欄と `others_30d` を落とす（wash_dominated はそのまま）。説明文は `SHARED_LISTING_OTHERS_MESSAGE`。OpenAPI / SDK の SellerFacts で決済フィールドは省略可。