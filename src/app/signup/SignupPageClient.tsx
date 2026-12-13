"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { markDashboardAuthenticated } from "@/lib/dashboard/client";
import { dashboardErrorMessage } from "@/lib/dashboard/errors";
import { track } from "@/lib/analytics";
import { signupAction, type SignupState } from "./actions";
import { buttonClass } from "@/components/ui/Button";
import CodeBlock from "@/components/docs/CodeBlock";
import { SITE_URL } from "@/lib/site-url";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { keylessDecisionPerMinute } from "@/lib/api/keyless-limits";

const FREE_MONTHLY_SCORE_LOOKUPS = BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US");

// 2026-08-06 growth: failure-reason allowlist for the signup_failed event.
// PII guard — analytics props must never carry user input (email/name/invite
// code). The API's error codes are all fixed snake_case constants (measured
// in src/lib/dashboard/signup-core.ts), and anything unrecognized maps to "other".
const KNOWN_SIGNUP_FAILURE_REASONS = new Set([
  "invalid_origin",
  "rate_limit_exceeded",
  "invalid_request",
  "invalid_invite_code",
  "email_already_registered",
  "database_unavailable",
  "signup_failed",
  "please_accept_the_terms_and_privacy_policy",
]);

function signupFailureReason(code: unknown): string {
  return typeof code === "string" && KNOWN_SIGNUP_FAILURE_REASONS.has(code)
    ? code
    : "other";
}

const INITIAL_STATE: SignupState = { status: "idle" };

/**
 * 制約検証に落ちた入力欄を、その欄の言葉で説明する（2026-08-13 全盲ペルソナ監査 R2）。
 *
 * ブラウザ既定の validationMessage（"このチェックボックスをオンにしてください"）でも
 * 内容は正しいが、ネイティブの吹き出しは (1) 数秒で消える (2) 次のキー入力で消える
 * (3) 読み上げの実装がブラウザごとに割れている、の3点で当てにできない。
 * 同じ内容を role="alert" の中へ自前で出し、フォーカスをその欄へ落とす。
 */
function invalidFieldMessage(field: HTMLInputElement): string {
  if (field.name === "acceptedTerms") {
    return "You need to agree to the Terms of Service and the Privacy Policy before an account can be created. The checkbox is now focused: press Space to tick it.";
  }
  if (field.name === "email") {
    return field.validity.valueMissing
      ? "Enter the email address the API key should be tied to. The email field is now focused."
      : "That is not an email address vet402 can send to: it needs an @ and a domain, like you@example.com. The email field is now focused.";
  }
  if (field.name === "inviteCode") {
    return "Enter the invite code you were given. The invite code field is now focused.";
  }
  // 将来ここに欄が増えた時に無言にならないための受け皿。ブラウザの文面をそのまま出す。
  return field.validationMessage || "Something in this form is not filled in correctly.";
}

const SAMPLE_WALLET = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";

type SignupPageClientProps = {
  keylessDailySuccessFragment: string | null;
  keylessDailyNote?: ReactNode;
  /** 日の上限の get_key_url の ?ref=（2026-12-13）。隠し欄で Server Action へ送る。数えるだけ。 */
  limitRef?: string;
};

export default function SignupPageClient({ keylessDailySuccessFragment, keylessDailyNote, limitRef }: SignupPageClientProps) {
  const [inviteCode, setInviteCode] = useState("");
  const [inviteRequired, setInviteRequired] = useState(false);
  // 2026-08-06 (L5 legal review): explicit clickwrap consent — an unticked-by-
  // default checkbox that blocks submission is the form courts uphold. The
  // `required` attribute gates the native (no-JS) submit and the Server Action
  // re-checks server-side.
  //
  // 2026-08-13 全盲ペルソナ監査 R2【離脱級】: この state は以前 submit ボタンの
  // `disabled` を駆動していた。disabled なボタンはフォーカス不能で AX ツリーにも
  // 出ないので、**この製品で唯一お金に繋がる段が、スクリーンリーダ利用者の世界
  // からは存在しないページ**になっていた。しかも HTML の暗黙送信は既定ボタンが
  // disabled だと何もしないので、email 欄で Enter を押しても無反応（遷移も
  // エラーも通知も無し）という完全な行き止まりだった。
  // いまはボタンを常に有効に保ち、同意が無いまま送信された時に role="alert" で
  // 理由を告げてチェックボックスへフォーカスを移す（下の handleInvalid）。
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  // クライアント側の検証エラー。nonce は同じ文面を2回目に出す時にも role="alert"
  // を鳴らすため（同一テキストのまま残った要素は再読み上げされない）。
  const [formError, setFormError] = useState<{ text: string; nonce: number } | null>(null);
  const errorNonce = useRef(0);
  // 1回の検証パスで複数の欄が invalid になる（email 未入力 かつ 同意なし 等）。
  // 報告するのは DOM 順で最初の1件だけにする。
  const reportingInvalid = useRef(false);

  function handleInvalid(event: React.FormEvent<HTMLInputElement>) {
    // ネイティブの吹き出しを止めて、こちらの role="alert" に一本化する。
    event.preventDefault();
    if (reportingInvalid.current) return;
    reportingInvalid.current = true;
    queueMicrotask(() => {
      reportingInvalid.current = false;
    });
    const field = event.currentTarget;
    errorNonce.current += 1;
    setFormError({ text: invalidFieldMessage(field), nonce: errorNonce.current });
    field.focus();
  }

  // 2026-08-06 (UX audit item 7): the form is now driven by a Server Action via
  // useActionState. Without JS the browser POSTs to the action natively and the
  // returned key renders server-side; with JS this enhances in place. This
  // replaced the fetch()-only handler that dead-ended when JS was disabled.
  const [state, formAction, pending] = useActionState(signupAction, INITIAL_STATE);
  const apiKey = state.status === "success" ? state.apiKey ?? null : null;

  useEffect(() => {
    fetch("/api/signup")
      .then((res) => res.json())
      .then((data) => setInviteRequired(Boolean(data.inviteRequired)))
      .catch(() => {});
  }, []);

  // 2026-08-06 growth: signup_view completes the form funnel. Mount-once.
  useEffect(() => {
    track("signup_view");
  }, []);

  // Fire the completion/failure analytics off the action result, once per
  // transition. (The JS path previously fired these inline in the fetch
  // handler; with useActionState the result arrives as state, so we react to
  // it here. No-JS users never run this — analytics needs JS by nature.)
  const reportedFor = useRef<SignupState | null>(null);
  useEffect(() => {
    if (state.status === "idle" || reportedFor.current === state) return;
    reportedFor.current = state;
    if (state.status === "success") {
      markDashboardAuthenticated();
      track("signup_completed");
    } else if (state.status === "error") {
      track("signup_failed", { reason: signupFailureReason(state.error) });
    }
  }, [state]);

  if (apiKey) {
    const base =
      typeof window !== "undefined"
        ? `${window.location.origin}/api/v1`
        : `${SITE_URL}/api/v1`;
    const curlExample = `curl -H "Authorization: Bearer ${apiKey}" \\
  "${base}/resources/baad6a17bfaf57b11c0c1d8cfb0b38d3d01f09736b7d8af2f92f0313ddef8bdb/decision?role=payer"`;

    return (
      <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
        <article className="sheet">
          <div className="page-meta">
            <div className="page-meta-col">
              <span>Access granted</span>
              <span>
                {/* この頁のシアン1点。1回しか出ないという事実。 */}
                Secret: <span className="text-signal">shown once</span>
              </span>
            </div>
            <div className="page-meta-col">
              <span>vet402</span>
              <span>Signed in</span>
            </div>
          </div>

          <h1 className="page-title mt-8">Your API key</h1>
          <p className="doc-p mt-8">
            Copy this key now. <strong>It will not be shown again.</strong> You are signed in to the
            dashboard.
          </p>
          <code className="mt-4 block break-all border border-dashed border-brand-lift bg-paper px-4 py-3 text-[0.8125rem] text-brand-deep">
            {apiKey}
          </code>

          <h2 className="sec-head">
            <span className="sec-no">1.</span>
            <span>Read a resource decision</span>
          </h2>
          <p className="doc-p">
            This call reads the decision for https://api.exa.ai/search. Run it now to confirm the key
            works. While keyless reads are on, the same path answers up to{" "}
            {keylessDecisionPerMinute()} calls a minute per IP without a key
            {keylessDailySuccessFragment ? `. ${keylessDailySuccessFragment}` : ""}. With this key it draws on your monthly quota of{" "}
            {FREE_MONTHLY_SCORE_LOOKUPS} lookups instead. A payee score is a separate call and needs
            this key.
          </p>
          {/* 2026-08-13 全盲ペルソナ監査 R2: ここは素の <pre className="overflow-x-auto">
              だった。サイト内の他 24 個のコードブロックには role="region" +
              tabIndex + 説明的 aria-label + コピーボタンが付いているのに、この1個
              だけ付いていない——横スクロールする領域にキーボードで入れず、
              axe も scrollable-region-focusable (serious) を出す。
              この画面が誰にも到達できなかった間、それが見つからなかっただけ
              （送信ボタンが disabled で、キーボード利用者はここへ来られなかった）。
              docs と同じ CodeBlock に寄せる。鍵を配る画面なのでコピーボタンが
              付くこと自体も効く。 */}
          <div>
            <CodeBlock
              className="mt-4"
              label="curl: read a resource decision"
              code={curlExample}
            />
          </div>
          <p className="doc-p">
            Prefer the browser? Open a public{" "}
            <Link href={`/payee/${SAMPLE_WALLET}`} className="doc-link">
              payee profile
            </Link>
            , read the{" "}
            <Link href="/docs/api" className="doc-link">
              API reference
            </Link>
            , or raise the quota on{" "}
            <Link href="/dashboard/billing" className="doc-link">
              Billing
            </Link>{" "}
            when Free is not enough. No second signup. Create a spare key on{" "}
            <Link href="/dashboard/keys" className="doc-link">
              API keys
            </Link>{" "}
            while this session is open: the secret is not recoverable later.
          </p>
          <div className="mt-8">

          {/* Plain link (not a router push) so this works with JS disabled too. */}
          <Link href="/dashboard" className={buttonClass({ size: "md" })}>
            Go to dashboard
          </Link>
          </div>
        </article>
      </main>
    );
  }

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <div className="page-meta">
          <div className="page-meta-col">
            <span>Free API key</span>
            <span>
              {/* この頁のシアン1点。無料枠という事実。 */}
              Tier:{" "}
              <span className="text-signal">
                Free. {FREE_MONTHLY_SCORE_LOOKUPS} keyed calls / month
              </span>
            </span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>No card required</span>
          </div>
        </div>

        {/* 2026-07-27 growth施策(週次)の見出しはスコアだけを入口にしていた。
            2026-10-21 A-07: 無料鍵は受取人スコア、リソース判定は鍵なし、の2文。
            2026-12-08 UI 監査 P1-3: 360 幅で Email 欄が1画面目に入るよう、前置きは1行。
            鍵なしの説明・日次の上限・利用者の条件はフォームの後へ。
            ダッシュは使わない。eyebrow の "Vouch" は削除済み。 */}
        <h1 className="page-title mt-8 max-w-[42ch]">
          Get a free API key for keyed calls. Checking a seller needs no key.
        </h1>
        <p className="mx-auto mt-3 max-w-[56ch] text-center text-brand-lift" data-testid="signup-preface">
          Free: {FREE_MONTHLY_SCORE_LOOKUPS} keyed calls a month. No card.
        </p>
      {/* 2026-08-06 (UX audit item 7): this form now submits with or without
          JavaScript. The Server Action is the form's action, the inputs carry
          name attributes, and the email travels in the POST body (never a query
          string), so a no-JS user gets their key on the next render instead of a
          silently wiped form. */}
      <noscript>
        <p className="mt-8 border border-dashed border-brand-lift px-4 py-3 text-[0.8125rem] text-brand-deep">
          JavaScript is off: that is fine. Submitting will reload this page with your new API key
          shown once. Copy it before navigating away.
        </p>
      </noscript>

      <form
        action={formAction}
        onSubmit={(event) => {
          // 2026-08-13: ボタンは pending 中も aria-disabled で残す（disabled に
          // するとフォーカスが body へ落ちて、送信した本人が現在地を失う）。
          // 実際の二重送信はここで止める。
          if (pending) {
            event.preventDefault();
            return;
          }
          // ここへ来た＝制約検証を通過した。前回の検証エラーは用済み。
          setFormError(null);
          track("signup_started");
        }}
        className="mt-8 space-y-6 border-t border-brand-deep pt-8"
      >
        {limitRef ? <input type="hidden" name="ref" value={limitRef} /> : null}
        {/* 2026-08-12: 入力欄の枠線は白地 3:1 を満たす階調でなければならない。
            それまでの zinc-300 (#D4D4D8) は白地 1.48:1 で、WCAG 2.2 の 1.4.11
            （非テキストコントラスト 3:1）を満たしていなかった。この枠線が入力欄の
            唯一の境界表現なので免除されない。
            2026-08-13 vet402: 紺の階調へ移して brand-lift (#55688c・白地 5.61:1)。
            brand-mist (#8f9cb2) は 2.78:1 なので枠線には使えない。
            tests/contrast-tokens.test.ts が入力欄の弱い枠線を静的に禁じている。 */}
        {/* 2026-09-28 監査: iOS Safari は 16px 未満の欄にフォーカスすると頁を拡大する。
            字の階段に 16px は無いので、16px 以上で一番近い 17px（--type-17）。 */}
        <label className="block space-y-2 text-[0.8125rem]">
          <span className="doc-caption block">Email</span>
          {/* autoComplete (WCAG 1.3.5 Identify Input Purpose) — lets the browser
              and assistive tech fill known values instead of retyping them. */}
          <input

            type="email"
            name="email"
            autoComplete="email"
            className="doc-input text-[1.0625rem]"
            required
            onInvalid={handleInvalid}
          />
        </label>

        <label className="block space-y-2 text-[0.8125rem]">
          <span className="doc-caption block">Name (optional)</span>
          <input

            name="name"
            autoComplete="name"
            className="doc-input text-[1.0625rem]"
          />
        </label>

        {inviteRequired && (
          <label className="block space-y-2 text-[0.8125rem]">
            <span className="doc-caption block">Invite code</span>
            <input

              name="inviteCode"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              className="doc-input text-[1.0625rem]"
              required
              onInvalid={handleInvalid}
            />
          </label>
        )}

        {/* Clickwrap consent. `required` makes the browser refuse the submit
            with its own message, so the gate works before any JS of ours runs
            AND on the no-JS native submit. stopPropagation on the two links: an
            <a> inside a <label> would otherwise toggle the checkbox on the way
            to the page the user actually asked for. */}
        <label
          htmlFor="accept-terms"
          className="flex min-h-11 cursor-pointer items-center gap-3 text-[0.8125rem] text-brand"
        >
          <input

            id="accept-terms"
            name="acceptedTerms"
            type="checkbox"
            checked={acceptedTerms}
            onChange={(e) => {
              setAcceptedTerms(e.target.checked);
              // 直したものについてのエラーを読み上げ続けない。
              if (e.target.checked) setFormError(null);
            }}
            className="h-6 w-6 shrink-0 rounded-[2px] border-brand-lift accent-brand-deep"
            required
            onInvalid={handleInvalid}
          />
          <span>
            I have read and agree to the{" "}
            <Link href="/legal/terms" className="doc-link" onClick={(e) => e.stopPropagation()}>
              Terms of Service
            </Link>{" "}
            and{" "}
            <Link href="/legal/privacy" className="doc-link" onClick={(e) => e.stopPropagation()}>
              Privacy Policy
            </Link>
            .
          </span>
        </label>
        <p className="text-[0.8125rem] text-brand">
          Anyone can create a free account. Paid plans are for business use; where consumer law applies, it prevails.{" "}
          <Link href="/legal/terms" className="doc-link">
            Terms of Service
          </Link>
        </p>

        {/* 検証エラー（クライアント）とサーバ側の失敗を1つの alert 口に束ねる。
            key に nonce を混ぜているのは、同じ文面をもう一度出した時にも要素を
            付け替えて role="alert" を鳴らすため。 */}
        {formError ? (
          <p
            key={`client-${formError.nonce}`}
            role="alert"
            className="field-error"
          >
            {formError.text}
          </p>
        ) : state.status === "error" && state.error ? (
          <p role="alert" className="field-error">{dashboardErrorMessage(state.error)}</p>
        ) : null}

        {/* 2026-08-13 全盲ペルソナ監査 R2: 同意が前提であることを、送信して失敗する
            前に伝える。ボタンにフォーカスが載った時点で読み上げられる。視覚面は
            チェックボックスの文言が既に同じことを言っているので、こちらは
            読み上げ専用にして紙面を増やさない。 */}
        <span id="signup-terms-note" className="sr-only">
          Creating an account requires ticking the agreement checkbox above.
        </span>

        {/* pending 中も disabled にしない — disabled はフォーカスを body へ落とす。
            押せないことは aria-disabled と地色で伝え、実際の二重送信は
            form の onSubmit で止める。 */}
        <button
          type="submit"
          aria-disabled={pending || undefined}
          aria-busy={pending || undefined}
          aria-describedby="signup-terms-note"
          className={buttonClass({
            size: "md",
            className:
              "w-full aria-disabled:bg-ground aria-disabled:text-brand aria-disabled:ring-1 aria-disabled:ring-hair aria-disabled:cursor-default",
          })}
        >
          {pending ? "Creating..." : "Create account"}
        </button>
      </form>

      <p className="mx-auto mt-6 max-w-[56ch] text-center text-brand-lift">
        A key spends the monthly quota on keyed calls, including a decision sent with the key.
        Seller checks need no key. The observatory, a resource decision, and payee lookup stay public without one.{" "}
        <Link href="/observatory/methodology" className="doc-link">
          How a measurement is counted
        </Link>
        .{" "}
        <Link href="/pricing#pricing-quota" className="doc-link">
          How the monthly keyed-call quota is counted
        </Link>
        .
      </p>
      {keylessDailyNote}

      {/* 2026-09-29 ペルソナ監査: キーは一度しか出ない。失くしたときの次の一手を発行の画面にも置く。 */}
      <p className="mt-6 text-center text-[0.8125rem] text-brand">
        The key is shown once. Lost it?{" "}
        <Link href="/faq" className="doc-link">
          FAQ: I lost my API key
        </Link>
      </p>
      <p className="mt-3 text-center text-[0.8125rem] text-brand">
          Already have a key?{" "}
          <Link href="/dashboard/login" className="doc-link">
            Sign in
          </Link>
          <span aria-hidden="true" className="mx-2 text-brand-lift">
            ·
          </span>
          <Link href="/observatory" className="doc-link">
            Read measurements
          </Link>
        </p>
      </article>
    </main>
  );
}
