"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { buttonClass } from "@/components/ui/Button";
import {
  SELLER_SETUP_ALL_DONE,
  SELLER_SETUP_PART_LABEL,
  SELLER_SETUP_STATE_LABEL,
  SELLER_SETUP_UNREADABLE_ANSWER,
  stepCopy,
} from "@/lib/seller-setup/copy";
import { sendSellerSetup, type SellerSetupSuccess, type SetupAnswer } from "@/lib/seller-setup/parse-response";
import { createSetupRequests, type SetupView } from "@/lib/seller-setup/request-guard";
import type { Step } from "@/lib/seller-setup/plan";

const METHODS = ["GET", "POST"] as const;

const inputClass =
  "mt-1 w-full border border-brand-deep bg-white px-3 py-3 text-base text-brand-deep focus:outline-none focus:ring-2 focus:ring-brand-deep";

const selectClass = `${inputClass} min-h-11`;

function TextOnly({ value }: { value: string }) {
  return <span className="break-all font-mono text-sm">{value}</span>;
}

function nextOf(success: SellerSetupSuccess): { text: string; href: string | null } {
  const { next, steps } = success;
  if ("done" in next) return { text: SELLER_SETUP_ALL_DONE, href: null };
  const step = steps.find((s) => s.part === next.part);
  if (!step) return { text: SELLER_SETUP_UNREADABLE_ANSWER, href: null };
  const copy = stepCopy(step);
  return { text: `${SELLER_SETUP_PART_LABEL[step.part]}: ${copy.action ?? copy.status}`, href: copy.href };
}

function Guide({ href }: { href: string | null }) {
  return href ? (
    <Link href={href} className="inline-flex min-h-11 items-center underline">
      Open the guide
    </Link>
  ) : null;
}

export function SellerSetupResultView({ answer }: { answer: SetupAnswer }) {
  const success = "success" in answer ? answer.success : null;
  const next = success ? nextOf(success) : null;
  return (
    <div className="space-y-4">
      <p className="text-sm text-brand-deep">
        Answer for <TextOnly value={answer.method} /> <TextOnly value={answer.url} />
      </p>
      {"error" in answer ? <p className="text-sm font-semibold text-brand-deep">{answer.error}</p> : null}
      {success && next ? (
        <>
          <div className="border border-brand-deep bg-brand-deep/5 px-4 py-4">
            <h2 className="text-lg font-semibold text-brand-deep">Next to do</h2>
            <p className="doc-p mt-2 text-base text-brand-deep">{next.text}</p>
            <Guide href={next.href} />
            <p className="mt-3 text-sm text-brand-deep">
              Read at: <time dateTime={success.read_at}>{success.read_at}</time>
            </p>
          </div>
          <SetupStepsTable steps={success.steps} />
        </>
      ) : null}
    </div>
  );
}

function SetupStepsTable({ steps }: { steps: Step[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[20rem] border-collapse text-left text-sm text-brand-deep">
        <thead>
          <tr className="border-b border-brand-deep">
            <th scope="col" className="py-2 pr-3 font-semibold">
              Part
            </th>
            <th scope="col" className="py-2 pr-3 font-semibold">
              State
            </th>
            <th scope="col" className="py-2 font-semibold">
              Detail
            </th>
          </tr>
        </thead>
        <tbody>
          {steps.map((step) => (
            <SetupStepRow key={step.part} step={step} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SetupStepRow({ step }: { step: Step }) {
  const copy = stepCopy(step);
  const showAction = (step.state === "todo" || step.state === "unread") && copy.action;
  return (
    <tr className="border-b border-brand-deep/40 align-top">
      <td className="py-2 pr-3">{SELLER_SETUP_PART_LABEL[step.part]}</td>
      <td className="py-2 pr-3">{SELLER_SETUP_STATE_LABEL[step.state]}</td>
      <td className="py-2">
        <p>{copy.status}</p>
        {showAction ? <p className="mt-1">{copy.action}</p> : null}
        {showAction ? <Guide href={copy.href} /> : null}
      </td>
    </tr>
  );
}

export function SellerSetupFlow({ initialUrl }: { initialUrl: string }) {
  const [apiUrl, setApiUrl] = useState(initialUrl);
  const [method, setMethod] = useState<(typeof METHODS)[number]>("GET");
  const [skipReceipts, setSkipReceipts] = useState(false);
  const [skipInvoices, setSkipInvoices] = useState(false);
  const [{ busy, answer }, setView] = useState<SetupView>({ busy: false, answer: null });
  const [requests] = useState(() => createSetupRequests(sendSellerSetup, setView));

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void requests.submit({
      url: apiUrl.trim(),
      method,
      skip: [...(skipReceipts ? (["receipts"] as const) : []), ...(skipInvoices ? (["invoices"] as const) : [])],
    });
  };

  return (
    <form className="mt-8 max-w-3xl space-y-4" onSubmit={onSubmit} onChange={() => requests.edited()}>
      <label className="block text-sm text-brand-deep">
        API URL
        <input
          className={inputClass}
          name="api-url"
          type="url"
          required
          inputMode="url"
          value={apiUrl}
          onChange={(e) => setApiUrl(e.target.value)}
          autoComplete="url"
          spellCheck={false}
        />
      </label>
      <label className="block text-sm text-brand-deep">
        Method
        <select className={selectClass} value={method} onChange={(e) => setMethod(e.target.value as (typeof METHODS)[number])}>
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="space-y-2 text-sm text-brand-deep">
        <legend className="font-semibold">Parts to skip</legend>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={skipReceipts} onChange={(e) => setSkipReceipts(e.target.checked)} />
          My shop does not issue signed receipts
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={skipInvoices} onChange={(e) => setSkipInvoices(e.target.checked)} />
          My shop does not use an invoice page
        </label>
      </fieldset>
      <button
        type="submit"
        className={buttonClass({ className: "min-h-11 min-w-11" })}
        disabled={busy || apiUrl.trim() === ""}
      >
        {busy ? "Reading setup…" : "Read setup"}
      </button>
      <div className="mt-6" aria-live="polite">
        {answer ? <SellerSetupResultView answer={answer} /> : null}
      </div>
    </form>
  );
}
