import { defineHelper, ErrorException, text } from "@evmcrispr/sdk";
import type Cow from "..";
import { orderSnapshot } from "../order/task";

export default defineHelper({
  name: "order",
  batchable: false,
  description:
    "Where a CoW order stands now, as `[status [spent received]]`: waiting (for its owner to pre-sign it), open, filled, cancelled or expired. The amounts are in base units, and the inner list is empty until the order is filled. It never waits.",
  returnType: "array",
  args: [
    {
      name: "order",
      type: "task",
      description: "The order, as cow:sell or cow:buy gave it with => [$order]",
    },
  ],
  async run(module: Cow, { order }) {
    if (order.kind.id !== "cow:order")
      throw new ErrorException(
        `a CoW order is expected, and this is another ${order.kind.noun}`,
      );
    const [status, traded] = await orderSnapshot(module, order);
    return [text(status), traded];
  },
});
