"use client";

import { useState } from "react";
import CodeBlock from "@/components/docs/CodeBlock";
import { PromptCopyButton } from "@/components/docs/PromptCopyButton";
import { mcpCheckPromptForUrl } from "@/lib/docs/mcp-first-prompts";
import { beforePaySnippets, type BeforePaySnippet } from "@/lib/find/snippets";

/**
 * U6 (2026-11-29): one copy field for the verdict card, used on the home check result and at the
 * top of /sellers/<host>. Tabs come from beforePaySnippets so the home page and the seller page
 * show the same TypeScript, curl and MCP lines.
 */
export function VerdictCardCopyPanel({
  checkedUrl,
  onCopy,
  onTab,
}: {
  checkedUrl: string;
  /** Called after a successful copy of the active tab (home page analytics). */
  onCopy?: (tab: BeforePaySnippet["id"]) => void;
  onTab?: (tab: BeforePaySnippet["id"]) => void;
}) {
  const snippets = beforePaySnippets(checkedUrl);
  const [tab, setTab] = useState<BeforePaySnippet["id"]>("curl");
  const active = snippets.find((s) => s.id === tab) ?? snippets[0]!;

  return (
    <div className="space-y-2" data-testid="verdict-card-copy">
      <p className="text-[0.8125rem] text-brand-lift">Same check with the API or MCP</p>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Code for">
        {snippets.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={tab === t.id}
            onClick={() => {
              setTab(t.id);
              onTab?.(t.id);
            }}
            className={`min-h-9 border border-hair px-2 text-[0.8125rem] transition-colors ${
              tab === t.id ? "bg-brand-deep text-ground" : "bg-ground text-brand-deep hover:bg-paper"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <CodeBlock label={`${active.label} check`} code={active.code} onCopy={() => onCopy?.(active.id)} />
      {tab === "mcp" ? (
        <PromptCopyButton prompt={mcpCheckPromptForUrl(checkedUrl)} label="Copy first MCP question" />
      ) : null}
    </div>
  );
}
