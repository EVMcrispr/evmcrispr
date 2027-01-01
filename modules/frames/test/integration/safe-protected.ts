import {
  ERC7579_BATCH_MODE,
  ERC7579_SMART_ABI,
} from "@evmcrispr/sdk/onchain/compiler";
import type { ProofFrameRequest } from "@evmcrispr/viem-frames";
import {
  encodeAbiParameters,
  encodeFunctionData,
  parseAbiParameters,
} from "viem";
import { transfers } from "./native-fork";
import type { Route, setupSafe } from "./safe-fork";
import type { ProofSigner } from "./treasury-fork";

// The normal SDK selects single mode for one payment. This profile always
// uses the guarded batch helper, including for a single recipient.
export function protectedData(actions = transfers()) {
  const calls = actions.map(({ to, value }) => ({
    target: to,
    value,
    callData: "0x" as const,
  }));
  const payload = encodeAbiParameters(
    parseAbiParameters("(address target,uint256 value,bytes callData)[]"),
    [calls],
  );
  return encodeFunctionData({
    abi: ERC7579_SMART_ABI,
    functionName: "execute",
    args: [ERC7579_BATCH_MODE, payload],
  });
}

export async function protectedRequest(
  f: Awaited<ReturnType<typeof setupSafe>>,
  route: Route,
  actions = transfers(),
  keys?: ProofSigner[],
): Promise<ProofFrameRequest> {
  const request = await f.request(route, [], keys);
  return {
    ...request,
    frames: [
      ...request.frames,
      {
        mode: 2,
        flags: 0,
        target: f.wallet,
        valueWei: 0n,
        data: protectedData(actions),
        limits: { execution: 2_000_000n, state: 500_000n },
      },
    ],
  };
}
