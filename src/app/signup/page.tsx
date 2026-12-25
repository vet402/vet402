import { headers } from "next/headers";
import { signupKeylessDailyLine, signupKeylessDailyPreface, signupKeylessDailySuccessFragment } from "@/lib/api/keyless-limits";
import { SignupKeylessDailyNote } from "@/components/signup/SignupKeylessDailyNote";
import { signupLimitRefParam } from "@/lib/keyless-daily/limit-ref";
import { requestOriginFromHeaders } from "@/lib/site-url";
import { getCeloPublicExample } from "@/lib/docs/celo-example";
import SignupPageClient from "./SignupPageClient";

// 2026-12-13: 日の上限の get_key_url の ?ref=（limit-ref.ts の token の形だけ）を、フォームの隠し欄へ渡す。
// JS なしの Server Action の道でも届くように、頁の側（サーバ）で読む。形の合わない値は渡さない。

type SignupPageProps = { searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default async function SignupPage({ searchParams }: SignupPageProps) {
  const keylessDailyLine = signupKeylessDailyLine();
  const limitRef = signupLimitRefParam((await searchParams)?.ref);
  const origin = requestOriginFromHeaders(await headers());
  const celoExample = await getCeloPublicExample();
  return (
    <SignupPageClient
      origin={origin}
      celoExample={celoExample}
      limitRef={limitRef}
      keylessDailySuccessFragment={signupKeylessDailySuccessFragment()}
      keylessDailyPreface={signupKeylessDailyPreface()}
      keylessDailyNote={keylessDailyLine ? <SignupKeylessDailyNote line={keylessDailyLine} /> : null}
    />
  );
}
