import { defineErrors } from "@evmcrispr/sdk";

/** Why an order that the script waits for gives nothing. */
export const ORDER_ERRORS = defineErrors({
  Expired: { description: "Nobody filled the order before its deadline" },
  Cancelled: { description: "The order was cancelled" },
});
