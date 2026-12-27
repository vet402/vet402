/** Verdict as a word in its own colour, with a shape so colour is never the only cue. */
export type PillVerdict = "ALLOW" | "WARN" | "BLOCK" | "NONE" | "DELIVERED";

const CLASS: Record<PillVerdict, string> = { ALLOW: "pillAllow", WARN: "pillWarn", BLOCK: "pillBlock", NONE: "pillNone", DELIVERED: "pillAllow" };
const PATH: Record<PillVerdict, string> = {
  ALLOW: "M3 8.5 6.5 12 13 4.5",
  DELIVERED: "M3 8.5 6.5 12 13 4.5",
  WARN: "M8 3.5v5.5M8 12v.5",
  BLOCK: "M4 4l8 8M12 4l-8 8",
  NONE: "M4 8h8",
};

export function VerdictPill({ verdict, s }: { verdict: PillVerdict; s: Record<string, string> }) {
  return (
    <span className={`${s.pill} ${s[CLASS[verdict]]}`}>
      <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round">
        <path d={PATH[verdict]} />
      </svg>
      {verdict === "NONE" ? "NO RECORD" : verdict}
    </span>
  );
}
