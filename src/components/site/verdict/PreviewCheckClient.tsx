"use client";

import { useCallback, useState, type FormEvent } from "react";
import { VerdictCardView } from "@/components/site/verdict/VerdictCardView";
import { verdictCardDataFromCheck } from "@/lib/verdict/card-data";
import { verdictCurlLine, VERDICT_MCP_CURSOR_JSON } from "@/lib/verdict/snippets";
import CodeBlock from "@/components/docs/CodeBlock";
import { PromptCopyButton } from "@/components/docs/PromptCopyButton";
import { mcpCheckPromptForUrl } from "@/lib/docs/mcp-first-prompts";
import { previewCheckHttpsUrl } from "@/lib/verdict/preview-check-action";

export function PreviewCheckClient({ exampleUrl }: { exampleUrl: string | null }) {
  const [url, setUrl] = useState("");
  const [phase, setPhase] = useState<"idle" | "loading" | "done">("idle");
  const [err, setErr] = useState<string | null>(null);
  const [card, setCard] = useState<ReturnType<typeof verdictCardDataFromCheck> | null>(null);

  const runCheck = useCallback(async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setPhase("loading");
    setErr(null);
    setCard(null);
    try {
      const u = new URL(trimmed);
      if (u.protocol !== "https:") {
        setErr("Enter an https URL.");
        setPhase("idle");
        return;
      }
      const result = await previewCheckHttpsUrl(trimmed);
      if (!result.ok) {
        if (result.error === "rate_limit") {
          setErr("Rate limit reached. Try again in a minute.");
        } else if (result.error === "invalid_url") {
          setErr("Enter an https URL.");
        } else {
          setErr("Check failed. Try again.");
        }
        setPhase("idle");
        return;
      }
      setCard(verdictCardDataFromCheck(result.body, result.checkedUrl, result.checkApiUrl));
      setPhase("done");
    } catch {
      setErr("Enter a valid https URL.");
      setPhase("idle");
    }
  }, []);

  const onSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      void runCheck(url);
    },
    [runCheck, url],
  );

  return (
    <div className="mx-auto max-w-[70ch]">
      <form onSubmit={onSubmit} className="space-y-3">
        <label htmlFor="preview-check-url" className="block text-sm text-brand">
          x402 listing URL
        </label>
        <input
          id="preview-check-url"
          name="url"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://"
          className="min-h-11 w-full border border-hair bg-ground px-3 py-2 font-mono text-sm text-brand-deep"
        />
        <button
          type="submit"
          className="min-h-11 border border-hair bg-brand-deep px-4 text-sm text-ground transition-colors hover:bg-brand"
          disabled={phase === "loading"}
        >
          {phase === "loading" ? "Reading…" : "Check"}
        </button>
        {exampleUrl ? (
          <button
            type="button"
            className="ml-3 min-h-11 border border-hair bg-ground px-4 text-sm text-brand-deep underline decoration-1 hover:bg-brand-deep hover:text-ground"
            onClick={() => {
              setUrl(exampleUrl);
              void runCheck(exampleUrl);
            }}
          >
            Try an example
          </button>
        ) : null}
      </form>
      {err ? <p className="mt-3 text-sm text-brand-deep">{err}</p> : null}
      {phase === "done" && card ? (
        <div className="mt-8 flex flex-col gap-6 lg:flex-row lg:items-start">
          <VerdictCardView data={card} compact />
          <aside className="w-full max-w-[390px] shrink-0 space-y-3">
            <h2 className="text-sm font-semibold text-brand-deep">Same check with the API or MCP</h2>
            <CodeBlock label="curl" code={verdictCurlLine(card.checkedUrl)} />
            <CodeBlock label="MCP (Cursor)" code={VERDICT_MCP_CURSOR_JSON} />
            <PromptCopyButton prompt={mcpCheckPromptForUrl(card.checkedUrl)} label="Copy MCP chat prompt" />
          </aside>
        </div>
      ) : null}
    </div>
  );
}