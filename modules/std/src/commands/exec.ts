import {
  defineCommand,
  encodeAction,
  functionName,
  nativeValue,
  words,
} from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import { zeroAddress } from "viem";
import type Std from "..";

export default defineCommand<Std>({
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
  async run(_module, { contractAddress, signature, params }, { opts, report }) {
    const execAction = encodeAction(contractAddress, signature, params, {
      value:
        opts.value === undefined
          ? undefined
          : isRuntimeValue(opts.value)
            ? opts.value
            : nativeValue(opts.value),
    });

    if (opts.from) {
      execAction.from = opts.from;
    }

    if (opts.gas !== undefined) {
      execAction.gas = BigInt(opts.gas);
    }

    if (opts["max-fee-per-gas"] !== undefined) {
      execAction.maxFeePerGas = BigInt(opts["max-fee-per-gas"]);
    }

    if (opts["max-priority-fee-per-gas"] !== undefined) {
      execAction.maxPriorityFeePerGas = BigInt(
        opts["max-priority-fee-per-gas"],
      );
    }

    if (opts.nonce !== undefined) {
      execAction.nonce = Number(opts.nonce);
    }

    const { value } = opts;
    const sent =
      value === undefined
        ? ""
        : words` with ${words.amount(zeroAddress, isRuntimeValue(value) ? value : nativeValue(value))}`;
    return report
      .task(
        words`Call ${functionName(signature)} on ${words.or(contractAddress, "a contract")}${sent}`,
      )
      .send("make the call", execAction, { noun: "call" });
  },
});
