import { signupKeylessDailyLine, signupKeylessDailySuccessFragment } from "@/lib/api/keyless-limits";
import { SignupKeylessDailyNote } from "@/components/signup/SignupKeylessDailyNote";
import SignupPageClient from "./SignupPageClient";

export default function SignupPage() {
  const keylessDailyLine = signupKeylessDailyLine();
  return (
    <SignupPageClient
      keylessDailySuccessFragment={signupKeylessDailySuccessFragment()}
      keylessDailyNote={keylessDailyLine ? <SignupKeylessDailyNote line={keylessDailyLine} /> : null}
    />
  );
}