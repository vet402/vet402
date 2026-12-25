import { headers } from "next/headers";
import { requestOriginFromHeaders } from "@/lib/site-url";
import { getCeloPublicExample } from "@/lib/docs/celo-example";
import DashboardKeysPage from "./keys-page-client";

export default async function DashboardKeysRoute() {
  const origin = requestOriginFromHeaders(await headers());
  const celoExample = await getCeloPublicExample();
  return <DashboardKeysPage origin={origin} celoExample={celoExample} />;
}
