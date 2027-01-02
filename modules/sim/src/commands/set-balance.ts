import {
  defineCommand,
  ErrorException,
  nativeValue,
  passOn,
} from "@evmcrispr/sdk";
import { numberToHex } from "viem";
import type Sim from "..";
import { rpcPrefix } from "../lib/modes";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "set-balance",
  description: "Set the ETH balance of an account in a fork simulation.",
  batchable: false,
  args: [
    {
      name: "address",
      type: "address",
      description: "Contract or account address",
    },
    { name: "amount", type: "number", description: "New balance in wei" },
  ],
  async run(module: Sim, { address: { value: address }, amount }) {
    if (!module.mode) {
      throw new ErrorException(
        "set-balance can only be used inside a fork block",
      );
    }

    return passOn([
      {
        type: "rpc",
        method: `${rpcPrefix(module.mode)}_setBalance`,
        params: [address, numberToHex(nativeValue(amount))],
      },
    ]);
  },
});
