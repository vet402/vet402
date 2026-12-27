/** Host on one line, path on the next. Each is cut with an ellipsis, never in the middle of a segment onto a new line. */
export function SplitUrl({ url, className, s }: { url: string; className?: string; s: Record<string, string> }) {
  const bare = url.replace(/^https:\/\//, "");
  const cut = bare.search(/[/?]/);
  const host = cut < 0 ? bare : bare.slice(0, cut);
  const path = cut < 0 ? "" : bare.slice(cut);
  return (
    <span className={`${s.url} ${className ?? ""}`} title={bare}>
      <span>{host}</span>
      {path && path !== "/" ? <span>{path}</span> : null}
    </span>
  );
}
