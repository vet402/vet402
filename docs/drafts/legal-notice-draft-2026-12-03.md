# Legal Notice 改訂草案（専門家確認前・未公開）

**このファイルは草案です。法的適合性は未判断です。デプロイ・マージによる公開は、弁護士等の確認と Takeshi さんの明示承認があるまで行わない。**

## 公開手順チェックリスト（本番に出す前）

- [ ] 日本の商法・特商法・インボイス制度に照らした文言レビュー（外部専門家）
- [ ] 運営形態（株式会社vet402）と表示事項（販売事業者名・責任者・所在地・電話）の整合
- [ ] 消費税・適格請求書の記載が実態と一致しているか（税理士確認）
- [ ] `src/lib/about/credentials.json` の funding 行と Relationships が一致しているか
- [ ] `LEGAL_NOTICE_DISPLAY`（`src/lib/legal/document-dates.ts`）の改訂日更新
- [ ] 本草案を `src/app/legal/notice/page.tsx` に反映する PR を別途作成（この草案ファイルだけでは本番は変わらない）
- [ ] デプロイ承認（vet402 部門）後に https://vet402.com/legal/notice を目視確認
- [ ] 旧運営者名 KIZUNA Creation は履歴説明の箇所にのみ残す方針の最終確認

## 草案本文（English、公開頁と同じ体裁想定）

### How vet402 is operated

vet402 (formerly known as Vouch) is developed and operated by **vet402 Inc.** (株式会社vet402), a company established in Japan. The public operator name changed from the sole proprietorship trade name KIZUNA Creation in December 2026; the product, service, and these disclosures are otherwise unchanged. It is built for agent developers who need to verify an x402 endpoint before paying it, and for the service operators who accept those payments. Anyone can create an account and pay for a plan from the dashboard, so the disclosure below applies to the paid plans.

### Disclosure under Japan's Act on Specified Commercial Transactions

| Field | Draft text |
| --- | --- |
| **Seller** | vet402 Inc. (株式会社vet402) |
| **Person responsible for operations, address, and telephone number** | Provided without delay on request (proviso to Article 11 of the Act). Ask by email at support@vet402.com; reply by email. No reason for the request is needed. |
| **Contact** | support@vet402.com (email) |
| **Price** | Same rendering as today from `BILLING_PLANS` / `PREPAID_PACKS` in code (do not freeze amounts in this draft). |
| **Other charges** | None from vet402. Card issuer and internet costs are the customer's. |
| **Payment method** | Stripe Checkout (card and methods Stripe offers on that page). Card numbers are not stored by vet402. |
| **When you pay** | Same as current `/legal/notice` (monthly subscription, proration on plan change). |
| **When the service is provided** | Same as current page. |
| **Cancellation** | Same as current page (Stripe customer portal). |
| **Refunds** | Same as current page (digital service; law-required refunds excepted). |
| **System requirements** | Same as current page. |

### Notes for professional review (not for publication)

- Whether a corporate seller line alone satisfies Art. 11 for the current entity type is **not decided here**.
- Tax / qualified invoice wording on the live page still refers to a sole proprietorship; this draft **does not** claim that the tax paragraphs are correct for a corporation until reviewed.
- Address and phone remain on-request under Art. 11 proviso unless counsel advises otherwise.

## 本番ページとの差分

| 箇所 | 本番（ブランチ時点） | 草案 |
| --- | --- | --- |
| `src/app/legal/notice/page.tsx` | KIZUNA Creation, sole proprietorship | vet402 Inc. (株式会社vet402) |
| 公開経路 | 既存ルート `/legal/notice` | **なし**（本ファイルのみ） |