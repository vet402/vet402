import { headers } from "next/headers";
import { requestOriginFromHeaders } from "@/lib/site-url";
import DashboardKeysPage from "./keys-page-client";

export default async function DashboardKeysRoute() {
  const origin = requestOriginFromHeaders(await headers());
  return <DashboardKeysPage origin={origin} />;
}
