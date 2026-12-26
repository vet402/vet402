"use client";

import { useState } from "react";
import { WAITLIST_ASK_AGAIN, WAITLIST_ONE_PER_ADDRESS } from "@/lib/waitlist/copy";
import type { WaitlistInterest } from "@/lib/waitlist/input";
import { cleanUtmSource } from "@/lib/waitlist/utm";
import { track } from "@/lib/analytics";
import { waitlistFailureKind } from "@/lib/site/event-sources";

/** utm_source from the page URL, kept only when it is a plain tag. The route checks it again. */
function pageUtmSource(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return cleanUtmSource(new URLSearchParams(window.location.search).get("utm_source"));
  } catch {
    return null;
  }
}

/** Reservation form. Saves a row. Sends no mail and takes no payment. */
export default function ReservationForm({
  interest,
  initialHost = "",
}: {
  interest: Extract<WaitlistInterest, "seller_plan" | "risk_data" | "seller_retest" | "seller_watch">;
  initialHost?: string;
}) {
  const [email, setEmail] = useState("");
  const [host, setHost] = useState(initialHost);
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">("idle");

  async function submit() {
    setState("sending");
    const utmSource = pageUtmSource();
    try {
      const res = await fetch("/api/v1/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email,
          interest,
          host: host.trim(),
          note,
          ...(utmSource ? { utm_source: utmSource } : {}),
        }),
      });
      setState(res.ok ? "done" : "error");
      // 2026-12-08: count whether the form was recorded. Only the form kind and a failure class are sent.
      if (res.ok) track("waitlist_submit_ok", { r: interest });
      else track("waitlist_submit_failed", { r: `${interest}.${waitlistFailureKind(res.status)}` });
    } catch {
      setState("error");
      track("waitlist_submit_failed", { r: `${interest}.${waitlistFailureKind(null)}` });
    }
  }

  // 2026-12-04: a free re-measure needs the listing host. vet402 buys from it again and the record shows the result.
  const retest = interest === "seller_retest";
  const watch = interest === "seller_watch";
  const plan = interest === "seller_plan";
  const needsHost = retest || watch;
  if (state === "done") {
    return (
      <p className="mt-6 max-w-[62ch] font-semibold text-brand-deep" aria-live="polite">
        {retest
          ? `Received. ${WAITLIST_ONE_PER_ADDRESS} ${WAITLIST_ASK_AGAIN} vet402 reads each request it keeps and, when it can pay the listing, buys from it again and adds the result to its public record. No mail is sent and nothing is charged.`
          : watch
            ? `Received. ${WAITLIST_ONE_PER_ADDRESS} Seller alerts do not exist yet. If vet402 builds them, it writes to this address once. Nothing is charged.`
            : plan
              ? "Received. This form does not charge a card and does not send mail. The steps for this host stay on this page."
              : "Received. vet402 does not send mail from this list and does not take payment here."}
      </p>
    );
  }

  return (
    <div className="mt-6 flex max-w-[62ch] flex-col gap-3">
      <label className="block text-[0.8125rem]">
        <span className="doc-caption block">Email</span>
        <input
          type="email"
          className="doc-input mt-1 w-full"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
        />
      </label>
      <label className="block text-[0.8125rem]">
        <span className="doc-caption block">{needsHost ? "Seller host" : "Listing host (optional)"}</span>
        <input
          type="text"
          className="doc-input mt-1 w-full"
          value={host}
          onChange={(e) => setHost(e.target.value)}
          maxLength={253}
          spellCheck={false}
        />
      </label>
      <label className="block text-[0.8125rem]">
        <span className="doc-caption block">Note (optional)</span>
        <input
          type="text"
          className="doc-input mt-1 w-full"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
        />
      </label>
      <button
        type="button"
        onClick={submit}
        disabled={state === "sending" || email.length === 0 || (needsHost && host.trim().length === 0)}
        className="doc-input w-fit cursor-pointer font-semibold disabled:cursor-wait disabled:opacity-60"
      >
        {state === "sending" ? "Recording…" : retest ? "Ask for a re-measure" : watch ? "Tell me when alerts exist" : "Record interest"}
      </button>
      {state === "error" && (
        <p className="text-[0.8125rem] font-semibold text-brand-deep" aria-live="polite">
          Could not record that. Check the email and the host, then retry.
        </p>
      )}
    </div>
  );
}
