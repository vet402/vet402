"use client";

import { useState } from "react";
import CodeBlock from "@/components/docs/CodeBlock";
import {
  verdictCurlLine,
  VERDICT_MCP_CLAUDE_LINE,
  VERDICT_MCP_CURSOR_JSON,
} from "@/lib/verdict/snippets";

type CopyTab = "curl" | "mcp-cursor" | "mcp-claude";

const TABS: { id: CopyTab; label: string }[] = [
  { id: "curl", label: "curl" },
  { id: "mcp-cursor", label: "MCP · Cursor" },
  { id: "mcp-claude", label: "MCP · Claude" },
];

export function VerdictCardCopyPanel({ checkedUrl }: { checkedUrl: string }) {
  const [tab, setTab] = useState<CopyTab>("curl");

  const code =
    tab === "curl"
      ? verdictCurlLine(checkedUrl)
      : tab === "mcp-cursor"
        ? VERDICT_MCP_CURSOR_JSON
        : VERDICT_MCP_CLAUDE_LINE;

  const label = tab === "curl" ? "curl check" : tab === "mcp-cursor" ? "MCP (Cursor mcp.json)" : "MCP (Claude CLI)";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Copy snippet">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`min-h-9 border border-hair px-2 text-[0.7rem] transition-colors ${
              tab === t.id ? "bg-brand-deep text-ground" : "bg-ground text-brand-deep hover:bg-paper"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <CodeBlock label={label} code={code} />
    </div>
  );
}