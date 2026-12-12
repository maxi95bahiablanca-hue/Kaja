// A signal that aborts after `ms`: AbortSignal.timeout where the browser has
// it, else an AbortController and a timer (Safari before 16). Light: no chain code.
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
  return controller.signal;
}
