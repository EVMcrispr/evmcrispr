import { describe, it } from "bun:test";
import { type Module, Num } from "@evmcrispr/sdk";
import {
  defineValueHelper,
  type Expression,
  read,
} from "@evmcrispr/sdk/onchain";
import { expect } from "@evmcrispr/test-utils";
import { pad, parseAbi, toHex } from "viem";
import { compounded, compoundedApr } from "../../src/utils/rates";

const RAY = 10n ** 27n;
const WAD = 10n ** 18n;
const A = "0x1111111111111111111111111111111111111111";
const abi = parseAbi(["function rate() view returns (uint256)"]);

/** What the plain face gives for a rate the protocol answers. */
const apy = async (
  growth: (rate: Expression) => Expression,
  rate: bigint,
  decimals: number,
): Promise<Num> => {
  const module = {
    types: {},
    getClient: async () => ({
      call: async () => ({ data: pad(toHex(rate)) }),
    }),
  } as unknown as Module;
  const helper = defineValueHelper({
    name: "it",
    args: [],
    value: () => growth(read(A, abi, "rate", [], { decimals })),
  });
  return Num(
    (await helper(
      module,
      { name: "it", args: [] } as never,
      {} as never,
    )) as Num,
  );
};

describe("Lending > rates > a ray APR", () => {
  it("converts a zero rate to zero APY", async () => {
    expect(String(await apy(compoundedApr, 0n, 27))).to.eq("0");
  });

  it("compounds a 5% APR to e^0.05 - 1, exactly and in ray", async () => {
    // Integer arithmetic throughout, so this is the exact word, not a
    // float that happens to round here.
    const got = await apy(compoundedApr, RAY / 20n, 27);
    expect(got.mul(Num(RAY)).toBigInt()).to.eq(51271096334354554994858640n);
    expect(Math.abs(Number(got) - (Math.E ** 0.05 - 1))).to.be.lessThan(1e-9);
  });

  it("survives triple-digit APRs without overflowing", async () => {
    const got = Number(await apy(compoundedApr, 10n * RAY, 27)); // 1000% APR
    expect(Math.abs(got - (Math.E ** 10 - 1)) / got).to.be.lessThan(1e-4);
  });
});

describe("Lending > rates > a wad rate per second", () => {
  it("converts a zero rate to zero APY", async () => {
    expect(String(await apy(compounded, 0n, 18))).to.eq("0");
  });

  it("compounds a rate equivalent to 5% APR", async () => {
    const got = await apy(compounded, WAD / 20n / 31_536_000n, 18);
    expect(Math.abs(Number(got) - (Math.E ** 0.05 - 1))).to.be.lessThan(1e-4);
  });
});
