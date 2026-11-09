import type { Address, Task } from "@evmcrispr/sdk";
import { chainLabel, ErrorException } from "@evmcrispr/sdk";
import type { Hex } from "viem";
import type Frames from ".";
import { chains } from "./chains";

/**
 * The chains the frame contracts work on: the public alt-mempool devnet
 * (1337) and the two local devnets of scripts/frame-devnet.ts (`framesQuick`,
 * `framesMining`; see chains.ts).
 */
export const FRAME_CHAIN_IDS: readonly number[] = [
  1337,
  ...chains.map((c) => c.id),
];
export const DEPLOY_GAS = 6_000_000n;

/** The current chain, refused unless the frame contracts work on it. */
export async function frameChainId(module: Frames): Promise<number> {
  const chainId = await module.getChainId();
  if (!FRAME_CHAIN_IDS.includes(chainId))
    throw new ErrorException(
      `frame accounts only work on the alt-mempool devnet, ${chains.map((c) => `the ${c.name}`).join(" and ")}, not ${chainLabel(chainId)}: switch to one first.`,
    );
  return chainId;
}

/**
 * The current chain, refused unless transactions sent on it are mined: a
 * frame chain other than the quick devnet, which admits transactions but
 * never includes them.
 */
export async function sendingChainId(module: Frames): Promise<number> {
  const chainId = await frameChainId(module);
  const quick = chains.find((c) => c.key === "framesQuick");
  if (chainId === quick?.id)
    throw new ErrorException(
      `the ${quick.name} never mines: a transaction sent on it is never included. Send on the Frames mining devnet instead ("switch framesMining").`,
    );
  return chainId;
}

/**
 * Deploy creation code now, as a step of `task`, and return the address the
 * receipt names (never a predicted one).
 */
export async function deployInline(
  task: Task,
  {
    chainId,
    initCode,
    value,
  }: { chainId: number; initCode: Hex; value: bigint },
): Promise<Address> {
  const receipt = await task.ask("deploy it", {
    data: initCode,
    value,
    gas: DEPLOY_GAS,
    chainId,
  });
  const address = (receipt as { contractAddress?: unknown }).contractAddress;
  if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address))
    throw new ErrorException("the deployment receipt has no contract address");
  return address as Address;
}
