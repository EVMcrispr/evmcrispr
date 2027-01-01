import {
  defineHelper,
  ErrorException,
  ErrorNotFound,
  resolveChainId,
  text,
} from "@evmcrispr/sdk";
import type Bridges from "..";
import { ADAPTERS } from "../adapters/registry";
import type { BridgeAdapter } from "../adapters/types";
import { detectAdapter, simulatedAdapter } from "../utils/detect";
import { ambiguousTransfer } from "../utils/follow";
import { assertTxHash, findSourceReceipt } from "../utils/receipts";

export default defineHelper({
  name: "status",
  batchable: false,
  description:
    "Progress of a bridge transfer: pending, claimable, done, failed (arrived but did not execute; retry it on the destination), refunded (it will not arrive; the funds go back to the sender), or unknown. Poll it with `loop until` to wait for a transfer to become claimable or arrive.",
  returnType: "string",
  args: [
    {
      name: "transferId",
      type: "string",
      description: "Transaction hash of the bridge on the source chain",
    },
    {
      name: "adapter",
      type: "bridge-adapter",
      optional: true,
      description:
        "Adapter that initiated the transfer (default: detected from the source transaction)",
    },
    {
      name: "fromChain",
      type: "chain",
      optional: true,
      description:
        "Source chain of the transfer (default: probed across supported chains)",
    },
  ],
  async run(
    module: Bridges,
    {
      transferId: { value: transferId },
      adapter: adapterArg,
      fromChain: fromChainArg,
    },
  ) {
    const adapter = adapterArg?.toString();
    const fromChain =
      fromChainArg !== undefined ? resolveChainId(fromChainArg) : undefined;

    const hash = assertTxHash(String(transferId));
    const simulated = simulatedAdapter(module, hash, fromChain, adapter);
    if (simulated) {
      if (ambiguousTransfer(simulated.adapter, simulated.src))
        return text("unknown");
      return text(simulated.transfer.state);
    }

    const src = await findSourceReceipt(module, hash, fromChain);

    // Status is a pure lookup on an existing transfer: the adapter is named
    // directly rather than resolved against a lane, because the script is
    // usually still on the source chain.
    let bridge: BridgeAdapter | undefined;
    if (adapter) {
      bridge = ADAPTERS[String(adapter).toLowerCase()];
      if (!bridge) {
        const known = Object.values(ADAPTERS)
          .map((a) => a.name)
          .join(", ");
        throw new ErrorNotFound(
          `unknown bridge adapter "${adapter}" (known: ${known})`,
        );
      }
    } else {
      bridge = detectAdapter(src);
    }

    if (!bridge) {
      throw new ErrorException(
        `couldn't tell which bridge produced ${hash}; pass the adapter as the second argument`,
      );
    }

    if (ambiguousTransfer(bridge, src)) return text("unknown");
    return text(await bridge.status(module, src));
  },
});
