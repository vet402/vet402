## 2026-12-31 AgentKit と x402 Bazaar クライアント向けの vet402 discovery 頁

**何を**: `/docs/bazaar`（人の頁）と `/docs/bazaar.md` に、AgentKit の `X402ActionProvider_discover_x402_services` と `@x402/extensions/bazaar` の `withBazaar` から `https://vet402.com` の discovery を読む手順を載せた。curl と `extensions.vet402` の表、検索専用である事と払う前の再確認を短く書いた。
**なぜ**: discovery-search（GET /discovery/search・GET /discovery/resources）があるが、公式クライアントの設定例が無かった。
**影響**: 頁のコードを変えたら `tests/bazaar-page-1231.test.ts` を通し、npm の @coinbase/agentkit 0.10.4 と @x402/extensions 2.35.0 でローカル mock 上でも動かしてから commit する。CI は npm を叩かない。