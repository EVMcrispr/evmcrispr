/** How an action ended, once it (or whatever carries it) was sent. */
export type ActionOutcome =
  | { kind: "confirmed"; receipt?: unknown }
  | { kind: "reverted"; reason: string }
  | { kind: "rejected"; reason: string }
  | { kind: "replaced"; reason: string }
  | { kind: "failed"; reason: string }
  /** Never sent: a dry run, or the run ended before the host sent it. */
  | { kind: "not-sent"; reason: string }
  /** Sent or queued (a Safe App batch, a host that returned no receipt),
   *  but how it ended is not known. */
  | { kind: "unknown"; reason: string };

export interface WatchContext {
  outcome: ActionOutcome;
  signal: AbortSignal;
  simulated: boolean;
}

/** Where an action stands while its host is holding it. */
export type ActionHoldState = "waiting" | "paused" | "declined";

/** Reported by a host while it sends an action. */
export interface ActionReport {
  sent(hash: `0x${string}`): void;
  /** The host is holding the action: passed to the wallet, paused before
   *  it, or declined in it. Hosts that never hold an action never call it. */
  status?(state: ActionHoldState): void;
}
