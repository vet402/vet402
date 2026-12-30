## 2026-12-30 公開の答えの取引の読みに、2 番目の読み手を足した（Celo・Arc）

**何を**: 支払いの証明・支払い後の確認・取引の頁・受領証の確認・safepay の報告・ERC-8004 の照合が通る `src/lib/payment-proof/chain.ts` で、最初の RPC が「レシートは無い」と答えた時だけ 2 番目に聞く（Celo は celo-rpc.publicnode.com、Arc は公式の rpc.mainnet.arc.io にもう一度）。not_found は両方が「無い」と答えた時だけ。2 番目が答えない・別の網・別の取引・ブロックのハッシュが最初の読み手と違う・そのブロックの取引の一覧に無い時は「今は読めない」。ERC-8004 の網をまたぐ照合は、読めない網が 1 つでもあれば payment_tx_unreadable（60 秒で読み直す）で、proof_tx_not_found_on_known_chains は全部の網が「無い」と答えた時だけ。一時の「読めない」が 60 秒で古くなった後の読み直しは、分ごとの鍵で 1 分に 1 回（`src/lib/erc8004-check/cache.ts`）。

**なぜ**: 公開の RPC は節ごとに古いレシートを持たない物がある。2026-12-30 の実測で forno.celo.org は 12/01〜12/09 の自社の取引を 15 回中 7 回だけ返し、publicnode は 15 回中 15 回返した。Arc の公式は 15 回中 1 回だけ null。

**影響**: 最初の RPC が答えた時の読みの回数は同じ。null の時だけ最大 3 回（chain id・レシート・ブロック）増え、全体の上限 8 秒は同じ。台帳の照合（settlement-verify）と settled の条件・規則の版は変えていない。取引のハッシュは、最初が null の時に Celo は PublicNode、Arc は公式の RPC へも送る（プライバシーの頁の RPC の節に載せる）。
