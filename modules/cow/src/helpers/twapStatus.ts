import { activeSimMode, defineHelper, text } from "@evmcrispr/sdk";
import type Cow from "..";
import { resolveReference } from "../twap/reference";
import { resolveTwap } from "../twap/registry";

export default defineHelper({
  name: "twapStatus",
  description:
    "JSON TWAP status: independent registration, schedule, verified settlement totals, evidence coverage/finality, indexer discovery and current-part submission. Incomplete history reports unknown; expiry never proves fills.",
  returnType: "string",
  batchable: false,
  args: [
    {
      name: "order",
      type: "bytes32",
      description: "Order hash bound by cow:twap",
    },
  ],
  async run(module: Cow, { order: { value: order } }) {
    const ref = await resolveReference(module, order);
    const provider = await resolveTwap(module, ref.provider);
    return text(
      JSON.stringify(
        await provider.status(await module.getClient(), ref, {
          external: !activeSimMode(module),
          signal: module.context.signal,
        }),
      ),
    );
  },
});
