import "../setup";
import { describe, expect, it } from "bun:test";
import { getContractAddress, keccak256, toFunctionSelector } from "viem";
import {
  frameAccountAbi,
  frameAccountFactoryAbi,
  frameSponsorAbi,
} from "../../src/abi";
import { accountContracts } from "../../src/addresses";
import {
  CODEHASHES,
  compileFrameContract,
  type FrameContract,
} from "../../src/bytecode";

/** An ABI without what parseAbi leaves out: internal types, empty names,
 *  and `indexed` or `anonymous` when false. */
const plain = (abi: readonly unknown[]): unknown =>
  JSON.parse(
    JSON.stringify(abi, (key, value) =>
      key === "internalType" ||
      (key === "name" && value === "") ||
      ((key === "anonymous" || key === "indexed") && value === false)
        ? undefined
        : value,
    ),
  );

describe("frame > contracts", () => {
  it("each contract compiles to its pinned codehash, with its ABI", async () => {
    const abis: Record<FrameContract, readonly unknown[]> = {
      FrameAccount: frameAccountAbi,
      FrameAccountHegota: frameAccountAbi,
      FrameAccountFactory: frameAccountFactoryAbi,
      FrameSponsor: frameSponsorAbi,
      FrameSponsorHegota: frameSponsorAbi,
    };
    for (const name of Object.keys(CODEHASHES) as FrameContract[]) {
      const { abi, bytecode } = await compileFrameContract(name);
      expect(keccak256(bytecode), name).toBe(CODEHASHES[name]);
      expect(plain(abi), name).toEqual(plain(abis[name]));
    }
    // The first run downloads the compiler.
  }, 120_000);

  it("each network's contracts are deployed where they are predicted", async () => {
    for (const chainId of [81412, 3151908]) {
      const contracts = accountContracts(chainId);
      const [implementation, factory] = (
        await contracts.deploymentTransactions()
      ).map(({ to, data }) =>
        getContractAddress({
          opcode: "CREATE2",
          from: to,
          salt: data.slice(0, 66) as `0x${string}`,
          bytecode: `0x${data.slice(66)}`,
        }),
      );
      expect(implementation).toBe(contracts.implementation);
      expect(factory).toBe(contracts.factory);
    }
    expect(accountContracts(81412).implementation).not.toBe(
      accountContracts(3151908).implementation,
    );
  }, 120_000);

  it("the ABIs expose the spec's functions", () => {
    const selectors = (abi: readonly { type: string }[]) =>
      abi
        .filter((i) => i.type === "function")
        .map((i) => toFunctionSelector(i as never));
    const account = selectors(frameAccountAbi);
    for (const signature of [
      "verify(uint8)",
      "execute(bytes32,bytes)",
      "executeFromExecutor(bytes32,bytes)",
      "installModule(uint256,address,bytes)",
      "isValidSignature(bytes32,bytes)",
      "accountId()",
      "owner()",
    ])
      expect(account).toContain(toFunctionSelector(signature));
    expect(account).toContain("0xb2225351");
    expect(selectors(frameSponsorAbi)).toContain("0xfc735e99");
  });
});
