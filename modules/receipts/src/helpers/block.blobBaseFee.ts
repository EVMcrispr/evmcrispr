import {
  blobFeeFromHistory,
  defineHelper,
  ErrorException,
  Num,
} from "@evmcrispr/sdk";
import { encodeOperator, opsCall } from "@evmcrispr/sdk/onchain";
import { maxUint256, numberToHex } from "viem";
import type Receipts from "..";
import {
  blobBaseFeeUpdateFraction,
  hasBlobSchedule,
} from "../utils/blobSchedule";
import { blockClientFor, resolveBlock } from "../utils/blockContext";

/** EIP-4844 blob base fee floor. The DENOMINATOR is not a constant — it
 *  changes at Cancun, Prague and each BPO fork — so it is looked up per chain
 *  and block in ../utils/blobSchedule. */
const MIN_BLOB_BASE_FEE = 1n;

/**
 * The EIP-4844 `fake_exponential(factor, numerator, denominator)`:
 * an integer-only Taylor expansion of `factor * e**(numerator/denominator)`.
 * A sealed block's blob base fee is
 * `fake_exponential(1, excessBlobGas, <the fork's denominator>)`.
 */
function fakeExponential(
  factor: bigint,
  numerator: bigint,
  denominator: bigint,
): bigint {
  let i = 1n;
  let output = 0n;
  let accum = factor * denominator;
  while (accum > 0n) {
    output += accum;
    if (output / denominator > maxUint256)
      throw new ErrorException("block blob fee exceeds uint256");
    accum = (accum * numerator) / (denominator * i);
    i += 1n;
  }
  return output / denominator;
}

export default defineHelper({
  name: "block.blobBaseFee",
  batchable: false,
  description:
    "Blob base fee in wei for the current or a specified block. Blocks predating EIP-4844 have no blob fee.",
  compileDescription: "Reads the block being written, and takes no arguments.",
  facesDiffer:
    "off-chain it reads a block that is sealed, and on-chain the one being written",
  returnType: "number",
  args: [
    {
      name: "block",
      type: ["number", "string"],
      optional: true,
      description: "Block number or tag (default: latest)",
    },
    {
      name: "chain",
      type: "chain",
      optional: true,
      description: "Chain to look on (default: current chain)",
    },
  ],
  async run(module: Receipts, { block, chain: chainArg }) {
    const chain = chainArg?.toString();

    // No block address: the node's own view (the eth_blobBaseFee RPC).
    if (block === undefined) {
      const { client } = await blockClientFor(module, chain);
      return Num(await client.getBlobBaseFee());
    }
    const sealed = await resolveBlock(module, block, chain);
    if (sealed.excessBlobGas === undefined || sealed.excessBlobGas === null) {
      throw new ErrorException(
        `block ${sealed.number} predates EIP-4844 and carries no excess blob gas`,
      );
    }
    const { chainId, client } = await blockClientFor(module, chain);
    if (!hasBlobSchedule(chainId)) {
      // A one-wei floor is not universal. Only the block's own price
      // can answer here, even when there was no excess blob gas.
      if (sealed.hash === null || sealed.number === null)
        throw new ErrorException("no sealed block for a historical blob fee");
      const history = await client.request({
        method: "eth_feeHistory",
        params: ["0x1", numberToHex(sealed.number), []],
      });
      const fee = blobFeeFromHistory(history, sealed.number);
      if (fee === undefined)
        throw new ErrorException(
          `no blob fee for block ${sealed.number} in the node's fee history`,
        );
      return Num(fee);
    }
    if (sealed.excessBlobGas < 0n)
      throw new ErrorException("block has negative excess blob gas");
    return Num(
      fakeExponential(
        MIN_BLOB_BASE_FEE,
        sealed.excessBlobGas,
        blobBaseFeeUpdateFraction(chainId, sealed.timestamp),
      ),
    );
  },
  compile: async (ctx, node) => {
    if (node.args.length > 0)
      throw new ErrorException("@block.blobBaseFee! takes no arguments");
    return opsCall(ctx, encodeOperator("blobBaseFee"), "uint256");
  },
});
