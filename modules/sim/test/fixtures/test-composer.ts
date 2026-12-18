import type { CommandImportMap } from "@evmcrispr/sdk";
import { defineModule, ErrorException } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { toHex } from "viem";
import type { ForkComposer } from "../../src/lib/composer";

/**
 * A module whose fork composer stands for a cross-chain protocol: a call to
 * BLOCK_GATED succeeds only in a block where something already wrote the
 * block number into it (as an EEZ proxy needs its entries in the block of
 * the call), and the composer leaves a mark on another chain's fork.
 */

export const BLOCK_GATED =
  "0x00000000000000000000000000000000000b10c6" as const;

/**
 * Empty calldata stores NUMBER at slot 0; any other calldata reverts unless
 * slot 0 holds the current block number.
 *
 *   CALLDATASIZE PUSH1 9 JUMPI NUMBER PUSH1 0 SSTORE STOP
 *   JUMPDEST PUSH1 0 SLOAD NUMBER EQ PUSH1 22 JUMPI PUSH1 0 DUP1 REVERT
 *   JUMPDEST STOP
 */
export const BLOCK_GATED_BYTECODE =
  "0x3660095743600055005b6000544314601657600080fd5b00";

/** Where the composer leaves its mark on the other chain's fork. */
export const MARKED: Address = "0x00000000000000000000000000000000000a11ce";
export const MARK = 777n;
/** The operator's account, sending what the composer puts before. */
export const OPERATOR: Address = "0x000000000000000000000000000000000000093e";
/** The chain the composer reaches into. */
export const FAR_CHAIN = 1;

export const testComposer: ForkComposer = {
  id: "test-composer",
  async compose(tx, ctx) {
    if (tx.to?.toLowerCase() !== BLOCK_GATED) return undefined;
    const alone = await ctx.trial([], tx);
    if (!alone.error)
      throw new ErrorException("the gated call should fail on its own");
    await ctx.onFork(FAR_CHAIN, (fork) =>
      fork.rpc("anvil_setBalance", [MARKED, toHex(MARK)]),
    );
    const before = [{ from: OPERATOR, to: BLOCK_GATED, data: "0x" as const }];
    const together = await ctx.trial(before, tx);
    if (together.error)
      throw new ErrorException(`the composed call fails: ${together.error}`);
    return before;
  },
};

const commands: CommandImportMap = {};

export default class TestComposer extends defineModule(
  "testcomposer",
  commands,
  undefined,
  {},
) {
  readonly forkComposer = testComposer;
}
