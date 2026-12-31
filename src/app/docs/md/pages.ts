// ============================================================
// /docs/<頁>.md の中身（2026-12-28）。api は openapi から、sdk と sellers は短い案内から、ほかは HTML の頁の木から作る。
// 新しい docs の頁を足したら DOCS_MD_PAGES とここに 1 行ずつ足す（足し忘れは tests/front-door-1228.test.ts が落とす）。
// 入口: renderDocsMarkdown。
// ============================================================
import type { ReactNode } from "react";
import AfterPaymentPage from "@/app/docs/after-payment/page";
import CatalogsPage from "@/app/docs/catalogs/page";
import BazaarDocsPage from "@/app/docs/bazaar/page";
import LangchainDocsPage from "@/app/docs/langchain/page";
import McpDocsPage from "@/app/docs/mcp/page";
import GetFoundDocsPage from "@/app/docs/get-found/page";
import DocsIndexPage from "@/app/docs/page";
import ReceiptsDocsPage from "@/app/docs/receipts/page";
import SafePayDocsPage from "@/app/docs/safe-pay/page";
import WalletDocsPage from "@/app/docs/wallet/page";
import { renderLangchainTestMarkdown } from "@/lib/docs/langchain-page-text";
import { WALLET_SETUP_COMMAND } from "@/lib/docs/wallet-page-text";
import { SITE_URL } from "@/lib/site-url";
import { renderApiMarkdown } from "@/lib/front-door/api-page";
import { treeToMarkdown } from "./tree";
import type { DocsMdPage } from "@/lib/front-door/paths";
import { renderPythonMarkdown } from "@/lib/front-door/python-page";
import { renderSdkMarkdown } from "@/lib/front-door/sdk-page";
import { renderSdkProgramMarkdown } from "@/lib/front-door/sdk-program-page";
import { renderSellersDocMarkdown } from "@/lib/front-door/sellers-doc-page";

const PAGES: Record<Exclude<DocsMdPage, "api" | "sdk" | "sdk-program" | "python" | "langchain-test" | "sellers">, () => ReactNode | Promise<ReactNode>> = {
  index: DocsIndexPage,
  mcp: McpDocsPage,
  "safe-pay": SafePayDocsPage,
  langchain: LangchainDocsPage,
  bazaar: BazaarDocsPage,
  receipts: ReceiptsDocsPage,
  "after-payment": AfterPaymentPage,
  catalogs: CatalogsPage,
  wallet: WalletDocsPage,
  "get-found": GetFoundDocsPage,
};

export async function renderDocsMarkdown(page: DocsMdPage): Promise<string> {
  if (page === "api") return renderApiMarkdown();
  if (page === "sdk") return renderSdkMarkdown();
  if (page === "sdk-program") return renderSdkProgramMarkdown();
  if (page === "python") return renderPythonMarkdown();
  if (page === "langchain-test") return renderLangchainTestMarkdown();
  if (page === "sellers") return renderSellersDocMarkdown();
  const body = await treeToMarkdown(await PAGES[page]());
  return page === "index" ? `${body}\nAdd .md to a page above for its text, for example ${SITE_URL}/docs/mcp.md. Pay from code: ${SITE_URL}/docs/sdk.md\nWallet with limits for an AI app: \`${WALLET_SETUP_COMMAND}\`\n` : body;
}
