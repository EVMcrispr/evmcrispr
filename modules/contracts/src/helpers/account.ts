import type { Address } from "@evmcrispr/sdk";
import {
  chainLabel,
  classifyAddress,
  clientFor,
  defineHelper,
  ErrorException,
  resolveChainId,
} from "@evmcrispr/sdk";
import type Contracts from "..";
import { renderAccountSummary } from "../utils/renderAccountSummary";

export default defineHelper<Contracts>({
  name: "account",
  batchable: false,
  experimental: true,
  description:
    "Human-readable summary of an address: EOA / contract / EIP-7702-delegated EOA, verified contract name, proxy implementation, ENS name, balance and tx count.",
  returnType: "string",
  args: [
    { name: "address", type: "address", description: "Address to inspect" },
    {
      name: "chain",
      type: "chain",
      optional: true,
      description: "Chain to look on (default: current chain)",
    },
  ],
  async run(module, { address, chain }) {
    const chainId =
      chain !== undefined ? resolveChainId(chain) : await module.getChainId();
    const client = await clientFor(module, chainId);
    const info = await classifyAddress(address as Address, client, chainId);
    if (!info) {
      throw new ErrorException(`invalid address ${address}`);
    }
    if (info.kind === "unknown")
      throw new ErrorException(
        `${chainLabel(chainId)} did not answer what ${address} is, try again`,
      );
    return renderAccountSummary(info, chainId);
  },
});
