import { defineModule, type TaskReference } from "@evmcrispr/sdk";
import { commands, helpers } from "./_generated";
import type { PlacedOrder } from "./order/sim";
import type { TwapReference } from "./twap/types";

export default class Cow extends defineModule({
  name: "cow",
  commands,
  helpers,
  relays: async () => [(await import("./order/sim")).cowSolver],
}) {
  /** Orders created in this run, by `chainId:orderHash` and owner, so they resolve
   * before their registration is mined. */
  readonly twapOrders = new Map<string, Map<string, TwapReference>>();
  /** Orders placed in this run, by lowercased uid. Which of them are open is
   * kept with each fork. */
  readonly placedOrders = new Map<string, TaskReference<PlacedOrder>>();
}
