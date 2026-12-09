import type { AeoFaqItem } from "@/lib/x402/aeo-faqs";

type Props = {
  faq: readonly AeoFaqItem[];
  sectionNo: number;
};

/** FAQ questions rendered in body text for FAQPage parity (Google). */
export function AeoFaqBlock({ faq, sectionNo }: Props) {
  return (
    <>
      <h2 className="sec-head">
        <span className="sec-no">{sectionNo}.</span>
        <span>Questions</span>
      </h2>
      {/* 2026-12-09: questions are folded so the FAQ no longer repeats the page body at full length.
          The answer stays in the HTML (FAQPage parity), it is only closed. */}
      <div className="mt-2 divide-y divide-hair border-y border-hair">
        {faq.map((f) => (
          <details key={f.question} className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-baseline gap-3 py-3 [&::-webkit-details-marker]:hidden">
              <h3 className="doc-p !mt-0 flex-1 font-semibold">{f.question}</h3>
              <span aria-hidden="true" className="font-mono group-open:hidden">
                +
              </span>
              <span aria-hidden="true" className="hidden font-mono group-open:inline">
                −
              </span>
            </summary>
            <p className="doc-p !mt-0 pb-4">{f.answer}</p>
          </details>
        ))}
      </div>
    </>
  );
}