import {
  defineCommand,
  ErrorException,
  passOn,
  validateArgType,
  wholeBytes,
} from "@evmcrispr/sdk";
import type Sim from "..";
import { rpcPrefix } from "../lib/modes";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "set-code",
  description: "Set the bytecode at an address in a fork simulation.",
  batchable: false,
  args: [
    {
      name: "address",
      type: "string",
      description: "Contract or account address",
    },
    { name: "bytecode", type: "string", description: "New bytecode to set" },
  ],
  async run(
    module: Sim,
    { address: { value: address }, bytecode: { value: bytecode } },
  ) {
    if (!module.mode) {
      throw new ErrorException("set-code can only be used inside a fork block");
    }

    validateArgType("address", address, "address");
    return passOn([
      {
        type: "rpc",
        method: `${rpcPrefix(module.mode)}_setCode`,
        params: [address, wholeBytes(bytecode)],
      },
    ]);
  },
});
