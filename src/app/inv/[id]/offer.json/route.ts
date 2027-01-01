import type { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { handleInvoiceOffer } from "@/lib/invoices/entry";

// INVOICE_PAGES_ENABLED が入の時だけ答える（既定は切で 404）。
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, ctx: Ctx) {
  return handleInvoiceOffer(request, (await ctx.params).id);
}

export async function HEAD(request: NextRequest, ctx: Ctx) {
  const res = await handleInvoiceOffer(request, (await ctx.params).id);
  return new Response(null, { status: res.status, headers: res.headers });
}

export const { POST, PUT, PATCH, DELETE, OPTIONS } = exportDisallowedMethodHandlers(["GET", "HEAD"]);
