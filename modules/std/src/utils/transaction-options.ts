import type { OptDef } from "@evmcrispr/sdk";

export const fromOpt = {
  name: "from",
  type: "address",
  description:
    "Deprecated: run the command inside `switch --as <address> ( … )`. Sender address (requires simulation or connected wallet)",
  deprecated: "Wrap the command in `switch --as <address> ( … )` instead.",
} as const satisfies OptDef;

export const nonceOpt = {
  name: "nonce",
  type: "number",
  description: "Transaction nonce override",
} as const satisfies OptDef;
