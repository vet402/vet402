import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { entryTarget } from "../../../packages/rwa/entry";
import { EXAMPLE_WALLETS } from "../../../packages/rwa/examples";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { rwaUsdgLaneOpen } from "@/lib/rwa-usdg-lane";

/**
 * /rwa — where "paste any wallet" lands. One field, no wallet connection, no
 * sign-in: a GET form that sends the pasted address to /rwa/[address]. Below it,
 * the same 30-second path as docs/rwa/README.md (2026-09-29 audit: the first
 * page a judge opens must carry it). No link into the parent product's pages.
 */

const REPO = "https://github.com/kzmttkc/vet402/blob/main";
const EXPLORER = "https://robinhoodchain.blockscout.com";
/** The demo wallet of the submission (SPEC patch 011/016): a public wallet, not the operator's. */
const DEMO = "0xE9B08727131E34010b34006c660D4c1B436EC25f";
const ANCHOR = "0x1955137e7773f2459eb75fb88842026c6517c22d";
const PAID_TX = "0xeb26d1b5b0b1a12056ec8abd99640fcbb00860552b4c5a44d3e1b67b3da73760";
/** The latest anchor of the demo record: rwa-recon-0.3 (fixtures/rwa/anchors/rwa-recon-0.3-76177721.json). */
const ANCHOR_TX = "0x15f9ed8ae5dd466c2f35021c9f1291e7a624abbb52c8ac26b54d47442f585c7f";

const RWA_DESCRIPTION =
  "Paste a Robinhood Chain wallet and see its Stock Token record rebuilt from public chain data. Not investment advice.";

export const metadata: Metadata = pageMetadata({
  title: "Robinhood Chain wallet: Stock Token track record",
  description: RWA_DESCRIPTION,
  path: "/rwa",
});

export default async function RwaEntryPage({ searchParams }: { searchParams: Promise<{ address?: string | string[] }> }) {
  const target = entryTarget((await searchParams).address);
  if (target.kind === "go") redirect(target.path);

  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "RWA", path: "/rwa" },
  ]);
  const webPage = webPageJsonLd({
    name: "vet402 /rwa",
    description: RWA_DESCRIPTION,
    path: "/rwa",
  });

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
      />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(webPage) }}
      />
      <h1 className="text-xl font-semibold">vet402 /rwa</h1>
      <p className="mt-4">
        Someone shows you their Stock Token track record. Paste their Robinhood Chain wallet and see what the chain
        says instead.
      </p>

      <form action="/rwa" method="get" className="mt-6 flex flex-col gap-2 sm:flex-row">
        <label htmlFor="address" className="sr-only">
          Wallet address
        </label>
        <input
          id="address"
          name="address"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder="0x… or an explorer link"
          className="w-full border px-3 py-2 font-mono text-sm"
        />
        <button type="submit" className="border px-4 py-2 text-sm font-semibold">
          Rebuild
        </button>
      </form>
      {target.kind === "invalid" && (
        <p className="mt-2 text-sm" role="alert">
          That doesn&apos;t contain a wallet address (0x followed by 40 hex characters).
        </p>
      )}

      <p className="mt-6 text-sm">
        No wallet connection and no sign-in. The page reads each canonical Stock Token&apos;s transfers (Robinhood&apos;s own list of 195), Uniswap swaps checked
        against the official factory and the Chainlink feed, and says what it could not parse. A wallet that holds
        none of them gets that answer in seconds. A first look at an active wallet can take up to a minute. The page
        says so and reloads itself.
      </p>
      <h2 className="mt-8 text-lg font-semibold">Try these wallets</h2>
      <p className="mt-2 text-sm">No Stock Token wallet of your own? These traded through the official Uniswap pools.</p>
      <ul className="mt-2 space-y-1 text-sm">
        {EXAMPLE_WALLETS.map((w) => (
          <li key={w.address}>
            <Link className="font-mono underline" href={`/rwa/${w.address}`}>
              {w.address.slice(0, 10)}…{w.address.slice(-4)}
            </Link>{" "}
            {w.note}
          </li>
        ))}
      </ul>
      <h2 className="mt-8 text-lg font-semibold">30 seconds</h2>
      <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm">
        <li>
          A real record:{" "}
          <Link className="underline" href={`/rwa/${DEMO}`}>
            {DEMO.slice(0, 10)}…{DEMO.slice(-4)}
          </Link>
          , a public wallet that holds NVDA and QQQ and sold out of SPY. It is marked <code>partial</code> and says how
          many of its movements were not decoded.
        </li>
        <li>
          Look-alikes: the demo wallet was sent a fake NVDA (&quot;NVIDIA Robinhood Coin&quot;). A fake USDG transfer
          was also logged from it to a copy of a real counterparty&apos;s address. The page names both and does not
          count them.
        </li>
        <li>
          Corporate actions (share multiplier changes): NVDA, SPY and QQQ each changed their multiplier while the
          wallet held them. The page lists each change with its tx.
        </li>
        <li>
          Coverage: the 195 canonical Stock Tokens in{" "}
          <a className="underline" href="https://docs.robinhood.com/chain/contracts" rel="noreferrer" target="_blank">
            Robinhood&apos;s own list
          </a>
          , with a Chainlink price for the 33 that have a feed.
        </li>
        <li>
          Three numbers, three meanings. <b>−$9.62</b> is one NVDA round trip priced by hand (
          <a className="underline" href={`${REPO}/fixtures/rwa/B.md`} rel="noreferrer" target="_blank">
            Fixture B
          </a>
          , replayed in CI). <b>−$113.98</b> is the demo wallet&apos;s realized NVDA. <b>−$273.01</b> is its realized
          total on the sales that could be priced: NVDA −$113.98, QQQ −$170.59, SPY +$11.56. The last two are from the
          anchored rwa-recon-0.3 record, as of 2026-09-30 03:00 UTC.
        </li>
        <li>
          Anchor: RwaAnchor{" "}
          <a className="underline" href={`${EXPLORER}/address/${ANCHOR}`} rel="noreferrer" target="_blank">
            {ANCHOR.slice(0, 10)}…
          </a>{" "}
          on Robinhood Chain, source verified, no owner and no upgrade path. It holds the hash of that wallet&apos;s
          rwa-recon-0.3 record at block 76177362, committed in tx{" "}
          <a className="underline" href={`${EXPLORER}/tx/${ANCHOR_TX}`} rel="noreferrer" target="_blank">
            {ANCHOR_TX.slice(0, 6)}…{ANCHOR_TX.slice(-4)}
          </a>
          . The{" "}
          <a className="underline" href={`${REPO}/docs/rwa/README.md`} rel="noreferrer" target="_blank">
            README
          </a>{" "}
          has the one command that recomputes it.
        </li>
        <li>
          Agents: read this record before acting on a Stock Token wallet. The same JSON is free at{" "}
          <code>/api/v1/rwa/facts/&lt;address&gt;</code>
          {rwaUsdgLaneOpen() ? (
            <>
              , or paid over x402 at{" "}
              <code>/api/v1/rwa/paid/facts/&lt;address&gt;</code> for 0.01 USDG on Robinhood Chain, charged only when the
              record is returned. First settlement, a test I paid myself:{" "}
              <a className="underline" href={`${EXPLORER}/tx/${PAID_TX}`} rel="noreferrer" target="_blank">
                {PAID_TX.slice(0, 10)}…
              </a>
              .
            </>
          ) : (
            <>
              . The USDG lane on Robinhood Chain is closed for now. The same record is sold in USDC on Base at{" "}
              <code>/api/v1/rwa/paid/base/facts/&lt;address&gt;?chain=4663</code>, charged only when the record is
              returned.
            </>
          )}
        </li>
      </ol>
      <p className="mt-4 text-sm">
        How it is built and how it keeps running:{" "}
        <a className="underline" href={`${REPO}/docs/rwa/README.md`} rel="noreferrer" target="_blank">
          README
        </a>{" "}
        ·{" "}
        <a className="underline" href={`${REPO}/docs/rwa/OPERATING.md`} rel="noreferrer" target="_blank">
          OPERATING.md
        </a>
      </p>

      <p className="mt-8 text-sm">
        Reconstruction of public chain data. Not investment advice. Not an offer of Stock Tokens, and not a
        recommendation to acquire, sell or delegate them.
      </p>
    </main>
  );
}
