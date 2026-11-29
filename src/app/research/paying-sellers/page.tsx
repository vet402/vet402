import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { pageMetadata } from "@/lib/seo";
import { INTAKE_MAX_CHARS, INTAKE_PATH, INTAKE_QUESTIONS, researchIntakeEnabled } from "@/lib/research/intake";
import { buttonClass } from "@/components/ui/Button";
import { submitIntake } from "./actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: "How do you decide whether to pay a seller?",
  description: "Ten questions for people who build agents or payment tools. Anonymous written answers.",
  path: INTAKE_PATH,
  noindex: true,
});

const STATUS_TEXT: Record<string, string> = {
  sent: "Thank you. Your answers were recorded without your name, email or address.",
  empty: "Nothing was recorded. Answer at least one question.",
  too_long: `Nothing was recorded. Each answer can be up to ${INTAKE_MAX_CHARS} characters.`,
  rate_limited: "Nothing was recorded. Too many submissions from this network in a minute. Try again shortly.",
  unavailable: "Nothing was recorded. The form is not available right now. Try again later.",
};

export default async function ResearchIntakePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  if (!researchIntakeEnabled()) notFound();
  const { status } = await searchParams;
  const message = status ? STATUS_TEXT[status] : undefined;

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <h1 className="page-title mt-8">How do you decide whether to pay a seller?</h1>
        <p className="doc-p">
          vet402 is asking about ten people who build agents or payment tools how they decide whether to pay an
          x402 or MPP seller. Answer any of the questions below, in a few words or a few lines. Skip the rest.
        </p>
        <p className="doc-p">
          Answers are stored without a name, email, IP address or account. Please do not write your name or your
          company&apos;s name in them. The anonymous summary will be published on this page, so anyone who answers can read it here.
          Nothing here is for sale.
        </p>
        {message ? (
          <p className="doc-note" role="status">
            {message}
          </p>
        ) : null}
        <form action={submitIntake} className="mt-6 flex flex-col gap-5">
          {INTAKE_QUESTIONS.map((q, i) => (
            <label key={q.id} className="flex flex-col gap-2">
              <span className="doc-p">
                {i === 0 ? "" : `${i}. `}
                {q.label}
              </span>
              <textarea name={q.id} rows={3} maxLength={INTAKE_MAX_CHARS} className="dash-input w-full" />
            </label>
          ))}
          <label className="flex items-center gap-2">
            <input type="checkbox" name="quote_ok" value="yes" />
            <span className="doc-p">vet402 may quote one sentence from my answers without any name.</span>
          </label>
          <div aria-hidden="true" style={{ position: "absolute", left: "-10000px" }}>
            <label>
              Leave this empty
              <input type="text" name="website" tabIndex={-1} autoComplete="off" />
            </label>
          </div>
          <button type="submit" className={buttonClass({ className: "self-start" })}>
            Send answers
          </button>
        </form>
      </article>
    </main>
  );
}
