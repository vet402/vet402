"use client";

import Link from "next/link";
import { useState } from "react";
import { clearDashboardAuthenticated, dashboardFetch } from "@/lib/dashboard/client";
import { dashboardErrorMessage } from "@/lib/dashboard/errors";
import { ACCOUNT_DELETE_CONFIRM_PHRASE } from "@/lib/dashboard/account-deletion-phrase";

/**
 * アカウントを自分で消す（2026-12-08）。DELETE /api/dashboard/account。
 * 何が消え何が残るかの文は src/lib/db/account-deletion.ts とプライバシーポリシーの Retention に合わせる。
 */
export function DeleteAccountSection() {
  const [apiKey, setApiKey] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const ready = apiKey.trim().length > 0 && confirmText.trim().toLowerCase() === ACCOUNT_DELETE_CONFIRM_PHRASE;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await dashboardFetch("/api/dashboard/account", {
        method: "DELETE",
        body: JSON.stringify({ apiKey: apiKey.trim(), confirm: confirmText }),
      });
      clearDashboardAuthenticated();
      setApiKey("");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "request_failed");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <section aria-labelledby="delete-account-heading" className="dash-card space-y-2">
        <h3 id="delete-account-heading" className="font-medium text-zinc-900">
          Account deleted
        </h3>
        <p className="text-[0.84375rem] text-zinc-700" role="status">
          Your API keys and account email were deleted, and you are signed out. You can sign up again
          with the same email at any time.
        </p>
        <Link className="doc-link text-[0.84375rem]" href="/">
          Back to vet402
        </Link>
      </section>
    );
  }

  return (
    <section aria-labelledby="delete-account-heading" className="dash-card space-y-3">
      <h3 id="delete-account-heading" className="font-medium text-zinc-900">
        Delete account
      </h3>
      <div className="space-y-2 text-[0.84375rem] text-zinc-700">
        <p>
          This deletes every API key on this account and your account email right away. It cannot be
          undone.
        </p>
        <p className="font-medium text-zinc-900">Deleted</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>Your account email and all API keys, including revoked ones</li>
          <li>Your webhooks, watchlist, payee watchers and your own allow/block lists</li>
          <li>Dashboard sign-ins and the record that a key reminder was sent</li>
        </ul>
        <p className="font-medium text-zinc-900">Kept</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Daily decision counts, under a new random id that is not linked to you (see the{" "}
            <a className="doc-link" href="/legal/privacy#retention">
              Privacy Policy
            </a>
            )
          </li>
          <li>The billing count of API calls, kept as a billing record</li>
          <li>Query logs, no longer linked to a key, until they expire on the usual schedule</li>
          <li>Public records: seller checks, purchases and the ledger vet402 publishes</li>
          <li>
            On-chain payments you reported to <code>/api/v1/payments/x402</code>. They are public
            blockchain data and feed seller scores
          </li>
          <li>Record notifications, waitlist entries and disputes, which are tied to an email, not to this account. Email support to remove them</li>
        </ul>
        <p>
          Accounts with a paid plan, a Stripe subscription or a prepaid pack cannot be deleted here.
          Email support and vet402 will close it by hand.
        </p>
      </div>

      {error && (
        <p role="alert" aria-live="assertive" className="dash-alert dash-alert-error">
          {dashboardErrorMessage(error)}
        </p>
      )}

      <form onSubmit={submit} className="space-y-3">
        <label className="block text-[0.84375rem] text-zinc-800">
          Paste one of your API keys to prove it is your account
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            className="mt-1 block min-h-11 w-full rounded border border-zinc-500 px-3 font-mono text-xs"
          />
        </label>
        <label className="block text-[0.84375rem] text-zinc-800">
          Type <code>{ACCOUNT_DELETE_CONFIRM_PHRASE}</code> to confirm
          <input
            type="text"
            autoComplete="off"
            value={confirmText}
            onChange={(event) => setConfirmText(event.target.value)}
            className="mt-1 block min-h-11 w-full rounded border border-zinc-500 px-3 text-[0.84375rem]"
          />
        </label>
        <button
          type="submit"
          disabled={!ready || busy}
          className="min-h-11 rounded border border-red-300 px-4 text-[0.84375rem] font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? "Deleting..." : "Delete account"}
        </button>
      </form>
    </section>
  );
}
