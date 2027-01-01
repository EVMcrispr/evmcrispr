import {
  defineHelper,
  ErrorException,
  ErrorNotFound,
  text,
} from "@evmcrispr/sdk";
import type Bridges from "..";
import { ADAPTERS } from "../adapters/registry";
import type { BridgeAdapter } from "../adapters/types";
import {
  ambiguousTransfer,
  detectAdapter,
  onlyTransfer,
  simulatedAdapter,
  stateOfAll,
} from "../utils/detect";
import { findSourceReceipt } from "../utils/receipts";
import { givenTransfer } from "../utils/transfer";

export default defineHelper({
  name: "status",
  batchable: false,
  description:
    "Progress of a bridge transfer: pending, claimable, done, failed (arrived but did not execute; retry it on the destination), refunded (it will not arrive; the funds go back to the sender), or unknown. It never waits: `wait for` does.",
  returnType: "string",
  args: [
    {
      name: "transferId",
      type: ["string", "task"],
      description:
        "The transfer, as bridges:bridge gave it with => [$transfer], or the transaction hash of the bridge on the source chain",
    },
    {
      name: "index",
      type: "number",
      optional: true,
      description:
        "Which transfer of the transaction, counted from 0, when it holds several with the same adapter",
    },
    {
      name: "adapter",
      type: "bridge-adapter",
      namedOnly: true,
      description:
        "Adapter that initiated the transfer (default: detected from the source transaction)",
    },
    {
      name: "fromChain",
      type: "chain",
      namedOnly: true,
      description:
        "Source chain of the transfer (default: probed across supported chains)",
    },
  ],
  async run(
    module: Bridges,
    { transferId, index: given, adapter: using, fromChain: from },
  ) {
    const {
      hash,
      fromChain,
      using: adapter,
      index,
      named,
    } = givenTransfer(module, transferId, {
      index: given,
      fromChain: from,
      using: using?.toString(),
    });
    const simulated = simulatedAdapter(
      module,
      hash,
      fromChain,
      adapter,
      index ?? named?.(),
    );
    if (simulated)
      return text(
        simulated.ambiguous ? "unknown" : stateOfAll(simulated.transfers),
      );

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
        `couldn't tell which bridge produced ${hash}; add adapter:<name>`,
      );
    }

    const chosen = index ?? named?.(src);
    if (chosen === undefined && ambiguousTransfer(bridge, src))
      return text("unknown");
    return text(await bridge.status(module, onlyTransfer(bridge, src, chosen)));
  },
});
