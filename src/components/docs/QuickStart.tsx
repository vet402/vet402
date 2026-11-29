import CodeBlock from "@/components/docs/CodeBlock";
import {
  QUICKSTART_BLURB,
  QUICKSTART_CURL,
  QUICKSTART_MCP,
  QUICKSTART_NPM,
  QUICKSTART_TYPESCRIPT,
} from "@/lib/docs/quickstart-snippets";

/**
 * Three copyable snippets aligned with README.md (curl, npm + vet402 check, MCP config).
 * Copy interaction lives in CodeBlock only.
 * 2026-11-29 U12: the snippets wrap inside their box, so no line is cut off at 1280 wide.
 */
export default function QuickStart() {
  return (
    <div className="mx-auto mt-6 w-full max-w-[62ch] space-y-3 text-left">
      <h2 className="sec-head">Quickstart</h2>
      <p className="text-[0.84375rem] text-brand">{QUICKSTART_BLURB}</p>
      <CodeBlock wrap label="curl check an example x402 URL" code={QUICKSTART_CURL} />
      <CodeBlock
        wrap
        label="npm install vet402 and check from code"
        code={`${QUICKSTART_NPM}\n${QUICKSTART_TYPESCRIPT}`}
      />
      <CodeBlock wrap label="MCP server config" code={QUICKSTART_MCP} />
    </div>
  );
}