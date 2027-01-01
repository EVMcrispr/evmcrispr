import { defineCommand, ErrorException, phrase } from "@evmcrispr/sdk";
import { isAddressEqual } from "viem";
import type Cow from "..";
import { resolveReference } from "../twap/reference";
import { resolveTwap } from "../twap/registry";
import { releaseTwap } from "../twap/safe";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason: "The concrete order identifies its hash and settlement contract.",
  },
  name: "twap-cancel",
  description:
    "Cancel a CoW TWAP from the Safe that owns it. Cancellation takes effect when mined; what the order has not sold never left the Safe, and the relayer allowance its other CoW orders share stays.",
  args: [
    {
      name: "order",
      type: "bytes32",
      description: "Order hash bound by cow:twap",
    },
  ],
  async run(module: Cow, { order: { value: order } }, { report }) {
    const ref = await resolveReference(module, order);
    const provider = await resolveTwap(module, ref.provider);
    if ((await module.getChainId()) !== ref.chainId)
      throw new ErrorException(
        `TWAP reference belongs to chain ${ref.chainId}`,
      );
    if (!isAddressEqual(await module.getSender(), ref.owner))
      throw new ErrorException(
        `TWAP is cancelled by the Safe that owns it, ${ref.owner}: run twap-cancel inside its safe:execute`,
      );
    await releaseTwap(module, ref);
    return report
      .task(phrase("Cancel the TWAP $hash", { hash: ref.orderHash }))
      .send("cancel the order", provider.cancel(ref.orderHash), {
        noun: "cancellation",
      });
  },
});
