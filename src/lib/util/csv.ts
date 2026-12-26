// ============================================================
// parseListCsv を export する。
// 入口: parseListCsv。
// ============================================================
export type ParsedListCsv = {
  entries: Array<{ wallet: string; listType: "whitelist" | "blacklist"; line: number }>;
  /** 捨てた行の番号（1 始まり、ヘッダ行を含むファイルの行番号）。 */
  skippedLines: number[];
};

export function parseListCsvDetailed(csv: string): ParsedListCsv {
  const lines = csv.split(/\r?\n/);
  const entries: ParsedListCsv["entries"] = [];
  const skippedLines: number[] = [];

  let headerConsumed = false;
  for (const [index, line] of lines.entries()) {
    const lineNo = index + 1;
    if (!line.trim()) continue;

    const parts = splitCsvLine(line);
    if (!headerConsumed && parts[0]?.toLowerCase() === "wallet") {
      headerConsumed = true;
      continue;
    }
    headerConsumed = true;

    const wallet = parts[0]?.trim();
    const listType = parts[1]?.trim().toLowerCase();
    if (!wallet) {
      skippedLines.push(lineNo);
      continue;
    }
    if (listType !== "whitelist" && listType !== "blacklist") {
      skippedLines.push(lineNo);
      continue;
    }

    entries.push({ wallet, listType, line: lineNo });
  }

  return { entries, skippedLines };
}

export function parseListCsv(
  csv: string,
): Array<{ wallet: string; listType: "whitelist" | "blacklist" }> {
  return parseListCsvDetailed(csv).entries.map(({ wallet, listType }) => ({ wallet, listType }));
}

function splitCsvLine(line: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (char === "," && !inQuotes) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }

  parts.push(current);
  return parts.map((part) => part.trim().replace(/^"|"$/g, ""));
}
