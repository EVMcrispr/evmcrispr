import {
  applyTransactionOptions,
  defineCommand,
  encodeAction,
  functionName,
  phrase,
  tokenAmount,
  transactionFeeOpts,
  transactionValue,
  unwrap,
} from "@evmcrispr/sdk";
import { zeroAddress } from "viem";
import type Std from "..";
import { fromOpt, nonceOpt } from "../utils/transaction-options";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "exec",
  description:
    "Call a contract function, encoding the arguments from its signature.",
  args: [
    {
      name: "contractAddress",
      runtime: true,
      type: "address",
      description: "Target contract address",
    },
    {
      name: "signature",
      type: "write-abi",
      description: 'Function signature (e.g. `"transfer(address,uint256)"`)',
    },
    {
      name: "params",
      runtime: true,
      type: "any",
      description: "Arguments matching the signature types",
      rest: true,
    },
  ],
  opts: [
    {
      name: "value",
      runtime: true,
      type: "number",
      description: "ETH to send with the call (in wei)",
    },
    fromOpt,
    ...transactionFeeOpts,
    nonceOpt,
  ],
  async run(
    _module: Std,
    { contractAddress: contractAddressArg, signature, params },
    { opts, report },
  ) {
    const contractAddress = unwrap(contractAddressArg);

    const value = transactionValue(opts.value);
    const execAction = encodeAction(contractAddress, signature, params, {
      value,
    });
    applyTransactionOptions(execAction, opts);
    const sent =
      value === undefined
        ? ""
        : phrase(" with $amount", {
            amount: tokenAmount(zeroAddress, value),
          });
    return report
      .task(
        phrase("Call $fn on $contract$sent", {
          fn: functionName(signature),
          contract: contractAddress,
          sent,
        }),
      )
      .send("make the call", execAction, { noun: "call" });
  },
});
