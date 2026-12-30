import { URL_PREFIX_EXAMPLE } from "@/lib/url-prefix/answer-refusal";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import TrackView from "@/components/site/TrackView";
import ConnectChooser from "@/components/connect/ConnectChooser";
import { TryInChatConnect } from "@/components/connect/TryInChatConnect";
import MonoCode from "@/components/connect/MonoCode";
import { PromptCopyButton } from "@/components/docs/PromptCopyButton";
import { MCP_FIRST_PROMPTS } from "@/lib/docs/mcp-first-prompts";
import {
  CONNECT_CHOICES,
  CONNECT_KEYLESS_CHECK_CURL,
  CONNECT_CHECK_SHAPE_NOTE,
  CONNECT_KEYLESS_SDK,
  CONNECT_LEAD,
  CONNECT_MCP,
  CONNECT_OWN_KEY,
  CONNECT_PASTE_HREF,
  CONNECT_SIGNUP_HREF,
  CONNECT_WALLET,
} from "@/lib/connect/snippets";
import { keylessUtcDayCapConnectSentence } from "@/lib/api/keyless-limits";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "@/lib/keyless-daily/config";
import {
  CONNECT_CELO_CODE,
  CONNECT_CELO_CODE_KEYED,
  CONNECT_CELO_HEADING,
  CONNECT_CELO_ID,
  CONNECT_CELO_INSTALL,
  CONNECT_CELO_KEY_NOTE,
  CONNECT_CELO_KEYED_FACTS,
  CONNECT_CELO_KEYED_HEADING,
  CONNECT_CELO_KEYED_STEPS,
  CONNECT_CELO_MONTHLY,
  CONNECT_CELO_PASSES,
  CONNECT_CELO_STEPS,
  CONNECT_CELO_STOPS,
  CONNECT_CELO_VERDICTS,
  CONNECT_CELO_WATCH,
} from "@/lib/connect/celo-guard";
import { connectCeloDecisionCurl, getCeloPublicExample } from "@/lib/docs/celo-example";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import styles from "./connect.module.css";

// 2026-11-08 製品の殻: 買う側・売る側・両方を選ぶ入口。説明と手順だけで、お金は動かさない。
// スニペットの出典と検査は src/lib/connect/snippets.ts と tests/connect-page.test.ts。
const CONNECT_DESCRIPTION = `${CONNECT_LEAD} Start as a buyer, a seller or both, with curl, TypeScript, Python, MCP or no code.`;

export const metadata: Metadata = pageMetadata({
  title: "Connect vet402 for x402 buyer and seller agents",
  description: CONNECT_DESCRIPTION,
  path: "/connect",
});

export default async function ConnectPage() {
  const celoExample = await getCeloPublicExample();
  const keylessUtcCap = keylessUtcDayCapConnectSentence();
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Connect", path: "/connect" },
  ]);
  const webPage = webPageJsonLd({
    name: "Connect vet402",
    description: CONNECT_DESCRIPTION,
    path: "/connect",
  });

  return (
    <main className={styles.page}>
      <TrackView event="connect_view" />
      <article className={styles.article}>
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
        <div>
          <h1>{CONNECT_LEAD}</h1>
          <p className={styles.lede}>
            vet402 pays x402 sellers itself and keeps a public record of what came back. Pick your side and start in three steps.
          </p>
          <div className={styles.rule} />
        </div>

        <section className={styles.stack} aria-labelledby="connect-wallet-heading">
          <h2 id="connect-wallet-heading" className={styles.stackHeading}>
            {CONNECT_WALLET.stack}
          </h2>
          <p className={styles.intro}>{CONNECT_WALLET.intro}</p>
          <MonoCode code={CONNECT_WALLET.code} label="Set up a wallet with limits" />
          <p className={styles.intro}>
            <Link href="/docs/wallet" className={styles.link}>
              Limits, backup, funding and how to stop
            </Link>
          </p>
        </section>

        <section className={styles.keyless} aria-labelledby="connect-keyless-heading">
          <h2 id="connect-keyless-heading" className={styles.sectionHeading}>
            Three ways that work without a key today
          </h2>
          <ol className={styles.keylessList}>
            <li className={styles.keylessItem}>
              <p className={styles.keylessLabel}>
                <code className={styles.inlineCode}>GET /api/v1/check?url=…</code>
              </p>
              <MonoCode code={CONNECT_KEYLESS_CHECK_CURL} label="curl check without a key" />
              <p className={styles.keylessLabel}>
                To read it as plain text, put https://vet402.com/ in front of the seller URL:{" "}
                <code className={styles.inlineCode}>{URL_PREFIX_EXAMPLE}</code>. The query string is dropped. Leave API keys
                and logins out of the URL.
              </p>
            </li>
            <li className={styles.keylessItem}>
              <p className={styles.keylessLabel}>
                The paste field on the{" "}
                <Link href={CONNECT_PASTE_HREF} className={styles.link}>
                  home page
                </Link>
              </p>
            </li>
            <li className={styles.keylessItem}>
              <p className={styles.keylessLabel}>The vet402 package</p>
              <MonoCode code={CONNECT_KEYLESS_SDK} label="TypeScript check without a key" />
            </li>
          </ol>
          {keylessUtcCap ? <p className={styles.intro}>{keylessUtcCap}</p> : null}
          <p className={styles.intro}>{CONNECT_CHECK_SHAPE_NOTE}</p>
          <h3 id="connect-fields" className={styles.sectionHeading}>
            Fields each entry returns
          </h3>
          <p className={styles.intro}>
            curl and MCP <code className={styles.inlineCode}>check_x402_seller</code> return the seller record from{" "}
            <code className={styles.inlineCode}>GET /api/v1/check</code>. curl can add{" "}
            <code className={styles.inlineCode}>receipt</code> when response signing is configured. The{" "}
            <code className={styles.inlineCode}>vet402</code> package <code className={styles.inlineCode}>check()</code>{" "}
            calls resolve and then the resource decision, and returns a smaller object.
          </p>
          <div className={styles.tableWrap}>
            <table className={styles.fieldTable}>
              <caption className={styles.tableCaption}>Return fields for one seller check</caption>
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">curl</th>
                  <th scope="col">MCP</th>
                  <th scope="col">package check()</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">recommendation</th>
                  <td>recommendation</td>
                  <td>recommendation</td>
                  <td>recommendation</td>
                </tr>
                <tr>
                  <th scope="row">reason codes</th>
                  <td>reason_codes</td>
                  <td>reason_codes</td>
                  <td>reasonCodes</td>
                </tr>
                <tr>
                  <th scope="row">verified terms</th>
                  <td>verified_terms</td>
                  <td>verified_terms</td>
                  <td>verifiedTerms</td>
                </tr>
                <tr>
                  <th scope="row">delivery</th>
                  <td>delivery</td>
                  <td>delivery</td>
                  <td>not returned</td>
                </tr>
                <tr>
                  <th scope="row">evidence age</th>
                  <td>evidence_age</td>
                  <td>evidence_age</td>
                  <td>not returned</td>
                </tr>
                <tr>
                  <th scope="row">record link</th>
                  <td>record_url</td>
                  <td>record_url</td>
                  <td>evidenceUrl</td>
                </tr>
                <tr>
                  <th scope="row">resource id</th>
                  <td>not returned</td>
                  <td>not returned</td>
                  <td>resourceId</td>
                </tr>
                <tr>
                  <th scope="row">when this read happened</th>
                  <td>as_of</td>
                  <td>as_of</td>
                  <td>retrievedAt</td>
                </tr>
                <tr>
                  <th scope="row">freshness of L0, L1, and L2</th>
                  <td>freshness</td>
                  <td>freshness</td>
                  <td>not returned</td>
                </tr>
                <tr>
                  <th scope="row">when the decision was scored</th>
                  <td>not returned</td>
                  <td>not returned</td>
                  <td>scoredAt</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className={styles.stack} aria-labelledby="connect-mcp-heading">
          <h2 id="connect-mcp-heading" className={styles.stackHeading}>
            {CONNECT_MCP.stack}
          </h2>
          <p className={styles.intro}>{CONNECT_MCP.intro}</p>
          <MonoCode code={CONNECT_MCP.code} label="MCP config without a key" />
          <PromptCopyButton prompt={MCP_FIRST_PROMPTS[0]!.prompt} label="Copy first chat prompt" />
        </section>

        <TryInChatConnect />

        <section className={styles.stack} aria-labelledby="connect-key-heading">
          <h2 id="connect-key-heading" className={styles.stackHeading}>
            When you need a key
          </h2>
          <p className={styles.intro}>
            A valid API key spends the monthly cap on the calls below. Seller checks with GET /api/v1/check or the
            home paste field need no key. Credit-back and the plan caps are on{" "}
            <Link href="/pricing#pricing-quota" className={styles.link}>
              the pricing quota
            </Link>
            .
          </p>
          <ul className={styles.callList}>
            <li>
              Keyed <code>GET /api/v1/resources/{"{resourceId}"}/decision</code> spends one unit. On the Free plan, the first{" "}
              {KEYLESS_DAILY_CHECK_LIMIT_LABEL} decision calls per account each UTC day are free.
            </li>
            <li>
              Keyed <code>GET /api/v1/decision</code> spends one unit and shares those free calls. A response that is
              not a verdict is credited back.
            </li>
            <li>
              <code>POST /api/v1/webhooks</code> spends one unit when creating an endpoint. Listing webhooks does not
              spend a unit.
            </li>
            <li>
              <code>POST /api/v1/watchlist</code> spends one unit when adding a target. Listing the watchlist does not
              spend a unit.
            </li>
            <li>
              <code>GET /api/v1/agents/{"{agentId}"}/history</code> spends one unit on Pro or Scale. Free receives 403
              before a unit is spent.
            </li>
            <li>
              <code>GET /api/v1/payees/{"{address}"}/verdict-fast</code>
            </li>
            <li>
              <code>GET /api/v1/payees/{"{address}"}/history-flags</code>
            </li>
            <li>
              <code>GET /api/v1/graph/payto/{"{address}"}</code>
            </li>
            <li>
              <code>GET</code>, <code>POST</code>, and <code>DELETE /api/v1/observatory/watch</code> each spend one
              unit.
            </li>
            <li>
              <code>POST /api/v1/payments/x402</code> spends one unit.
            </li>
            <li>
              <code>POST /api/v1/events/{"{trustEventId}"}/outcome</code> spends one unit.
            </li>
            <li>
              <code>POST /api/v1/check/batch</code> spends one unit for each URL the body accepts.
            </li>
            <li>
              Retired <code>GET</code> score routes for an agent, a wallet, and a payee still spend one unit.{" "}
              <code>POST /api/v1/scores/batch</code> spends one unit for each target.
            </li>
            <li>HEAD on a GET in this list calls that GET and spends the same units.</li>
          </ul>
          <p className={styles.intro}>
            <Link href={CONNECT_SIGNUP_HREF} className={styles.link}>
              Get API key
            </Link>
          </p>
        </section>

        <section className={styles.keyless} id={CONNECT_CELO_ID} aria-labelledby="connect-celo-heading">
          <h2 id="connect-celo-heading" className={styles.sectionHeading}>
            {CONNECT_CELO_HEADING}
          </h2>
          <ol className={styles.steps}>
            <li>
              <span className={styles.mark}>1.</span> {CONNECT_CELO_STEPS[0]}
            </li>
          </ol>
          <MonoCode code={CONNECT_CELO_INSTALL} label="Install the SDK and the x402 client" />
          <ol className={styles.steps} start={2}>
            <li>
              <span className={styles.mark}>2.</span> {CONNECT_CELO_STEPS[1]}
            </li>
          </ol>
          <MonoCode code={CONNECT_CELO_CODE} label="TypeScript: check a Celo payment before signing" />
          <p className={styles.intro}>{CONNECT_CELO_STOPS}</p>
          <p className={styles.intro}>{CONNECT_CELO_PASSES}</p>
          <ol className={styles.steps} start={3}>
            <li>
              <span className={styles.mark}>3.</span> {CONNECT_CELO_STEPS[2]}{" "}
              <Link href={CONNECT_SIGNUP_HREF} className={styles.link}>
                Get API key
              </Link>
              . {CONNECT_CELO_MONTHLY} {CONNECT_CELO_KEY_NOTE}
            </li>
          </ol>
          {celoExample ? (
            <MonoCode code={connectCeloDecisionCurl(celoExample)} label="curl a Celo seller decision" />
          ) : null}
          <p className={styles.intro}>{CONNECT_CELO_VERDICTS}</p>
          <h3 className={styles.sectionHeading}>{CONNECT_CELO_KEYED_HEADING}</h3>
          <ol className={styles.steps}>
            <li>
              <span className={styles.mark}>1.</span>{" "}
              <Link href={CONNECT_SIGNUP_HREF} className={styles.link}>
                {CONNECT_CELO_KEYED_STEPS[0]}
              </Link>
              .
            </li>
            <li>
              <span className={styles.mark}>2.</span> {CONNECT_CELO_KEYED_STEPS[1]}
            </li>
            <li>
              <span className={styles.mark}>3.</span> {CONNECT_CELO_KEYED_STEPS[2]}
            </li>
          </ol>
          <MonoCode code={CONNECT_CELO_CODE_KEYED} label="TypeScript: hook line with a server API key" />
          <p className={styles.intro}>
            {CONNECT_CELO_KEYED_FACTS}{" "}
            <Link href="/usage/monthly" className={styles.link}>
              See the monthly totals
            </Link>
            .
          </p>
          {paidChangeNotifyEnabled() ? (
            <p className={styles.intro}>
              {CONNECT_CELO_WATCH}{" "}
              <Link href="/watch" className={styles.link}>
                How to watch a seller
              </Link>
              .
            </p>
          ) : null}
        </section>

        <ConnectChooser choices={CONNECT_CHOICES} signupHref={CONNECT_SIGNUP_HREF} />

        <section className={styles.stack} id="connect-own-key" aria-labelledby="connect-own-key-heading">
          <h2 id="connect-own-key-heading" className={styles.stackHeading}>
            {CONNECT_OWN_KEY.stack}
          </h2>
          <p className={styles.intro}>{CONNECT_OWN_KEY.intro}</p>
          <MonoCode code={CONNECT_OWN_KEY.code} label="Local MCP config with your own key" />
        </section>

        <p className={styles.foot}>
          Full reference:{" "}
          <Link href="/docs/api" className={styles.link}>
            API
          </Link>{" "}
          and{" "}
          <Link href="/docs/mcp" className={styles.link}>
            hosted MCP
          </Link>
          .
        </p>
      </article>
    </main>
  );
}