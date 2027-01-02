import { defineErrors } from "@evmcrispr/sdk";

/** Why `wait for` gives nothing. */
export const WAIT_ERRORS = defineErrors({
  Expired: { description: "The task ended without happening in time" },
  Cancelled: { description: "The task was cancelled by who started it" },
  Timeout: {
    description: "--timeout passed first. The task goes on, and can still end",
  },
});
