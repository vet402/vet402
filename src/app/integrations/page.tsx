import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import OutboundAnchor from "@/components/site/OutboundAnchor";
import {
  NAMED_USERS,
  NAMED_USER_SECTIONS,
  NAMED_USERS_COPY,
  NAMED_USERS_READ_ON,
  type NamedUser,
} from "@/lib/integrations/named-users";

/**
 * /integrations: vet402 を使った名前のある人・組織（2026-12-07）。
 *
 * グラント申請から URL で指すための頁。行は src/lib/integrations/named-users.ts にあり、
 * この頁はそれを描くだけ。載せる基準と禁止の文体は tests/named-users.test.ts が見る。
 */

export const metadata: Metadata = pageMetadata({
  title: NAMED_USERS_COPY.title,
  description: NAMED_USERS_COPY.description,
  path: "/integrations",
});

function Row({ user }: { user: NamedUser }) {
  return (
    <li className="border-t border-hair py-5">
      <p className="text-brand-deep">
        <strong>{user.name}</strong>
        <span className="text-brand-lift">
          {" · "}
          {user.githubAccount ? (
            <OutboundAnchor href={`https://github.com/${user.account}`} className="underline">
              {user.account}
            </OutboundAnchor>
          ) : (
            user.account
          )}
          {" · "}
          {user.date}
        </span>
      </p>
      <p className="mt-2 max-w-[62ch] text-brand">{user.use}</p>
      <blockquote className="mt-2 max-w-[62ch] border-l-2 border-hair pl-3 text-brand-deep">
        &ldquo;{user.quote}&rdquo;
      </blockquote>
      <p className="mt-2 text-[0.84375rem] text-brand-lift">
        <OutboundAnchor href={user.url} className="break-all underline hover:text-brand-deep">
          {user.url}
        </OutboundAnchor>
      </p>
    </li>
  );
}

export default async function IntegrationsPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: NAMED_USERS_COPY.title, path: "/integrations" },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <div className="page-meta">
          <div className="page-meta-col">
            <span>Register: named users</span>
            <span>
              Entries: <span className="text-signal">{NAMED_USERS.length}</span>
            </span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>Links read on {NAMED_USERS_READ_ON}</span>
            <span>
              <Link href="/impact" className="underline">
                Impact ledger
              </Link>
            </span>
          </div>
        </div>

        <h1 className="page-title mt-8">{NAMED_USERS_COPY.title}</h1>

        <div className="mt-8 flex flex-col gap-1 sm:flex-row sm:gap-0">
          <p className="shrink-0 text-brand-deep sm:w-[10ch]">Criteria</p>
          <p className="min-w-0 max-w-[62ch] text-brand">{NAMED_USERS_COPY.criteria}</p>
        </div>

        {NAMED_USER_SECTIONS.map((section, i) => {
          const rows = NAMED_USERS.filter((u) => u.kind === section.kind);
          return (
            <section key={section.kind} aria-labelledby={`named-${section.kind}`}>
              <h2 className="sec-head" id={`named-${section.kind}`}>
                <span className="sec-no">{i + 1}.</span>
                <span>{section.title}</span>
              </h2>
              <p className="doc-p">{section.lead}</p>
              <ul className="mt-4">
                {rows.map((user) => (
                  <Row key={user.url} user={user} />
                ))}
              </ul>
            </section>
          );
        })}

        <p className="doc-p mt-10 border-t border-hair pt-5 text-brand-lift">
          <OutboundAnchor href={NAMED_USERS_COPY.removalUrl} className="underline hover:text-brand-deep">
            {NAMED_USERS_COPY.removal}
          </OutboundAnchor>
        </p>
      </article>
    </main>
  );
}
