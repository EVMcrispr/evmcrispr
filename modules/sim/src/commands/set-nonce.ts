import { defineCommand, ErrorException, Num, passOn } from "@evmcrispr/sdk";
import { numberToHex } from "viem";
import type Sim from "..";
import { rpcPrefix } from "../lib/modes";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "set-nonce",
  description:
    "Set the nonce of an account in a fork simulation: the one its next transaction has.",
  batchable: false,
  args: [
    {
      name: "address",
      type: "address",
      description: "Contract or account address",
    },
    { name: "nonce", type: "number", description: "Next nonce" },
  ],
  async run(module: Sim, { address: { value: address }, nonce }) {
    if (!module.mode) {
      throw new ErrorException(
        "set-nonce can only be used inside a fork block",
      );
    }
    const prefix = rpcPrefix(module.mode);
    if (prefix === "tenderly")
      throw new ErrorException("set-nonce does not work on a Tenderly fork");
    const next = Num(nonce).toBigInt();
    if (next < 0n) throw new ErrorException("a nonce cannot be negative");

    return passOn([
      {
        type: "rpc",
        method: `${prefix}_setNonce`,
        params: [address, numberToHex(next)],
      },
    ]);
  },
});
