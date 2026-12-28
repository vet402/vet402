import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { consumeIpRateLimit } from "@/lib/api/ip-rate-limit";
import { isValidAddress } from "@/lib/chain/client";
import {
  MAX_CSV_ENTRIES,
  type CustomerListEntry,
  addCustomerListEntry,
  importCustomerListEntries,
  listCustomerEntries,
} from "@/lib/db/customer-lists";
import { isUniqueViolationError } from "@/lib/db/pg-errors";
import { authorizeDashboardRequest } from "@/lib/dashboard/auth";
import { dashboardErrorMessage } from "@/lib/dashboard/errors";
import { invalidateScoreCacheForListChange } from "@/lib/scoring/cache-invalidation";
import { parseListCsvDetailed } from "@/lib/util/csv";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

const LIST_MUTATION_LIMIT = 30;
const LIST_MUTATION_WINDOW_MS = 60 * 60 * 1000;

async function enforceListMutationLimit(apiKeyId: string): Promise<NextResponse | null> {
  const limited = await consumeIpRateLimit(
    `list_mut:${apiKeyId}`,
    LIST_MUTATION_LIMIT,
    LIST_MUTATION_WINDOW_MS,
  );
  if (!limited.allowed) {
    return NextResponse.json(
      {
        error: limited.unavailable ? "database_unavailable" : "rate_limited",
        retryAfter: limited.retryAfter,
      },
      {
        status: limited.unavailable ? 503 : 429,
        headers: { "Retry-After": String(limited.retryAfter ?? 60) },
      },
    );
  }
  return null;
}

export async function GET(request: NextRequest) {
  const auth = await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  const entries = await listCustomerEntries(auth.ctx.apiKeyId);
  return NextResponse.json({ entries });
}

const addSchema = z.object({
  wallet: z.string(),
  listType: z.enum(["whitelist", "blacklist"]),
});

export async function POST(request: NextRequest) {
  const auth = await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  const limited = await enforceListMutationLimit(auth.ctx.apiKeyId);
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const parsed = addSchema.safeParse(body);
  if (!parsed.success || !isValidAddress(parsed.data?.wallet ?? "")) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  let entry: CustomerListEntry;
  try {
    entry = await addCustomerListEntry({
      apiKeyId: auth.ctx.apiKeyId,
      wallet: parsed.data.wallet,
      listType: parsed.data.listType,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "DATABASE_URL is not configured") {
      return NextResponse.json({ error: "database_unavailable" }, { status: 503 });
    }
    // 409 は一意の索引に当たった時だけ。他の失敗は保存できていない（元の登録は残る）。
    if (isUniqueViolationError(error)) return NextResponse.json({ error: "duplicate_list_entry" }, { status: 409 });
    logServerErrorSafe("dashboard.lists.add", error);
    return notSavedResponse();
  }
  await invalidateAfterSave(parsed.data.wallet);
  return NextResponse.json({ entry }, { status: 201 });
}

/** lines: CSV の取り込みでは、行番号つきの結果も返す。 */
function notSavedResponse(lines: Partial<Awaited<ReturnType<typeof importCustomerListEntries>>> = {}): NextResponse {
  return NextResponse.json(
    { ...lines, error: "list_entry_not_saved", message: dashboardErrorMessage("list_entry_not_saved") },
    { status: 503, headers: { "Retry-After": "30" } },
  );
}

/** 保存は済んでいるので、キャッシュの掃除の失敗で「保存できなかった」と答えない。 */
async function invalidateAfterSave(wallet: string): Promise<void> {
  try {
    await invalidateScoreCacheForListChange(wallet);
  } catch (error) {
    logServerErrorSafe("dashboard.lists.invalidate", error);
  }
}

const importSchema = z.object({
  csv: z.string().min(1).max(200_000),
});

export async function PUT(request: NextRequest) {
  const auth = await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  const limited = await enforceListMutationLimit(auth.ctx.apiKeyId);
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const parsed = importSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const parsedCsv = parseListCsvDetailed(parsed.data.csv);
  const skippedLines = [...parsedCsv.skippedLines];
  const entries: Array<{ wallet: string; listType: "whitelist" | "blacklist"; line: number }> = [];
  for (const entry of parsedCsv.entries) {
    if (!isValidAddress(entry.wallet)) {
      skippedLines.push(entry.line);
      continue;
    }
    entries.push(entry);
  }
  if (entries.length === 0) {
    const skipped_lines = [...new Set(skippedLines)].sort((a, b) => a - b);
    return NextResponse.json(
      { error: "no_valid_entries", skipped: skipped_lines.length, skipped_lines },
      { status: 400 },
    );
  }

  if (entries.length > MAX_CSV_ENTRIES) {
    return NextResponse.json({ error: "csv_too_large", limit: MAX_CSV_ENTRIES }, { status: 400 });
  }

  try {
    const result = await importCustomerListEntries({
      apiKeyId: auth.ctx.apiKeyId,
      entries,
      skippedLines,
    });

    for (const entry of entries) {
      await invalidateAfterSave(entry.wallet);
    }
    if (result.imported === 0 && result.not_saved > 0) return notSavedResponse(result);

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === "csv_too_large") {
      return NextResponse.json({ error: "csv_too_large", limit: MAX_CSV_ENTRIES }, { status: 400 });
    }
    return NextResponse.json({ error: "import_failed" }, { status: 400 });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "POST", "PUT"]);
export const { PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
