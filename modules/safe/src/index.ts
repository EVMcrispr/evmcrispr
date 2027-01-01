import type { ModuleContext } from "@evmcrispr/sdk";
import { defineModule } from "@evmcrispr/sdk";
import type { Address, Hex } from "viem";
import { isAddressEqual } from "viem";
import { commands, configs, events, helpers } from "./_generated";
import type { SafeSignable } from "./utils/signables";

export default class Safe extends defineModule({
  name: "safe",
  commands,
  helpers,
  configs,
  events,
  relays: async () => [(await import("./utils/simulated")).safeService],
}) {
  /** Active nesting stack (push/pop). Tracks the Safe targeted by the
   *  enclosing `safe:propose` / `safe:execute` block, if any, and whether
   *  a `safe:upgrade` earlier in that block will move it to v1.5.0. */
  #safeStack: { safe: Address; upgraded: boolean }[];
  /** Items of other Safes confirmed with approveHash in this run, by
   *  lowercase hash, so a transaction approving them can be reviewed and
   *  carry them in its JSON. */
  #approved: Map<string, SafeSignable>;
  constructor(context: ModuleContext) {
    super(context);

    this.#safeStack = [];
    this.#approved = new Map();
  }

  /** Remember the item `hash` (its own hash) approves on its Safe. */
  rememberApproved(hash: Hex, signable: SafeSignable): void {
    this.#approved.set(hash.toLowerCase(), signable);
  }

  /** The item of `safe` with `hash` confirmed in this run, if any. */
  approvedItem(safe: Address, hash: Hex): SafeSignable | undefined {
    const item = this.#approved.get(hash.toLowerCase());
    return item && isAddressEqual(item.safe, safe) ? item : undefined;
  }

  get currentSafe(): Address | undefined {
    return this.#safeStack.at(-1)?.safe;
  }

  pushSafe(safe: Address): void {
    this.#safeStack.push({ safe, upgraded: false });
  }

  popSafe(): void {
    this.#safeStack.pop();
  }

  /** Record that the enclosing block upgrades its Safe to v1.5.0. The
   *  block's actions are only collected, so on-chain reads still see the
   *  old version until the block runs; the record ends with the block. */
  markUpgraded(): void {
    const top = this.#safeStack.at(-1);
    if (top) top.upgraded = true;
  }

  /** Whether an enclosing block upgrades `safe` before its later actions. */
  upgradePending(safe: Address): boolean {
    return this.#safeStack.some(
      (frame) => frame.upgraded && isAddressEqual(frame.safe, safe),
    );
  }

  /** Resolve the Safe an action or read targets: an explicit argument wins,
   *  then the enclosing propose/exec block's Safe, then the connected
   *  account (the Safe itself when running as a Safe App). */
  async resolveSafe(explicit?: Address): Promise<Address> {
    if (explicit) return explicit;
    if (this.currentSafe) return this.currentSafe;
    return this.getConnectedAccount(true);
  }
}
