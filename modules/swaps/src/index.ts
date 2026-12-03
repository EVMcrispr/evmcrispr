import { defineModule } from "@evmcrispr/sdk";
import { commands, configs, helpers } from "./_generated";
import { types } from "./argTypes";
import type { TwapReference } from "./twap/types";
import type { SimCowOrder } from "./venues/lib/cowSim";

export default class Swaps extends defineModule(
  "swaps",
  commands,
  helpers,
  types,
  undefined,
  configs,
) {
  /** Separate reservations for live clients and each simulation fork. Module
   * instances are recreated by the interpreter for every run. */
  readonly twapReservations = new WeakMap<object, Set<string>>();
  /** By `safe:allowance:token`, the vault relayer allowance a Safe's own
   * TWAPs leave in this run and what those orders sell, so a second order
   * approves for both instead of replacing the first one's. */
  readonly twapAllowances = new WeakMap<
    object,
    Map<string, { allowance: bigint; needed: bigint }>
  >();
  /** Orders created in this run, by `chainId:orderHash`, so they resolve
   * before their registration is mined. */
  readonly twapOrders = new Map<string, TwapReference>();
  /** CoWSwap orders simulated in this run, by lowercased uid, until the
   * fork's stand-in solver fills them. */
  readonly simCowOrders = new Map<string, SimCowOrder>();
}
