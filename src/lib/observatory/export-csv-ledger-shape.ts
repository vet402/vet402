// GET /api/v1/observatory/export.csv の列構成（既定 21 列 + 任意の末尾列）。
import {
  EXPORT_CSV_COLUMNS,
  EXPORT_CSV_COLUMNS_ENDPOINT_ID,
  EXPORT_CSV_COLUMNS_SINCE_2026_11_17,
} from "@/lib/observatory/export-columns";
import { erc8004AgentColumnSql } from "@/lib/observatory/erc8004-export-agent";
import {
  EXPORT_CSV_COLUMNS_ASYNC_RESULT,
  EXPORT_CSV_INCLUDE_ASYNC_RESULT,
  asyncResultExportSelectSql,
} from "@/lib/observatory/async-result-public";

export const EXPORT_CSV_QUERY_ALLOWED = ["days", "include"] as const;
export const EXPORT_CSV_INCLUDE_ERC8004_AGENT = "erc8004_agent" as const;
export const EXPORT_CSV_INCLUDE_ENDPOINT_ID = "endpoint_id" as const;
export { EXPORT_CSV_INCLUDE_ASYNC_RESULT };
/** include に渡せる値（どれか 1 つ）。400 invalid_include の allowed もこの順。 */
export const EXPORT_CSV_INCLUDE_ALLOWED = [
  EXPORT_CSV_INCLUDE_ERC8004_AGENT,
  EXPORT_CSV_INCLUDE_ASYNC_RESULT,
  EXPORT_CSV_INCLUDE_ENDPOINT_ID,
] as const;

export type LedgerExportCsvShape = {
  columns: readonly string[];
  extraSelectSql: string;
};

/**
 * `?include=erc8004_agent` のときだけ末尾に erc8004_agent を足す。
 * 2026-12-08: `?include=async_result` のときだけ末尾に result_unseen・async_result を足す（async-result-public.ts）。
 * 2026-12-25: `?include=endpoint_id` のときだけ末尾に endpoint_id を足す（購入の listing id）。
 * include は 1 つだけ受ける（両方は同時に付かない）。既定の 21 列は変えない。
 */
export function ledgerExportCsvShape(
  includeErc8004Agent: boolean,
  includeAsyncResult = false,
  includeEndpointId = false,
): LedgerExportCsvShape {
  if (includeAsyncResult) {
    return {
      columns: [...EXPORT_CSV_COLUMNS, ...EXPORT_CSV_COLUMNS_ASYNC_RESULT],
      extraSelectSql: asyncResultExportSelectSql("pu"),
    };
  }
  if (includeEndpointId) {
    return {
      columns: [...EXPORT_CSV_COLUMNS, ...EXPORT_CSV_COLUMNS_ENDPOINT_ID],
      extraSelectSql: ", pu.endpoint_id::text AS endpoint_id",
    };
  }
  if (!includeErc8004Agent) {
    return { columns: EXPORT_CSV_COLUMNS, extraSelectSql: "" };
  }
  return {
    columns: [...EXPORT_CSV_COLUMNS, ...EXPORT_CSV_COLUMNS_SINCE_2026_11_17],
    extraSelectSql: `, (${erc8004AgentColumnSql("pu")}) AS erc8004_agent`,
  };
}
