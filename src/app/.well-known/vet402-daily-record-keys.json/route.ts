import { NextResponse } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { getDailyRecordPublicKeys } from "@/lib/signing/daily-record";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    { keys: getDailyRecordPublicKeys() },
    {
      headers: {
        "Cache-Control": "public, max-age=300",
      },
    },
  );
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);