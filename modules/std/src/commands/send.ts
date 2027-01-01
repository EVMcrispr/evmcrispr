import type { TransactionAction } from "@evmcrispr/sdk";
import {
  defineCommand,
  ErrorException,
  nativeValue,
  words,
} from "@evmcrispr/sdk";

import {
  isRuntimeValue,
  type RuntimeValue,
  smartRawAction,
} from "@evmcrispr/sdk/onchain";
import { zeroAddress } from "viem";
import type Std from "..";

export default defineCommand<Std>({
  smartSupport: { kind: "runtime" },
  name: "send",
  description:
    "Send a low-level transaction. Provide [to] for a call/transfer, --data for raw calldata, --value for native value, or any combination.",
  args: [
    {
      name: "to",
      runtime: true,
      type: "address",
      optional: true,
      description:
        "Target address. Omit for a CREATE-style deployment (use the `deploy` command for address binding).",
    },
  ],
  opts: [
    {
      name: "data",
      runtime: true,
      type: "bytes",
      description:
        "Pre-encoded calldata or init code; runtime calldata requires a fixed selector from @abi.encodeCall!",
    },
    {
      name: "value",
      runtime: true,
      type: "number",
      description: "Native value to send (in wei)",
    },
    {
      name: "from",
      type: "address",
      description:
        "Deprecated: run the command inside `switch --as <address> ( … )`. Sender address (requires simulation or connected wallet)",
      deprecated: "Wrap the command in `switch --as <address> ( … )` instead.",
    },
    { name: "gas", type: "number", description: "Gas limit" },
    {
      name: "max-fee-per-gas",
      type: "number",
      description: "Max fee per gas (EIP-1559)",
    },
    {
      name: "max-priority-fee-per-gas",
      type: "number",
      description: "Max priority fee per gas (EIP-1559)",
    },
    {
      name: "nonce",
      type: "number",
      description: "Transaction nonce override",
    },
  ],
  async run(_module, { to }, { opts, report }) {
    const data = opts.data as `0x${string}` | RuntimeValue | undefined;

    if (!to && !data) {
      throw new ErrorException(
        "send requires <to> or --data (use the `deploy` command for contract creation with address binding)",
      );
    }

    if (!to && (isRuntimeValue(opts.value) || isRuntimeValue(data)))
      throw new ErrorException(
        "plain CREATE deployments cannot be smart-batched",
      );
    const symbolic =
      isRuntimeValue(to) || isRuntimeValue(opts.value) || isRuntimeValue(data);
    const action: TransactionAction = symbolic
      ? smartRawAction(
          to,
          data ?? "0x",
          isRuntimeValue(opts.value)
            ? opts.value
            : nativeValue(opts.value ?? 0),
        )
      : {};
    if (to && !symbolic) action.to = to;
    if (!symbolic && data && data !== "0x") action.data = data as `0x${string}`;

    if (!symbolic && opts.value !== undefined) {
      action.value = nativeValue(opts.value);
    }
    if (opts.from) {
      action.from = opts.from;
    }
    if (opts.gas !== undefined) {
      action.gas = BigInt(opts.gas);
    }
    if (opts["max-fee-per-gas"] !== undefined) {
      action.maxFeePerGas = BigInt(opts["max-fee-per-gas"]);
    }
    if (opts["max-priority-fee-per-gas"] !== undefined) {
      action.maxPriorityFeePerGas = BigInt(opts["max-priority-fee-per-gas"]);
    }
    if (opts.nonce !== undefined) {
      action.nonce = Number(opts.nonce);
    }

    const sent =
      opts.value === undefined
        ? "data"
        : words.amount(
            zeroAddress,
            isRuntimeValue(opts.value) ? opts.value : nativeValue(opts.value),
          );
    return report
      .task(
        to
          ? words`Send ${sent} to ${words.or(to, "an account")}`
          : "Deploy a contract",
      )
      .send("send", action, { noun: "transfer" });
  },
});
