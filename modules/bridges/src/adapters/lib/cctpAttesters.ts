import { ErrorException } from "@evmcrispr/sdk";
import type { Address, Hex } from "viem";
import { concatHex, keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/** Circle has a handful. */
export const MAX_ATTESTERS = 32;

/** One that stands for Circle's on a fork. Its key comes from the index. */
export interface MockAttester {
  index: number;
  address: Address;
}

const signer = (index: number) =>
  privateKeyToAccount(keccak256(toHex(`mock attester ${index}`)));

/** As many as the transmitter asks for, in the order it wants them: its
 *  threshold stays, so a real attestation still works on the fork. */
export function mockAttesters(threshold: bigint): MockAttester[] {
  if (threshold > BigInt(MAX_ATTESTERS))
    throw new ErrorException(
      `the transmitter asks for ${threshold} signatures, and a simulation makes ${MAX_ATTESTERS} at most`,
    );
  return Array.from({ length: Number(threshold) }, (_, index) => ({
    index,
    address: signer(index).address,
  })).sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1));
}

/** The attestation of `message`, signed by all of them in order. */
export async function signMessage(
  attesters: readonly MockAttester[],
  message: Hex,
): Promise<Hex> {
  const hash = keccak256(message);
  return concatHex(
    await Promise.all(
      attesters.map(({ index }) => signer(index).sign({ hash })),
    ),
  );
}
