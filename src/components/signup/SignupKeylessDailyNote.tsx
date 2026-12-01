type Props = { line: string };

/** Server-rendered signup note for the WO-2 daily free tier (line from signupKeylessDailyLine). */
export function SignupKeylessDailyNote({ line }: Props) {
  return (
    <p className="mx-auto mt-3 max-w-[56ch] text-center text-[0.84375rem] text-brand">{line}</p>
  );
}