// One API call in flight at a time (Review Focus 1). Starting a call aborts the one before it
// (a newer Run or a newer formula replaced it), and a call still unanswered after the limit is
// aborted too, so the lab never waits forever on a sleeping or stuck server. api.ts turns an
// abort into a quiet AbortError; timedOut() tells the lab which aborts deserve a sentence.

/** About 60 s: the API's own limit is 40 s per run plus up to 10 s waiting for the slot. */
export const TIMEOUT_MS = 60_000;
export const TIMEOUT_MESSAGE = "The lab's server took longer than 60 s to answer. Try again in a minute.";

export interface Call {
  signal: AbortSignal;
  /** True when this call was aborted because it ran past the limit. */
  timedOut(): boolean;
  /** The call answered: clear its timer, so a later call no longer aborts it. */
  finish(): void;
}

type SetTimer = (fn: () => void, ms: number) => unknown;
type ClearTimer = (id: unknown) => void;

/** A slot for one call at a time; the timer functions are injected so tests need no clock. */
export function createFlight(
  ms: number = TIMEOUT_MS,
  setTimer: SetTimer = (fn, wait) => setTimeout(fn, wait),
  clearTimer: ClearTimer = (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
): { start(): Call; cancel(): void } {
  let current: { controller: AbortController; timer: unknown } | null = null;

  function cancel(): void {
    if (!current) return;
    clearTimer(current.timer);
    current.controller.abort();
    current = null;
  }

  function start(): Call {
    cancel();
    const controller = new AbortController();
    let late = false;
    const entry = {
      controller,
      timer: setTimer(() => {
        late = true;
        controller.abort();
        if (current === entry) current = null;
      }, ms),
    };
    current = entry;
    return {
      signal: controller.signal,
      timedOut: () => late,
      finish: () => {
        clearTimer(entry.timer);
        if (current === entry) current = null;
      },
    };
  }

  return { start, cancel };
}
