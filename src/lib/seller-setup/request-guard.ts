import type { SetupAnswer, SetupRequest } from "@/lib/seller-setup/parse-response";

export type SetupView = { busy: boolean; answer: SetupAnswer | null };

/** One request at a time. Editing the form drops the request in flight, so its answer is not shown for the new input. */
export function createSetupRequests(send: (req: SetupRequest) => Promise<SetupAnswer>, show: (view: SetupView) => void) {
  let current = 0;
  let busy = false;
  return {
    edited() {
      current += 1;
      busy = false;
      show({ busy, answer: null });
    },
    async submit(req: SetupRequest) {
      if (busy || req.url === "") return;
      const mine = (current += 1);
      busy = true;
      show({ busy, answer: null });
      const answer = await send(req);
      if (mine !== current) return;
      busy = false;
      show({ busy, answer });
    },
  };
}
