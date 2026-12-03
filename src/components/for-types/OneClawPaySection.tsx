import CodeBlock from "@/components/docs/CodeBlock";
import { ONECLAW_GATE_SCRIPT, ONECLAW_PAY_DOCS_URL, ONECLAW_SITE_URL } from "@/lib/for-types/oneclaw-pay";

// /for/wallets: 1claw pay の前に vet402 の check を置く例。
export default function OneClawPaySection() {
  return (
    <section aria-labelledby="oneclaw-pay" className="space-y-3 border-t border-hair pt-6">
      <h2
        id="oneclaw-pay"
        className="font-[family-name:var(--font-display)] text-[1.0625rem] font-semibold text-brand-deep"
      >
        With 1claw pay
      </h2>
      <p className="max-w-[62ch] text-brand">
        <a className="underline" href={ONECLAW_SITE_URL}>
          1Claw
        </a>{" "}
        keeps the signing key in a vault and lets a person set a per-payment cap, a daily cap and a payTo allowlist
        for <code>1claw pay</code>. The check below runs first. It refuses a BLOCK seller, and stops on WARN or no record unless
        ALLOW_UNVERIFIED=1 is set, before the vault is asked to sign.
      </p>
      <CodeBlock label="Shell: check, then 1claw pay" code={ONECLAW_GATE_SCRIPT} />
      <p className="max-w-[62ch] text-brand">
        The 1Claw side of the setup, including how a person turns pay on, is in the{" "}
        <a className="underline" href={ONECLAW_PAY_DOCS_URL}>
          1claw pay guide
        </a>
        .
      </p>
    </section>
  );
}
