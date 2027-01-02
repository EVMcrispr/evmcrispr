import type { TransactionAction } from "@evmcrispr/sdk";
import {
  applyTransactionOptions,
  defineCommand,
  ErrorException,
  phrase,
  tokenAmount,
  transactionFeeOpts,
  transactionValue,
  unwrap,
  wholeBytes,
} from "@evmcrispr/sdk";

import {
  isRuntimeValue,
  type Live,
  smartRawAction,
} from "@evmcrispr/sdk/onchain";
import { zeroAddress } from "viem";
import type Std from "..";
import { fromOpt, nonceOpt } from "../utils/transaction-options";

export default defineCommand({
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
    fromOpt,
    ...transactionFeeOpts,
    nonceOpt,
  ],
  async run(_module: Std, { to: toArg }, { opts, report }) {
    const to = unwrap(toArg);

    const data = unwrap(opts.data) as `0x${string}` | Live | undefined;

    if (typeof data === "string") wholeBytes(data);
    if (!to && (!data || data === "0x")) {
      throw new ErrorException(
        "send requires <to> or --data (use the `deploy` command for contract creation with address binding)",
      );
    }

    const value = transactionValue(opts.value);
    const live = isRuntimeValue(value) || isRuntimeValue(data);
    if (!to && live)
      throw new ErrorException(
        "plain CREATE deployments cannot be smart-batched",
      );

    const action: TransactionAction =
      isRuntimeValue(to) || live
        ? smartRawAction(to!, data ?? "0x", value ?? 0n)
        : {
            ...(to ? { to } : {}),
            ...(data && data !== "0x" ? { data } : {}),
            ...(value !== undefined ? { value } : {}),
          };
    applyTransactionOptions(action, opts);

    const sent = value === undefined ? "data" : tokenAmount(zeroAddress, value);
    return report
      .task(
        to
          ? phrase("Send $sent to $account", { sent, account: to })
          : "Deploy a contract",
      )
      .send("send", action, { noun: "transfer" });
  },
});
