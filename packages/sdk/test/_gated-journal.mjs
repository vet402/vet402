/** Journal whose `get` releases exactly two waiters together (barrier), so concurrent claimPayment races. */
export function gateJournalGets(base) {
  let waiting = 0;
  let release;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  return {
    get: async (key) => {
      waiting += 1;
      if (waiting >= 2) release();
      else await barrier;
      return base.get(key);
    },
    put: (key, record) => base.put(key, record),
    list: (...args) => (typeof base.list === "function" ? base.list(...args) : []),
  };
}