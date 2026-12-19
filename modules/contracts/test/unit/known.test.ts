import { describe, expect, it } from "bun:test";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
  CORE_ADDRESS,
} from "@evmcrispr/sdk/onchain";
import {
  COLLECTIONS_ADDRESS,
  EXPRESSIONS_ADDRESS,
  OPERATIONS_ADDRESS,
} from "@evmcrispr/sdk/onchain/compiler";
import {
  getContractAddress,
  getCreate2Address,
  isAddressEqual,
  parseTransaction,
  recoverTransactionAddress,
} from "viem";
import { CREATE2_DEPLOYMENT } from "../../../safe/src/addresses";
import install from "../../src/commands/install";
import {
  isKnownSet,
  KNOWN_SET_DESCRIPTIONS,
  KNOWN_SETS,
  loadKnownSet,
} from "../../src/known";
import { ARACHNID_DEPLOYER } from "../../src/known/types";

describe("contracts:install's known sets", () => {
  it("names each set once, with a description", () => {
    expect(new Set(KNOWN_SETS).size).toBe(KNOWN_SETS.length);
    for (const set of KNOWN_SETS) {
      expect(isKnownSet(set)).toBe(true);
      expect(KNOWN_SET_DESCRIPTIONS[set].length).toBeGreaterThan(0);
    }
    expect(isKnownSet("uniswap")).toBe(false);
  });

  it("lists every set in the command's argument description", () => {
    expect(install.argDefs[0]!.description).toBe(
      `Sets to install: ${KNOWN_SETS.join(", ")}`,
    );
  });

  for (const set of KNOWN_SETS)
    it(`${set}: every contract lands at its address`, async () => {
      const { contracts } = await loadKnownSet(set);
      expect(contracts.length).toBeGreaterThan(0);
      for (const contract of contracts) {
        if (contract.kind === "create2") {
          const address = getCreate2Address({
            from: ARACHNID_DEPLOYER,
            salt: contract.salt,
            bytecode: contract.initCode,
          });
          expect(isAddressEqual(address, contract.address)).toBe(true);
          continue;
        }
        let previous = 0n;
        for (const transaction of contract.transactions) {
          const tx = parseTransaction(transaction.rawTransaction);
          // Valid on every chain: signed without a chain id, at nonce 0.
          expect(tx.chainId).toBeUndefined();
          expect(tx.nonce ?? 0).toBe(0);
          expect(tx.gas).toBe(BigInt(transaction.gas));
          expect(BigInt(transaction.gas)).toBeGreaterThan(previous);
          previous = BigInt(transaction.gas);
          const signer = await recoverTransactionAddress({
            serializedTransaction: transaction.rawTransaction as never,
          });
          expect(isAddressEqual(signer, contract.signer)).toBe(true);
          expect(
            isAddressEqual(
              getContractAddress({ from: signer, nonce: 0n }),
              contract.address,
            ),
          ).toBe(true);
        }
      }
    });

  // Each set is where the code that uses it looks for it.
  const addressesOf = async (set: Parameters<typeof loadKnownSet>[0]) =>
    (await loadKnownSet(set)).contracts.map((c) => c.address);

  it("puts the assertions contracts where the SDK reads them", async () => {
    expect(await addressesOf("assertions")).toEqual([
      CORE_ADDRESS,
      OPERATIONS_ADDRESS,
      COLLECTIONS_ADDRESS,
      EXPRESSIONS_ADDRESS,
    ]);
  });

  it("puts the smart-batch executor and its storage where the SDK calls them", async () => {
    expect(await addressesOf("smart-batches")).toEqual([
      COMPOSABLE_STORAGE_ADDRESS,
      COMPOSABLE_EXECUTOR_ADDRESS,
    ]);
  });

  it("puts Safe's contracts at the safe module's CREATE2 deployment", async () => {
    const { multiSendMissing: _, ...deployment } = CREATE2_DEPLOYMENT;
    expect((await addressesOf("safe")).sort()).toEqual(
      Object.values(deployment).sort(),
    );
  });
});
