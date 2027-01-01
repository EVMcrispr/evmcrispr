import { defineModule } from "@evmcrispr/sdk";
import { commands, helpers } from "./_generated";
import type { SimCowOrder } from "./order/sim";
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
  /** Orders simulated in this run, by lowercased uid, until the fork's
   * stand-in solver fills them. */
  readonly simCowOrders = new Map<string, SimCowOrder>();
}
