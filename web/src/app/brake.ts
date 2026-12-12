// The brake as the pockets' rules see it. Light: no chain code.

export type BrakeState = "off" | "on" | "starting" | "releasing" | "pending";

/** How long a proposed pause holds before it is applied (the pockets' `pending_pause_ttl`). */
const PENDING_PAUSE_TTL_MS = 600_000;

/**
 * The brake as the pockets' rules see it (`paused` in the on-chain code): on
 * when a pause is in force, or proposed and still within its hold window. A
 * pause proposed and never applied stops holding after that window: then it
 * is "pending", and the managers can pay until it is applied.
 */
export function brakeState(s: { paused: boolean; pending: { paused: boolean; applyAfter: number } | null } | null, now: number): BrakeState {
  if (!s) return "off";
  if (s.paused) return s.pending && !s.pending.paused ? "releasing" : "on";
  if (s.pending?.paused) return now < s.pending.applyAfter + PENDING_PAUSE_TTL_MS ? "on" : "pending";
  return "off";
}


/**
 * What a tap on the brake asks for, from what the screen shows: pull it when
 * it is off, apply it when a pause was left pending, release it when it is
 * on, and while it is being released (a second tap never pulls it again).
 */
export function brakeTarget(state: BrakeState | undefined): boolean {
  if (state === "pending") return true;
  return !(state === "on" || state === "releasing");
}
