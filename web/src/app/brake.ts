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

/**
 * When managers can pay again after the owner releases the brake. Releasing
 * is two steps on the chain (the brake's Settings: a proposal, then applying
 * it once its time has come): the proposal's time comes PROPOSE_TTL_MS after
 * it is built (the validity it needs to land; setBrake's proposePaused), and
 * applying it takes about APPLY_MS more (a margin past that instant, the
 * transaction, a block). A pause still only proposed is applied first.
 */
export const PROPOSE_TTL_MS = 150_000;
export const APPLY_MS = 60_000;
export function releaseReadyAt(o: { startedAt: number; pending: { paused: boolean; applyAfter: number } | null | undefined }): number {
  if (o.pending && !o.pending.paused) return o.pending.applyAfter + APPLY_MS;
  if (o.pending?.paused) return Math.max(o.pending.applyAfter + APPLY_MS, o.startedAt) + PROPOSE_TTL_MS + APPLY_MS;
  return o.startedAt + PROPOSE_TTL_MS + APPLY_MS;
}

/** A countdown as m:ss. */
export const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * The countdown's target from one reading to the next: the chain's release
 * proposal, once it shows, decides; until then (between a pause applied and
 * the release proposal showing) it never moves earlier than shown before.
 */
export function nextReleaseEstimate(previous: number | undefined, computed: number, releaseSeen: boolean): number {
  if (releaseSeen || previous === undefined) return computed;
  return Math.max(previous, computed);
}

/**
 * What the brake shows: while the operation runs, what was asked; after it,
 * what was asked until the chain shows it (`intent`, kept a few minutes: a
 * pause is in force as soon as its proposal lands, but the next read of the
 * chain may come before that), then the chain's own state.
 */
export function shownBrake(o: { working: boolean; target: boolean; chain: BrakeState; intent: { on: boolean; until: number } | null; now: number }): BrakeState {
  if (o.working) return o.target ? "starting" : "releasing";
  const intent = o.intent && o.now < o.intent.until ? o.intent : null;
  if (intent?.on && (o.chain === "off" || o.chain === "pending")) return "starting";
  if (intent && !intent.on && o.chain === "on") return "releasing";
  return o.chain;
}
