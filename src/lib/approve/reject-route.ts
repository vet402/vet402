import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { handleApprovalReject as defaultHandleApprovalReject } from "./handle-reject";

type Db = NodePgDatabase<typeof schema>;

export type ApproveRejectRouteDeps = {
  handleApprovalReject: typeof defaultHandleApprovalReject;
};

export const defaultApproveRejectRouteDeps: ApproveRejectRouteDeps = {
  handleApprovalReject: defaultHandleApprovalReject,
};

export type ApproveRejectRouteOutcome =
  | { kind: "rejected"; status: number }
  | { kind: "error"; status: number; code: string }
  | { kind: "unavailable" };

export async function runApproveRejectAfterBody(
  db: Db,
  id: string,
  body: unknown,
  deps: ApproveRejectRouteDeps = defaultApproveRejectRouteDeps,
): Promise<ApproveRejectRouteOutcome> {
  try {
    const result = await deps.handleApprovalReject(db, id, body);
    if (result.code === "rejected") {
      return { kind: "rejected", status: result.status };
    }
    return { kind: "error", status: result.status, code: result.code };
  } catch (error) {
    logServerErrorSafe("approve.reject", error);
    return { kind: "unavailable" };
  }
}