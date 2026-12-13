// Preparing a business: when it has gone too long without a step forward.
// Light: no chain code.

/** No step forward in this long (each step usually takes a minute or two): said, with a retry. */
export const STUCK_AFTER_MS = 8 * 60_000;

export const prepStuck = (lastProgress: number, now: number, failed: boolean) => !failed && now - lastProgress > STUCK_AFTER_MS;
