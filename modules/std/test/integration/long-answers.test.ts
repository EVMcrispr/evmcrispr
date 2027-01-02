import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { defineModule } from "@evmcrispr/sdk";
import { defineValueHelper, eq, read, when } from "@evmcrispr/sdk/onchain";
import type { AssertionAction } from "@evmcrispr/sdk/onchain/compiler";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Address,
  createPublicClient,
  decodeAbiParameters,
  type Hex,
  http,
  numberToHex,
  type PublicClient,
  parseAbi,
} from "viem";
import { installAssertionsCore } from "../../../../packages/test-utils/src/onchain/install";
import { installConstantMock } from "../../../../packages/test-utils/src/onchain/mock";

// A target that answers with more words than it declares. Solidity reads the
// first ones and leaves the rest. The core puts what a read answers into the
// next call as it comes, so the rest must be cut, or it takes the place of the
// arguments that follow. A dedicated, unforked EVM runs the pinned bytecode.

let anvil: LocalNode;
let client: PublicClient;
let transport: ReturnType<typeof http>;
const tag = createEvml();
for (const name of ["lang", "proxies", "safe", "token", "vault"])
  tag.use({
    name,
    load: () => import(`../../../${name}/src/index.ts`),
  } as never);

// `@pick:either!(flag a b)`: what `a` answers if `flag` answers 6, and else `b`.
const abi = parseAbi([
  "function n() view returns (uint256)",
  "function who() view returns (address)",
]);
const either = defineValueHelper({
  name: "either",
  returnType: "address",
  args: ["flag", "a", "b"].map((name) => ({ name, type: "address" as const })),
  value: ({ flag, a, b }) =>
    when(
      eq(read(flag, abi, "n"), 6n),
      read(a, abi, "who"),
      read(b, abi, "who"),
    ),
});
const load = async () => ({ default: either });
tag.use({
  name: "pick",
  load: async () => ({
    default: defineModule({
      name: "pick",
      commands: {},
      helpers: {
        either: { load },
        "either!": { load, onchain: true },
      } as never,
    }),
  }),
} as never);

const words = (...vs: bigint[]): Hex =>
  `0x${vs.map((v) => numberToHex(v, { size: 32 }).slice(2)).join("")}`;
const at = (n: number): Address => numberToHex(0xd2000000 + n, { size: 20 });
const [LONG, EXACT, SECOND, NOTHING, THIRD, DIRTY] = [1, 2, 3, 4, 5, 6].map(at);
const OWNER = "0x0000000000000000000000000000000000000006";

async function compile(line: string): Promise<AssertionAction> {
  const actions = await new Interpreter(tag.registry, {
    chainId: 1,
    transports: { 1: transport },
  }).interpret(line);
  return actions[0] as AssertionAction;
}

async function holds(line: string): Promise<boolean> {
  const action = await compile(line);
  try {
    await client.call({ to: action.to, data: action.data });
    return true;
  } catch {
    return false;
  }
}

beforeAll(async () => {
  anvil = await startNode(["--chain-id", "1"]);
  transport = http(anvil.url, { retryCount: 0 });
  client = createPublicClient({ transport });
  await installAssertionsCore(client);
  await installConstantMock(client, LONG, words(6n, 1n, 2n));
  await installConstantMock(client, EXACT, words(6n));
  await installConstantMock(client, NOTHING, "0x");
  await installConstantMock(client, DIRTY, words((1n << 160n) + 6n));
  // Answers its second argument, whatever the function:
  // CALLDATACOPY(0, 0x24, 0x20); RETURN(0, 0x20)
  await client.request({
    method: "anvil_setCode",
    params: [SECOND, "0x6020602460003760206000f3"],
  } as never);
  // Answers the word after two, whatever the function.
  await client.request({
    method: "anvil_setCode",
    params: [THIRD, "0x6020604460003760206000f3"],
  } as never);
});
afterAll(() => anvil?.kill());

const n = (from: Address, type = "uint256") => `${from}::!{n()(${type})}`;

it("checks both bounds of a signed read passed as a narrower unsigned argument", async () => {
  const signed = at(7);
  // SECOND returns its second word without validating the ABI. A caller
  // that drops either check would receive 77 even for an invalid first word.
  const action = await compile(
    `assert [${SECOND}::!{f(uint8,uint256)(uint256) ${n(signed, "int256")} 77} == 77]`,
  );
  for (const value of [0n, 255n, 256n, -1n]) {
    await installConstantMock(
      client,
      signed,
      words(BigInt.asUintN(256, value)),
    );
    const call = client.call({ to: action.to, data: action.data });
    if (value >= 0n && value <= 255n) await call;
    else await expect(call).rejects.toThrow();
  }
});

describe("an answer longer than its declared type", () => {
  for (const [name, from] of [
    ["exact", EXACT],
    ["long", LONG],
  ] as const) {
    for (const type of ["uint256", "int256", "uint8"]) {
      it(`is one operand of an operation (${name}, ${type})`, async () => {
        const v = n(from, type);
        expect(await holds(`assert [@calc!(${v} + 10) == 16] "m"`)).toBe(true);
        expect(await holds(`assert [@calc!(${v} * ${v}) == 36] "m"`)).toBe(
          true,
        );
        expect(await holds(`assert [@calc!(100 - ${v}) == 94] "m"`)).toBe(true);
        expect(await holds(`assert [${v} != 1] "m"`)).toBe(true);
        expect(await holds(`assert [${v} != 6] "m"`)).toBe(false);
        expect(await holds(`assert [${v} < ${n(EXACT, type)}] "m"`)).toBe(
          false,
        );
      });
    }

    for (const [type, argument] of [
      ["uint256", "uint256"],
      ["bytes32", "bytes32"],
      ["address", "address"],
      ["uint8", "uint8"],
      ["uint8", "uint256"],
      ["uint256", "uint8"],
    ]) {
      it(`is one argument of a call (${name}, ${type} as ${argument})`, async () => {
        expect(
          await holds(
            `assert [${SECOND}::!{f(${argument},uint256)(uint256) ${n(from, type)} 77} == 77] "m"`,
          ),
        ).toBe(true);
      });
    }

    it(`stays one word through a branch and a fallback (${name})`, async () => {
      const v = n(from);
      const flag = `${n(EXACT)} > 0`;
      expect(
        await holds(
          `assert [@calc!(@ifElse!(${flag} ? ${v} : 3) + 10) == 16] "m"`,
        ),
      ).toBe(true);
      expect(
        await holds(`assert [@calc!(@orElse!(${v} 3) + 10) == 16] "m"`),
      ).toBe(true);
    });

    it(`stays one word through a definition (${name})`, async () => {
      expect(
        await holds(
          `def @f! [c!: address] uint256 $c!::{n()(uint256)}\nassert [@calc!(@f!(${from}) + 10) == 16] "m"`,
        ),
      ).toBe(true);
    });

    it(`stays one word when a helper reads it (${name})`, async () => {
      const passed = (load: string, read: string) =>
        holds(
          `load ${load}\nassert [${SECOND}::!{f(address,uint256)(uint256) ${read} 77} == 77] "m"`,
        );
      expect(await passed("vault", `@vault:share!(${from})`)).toBe(true);
      expect(await passed("proxies", `@proxies:implementation!(${from})`)).toBe(
        true,
      );
      expect(
        await holds(
          `load token\nassert [@calc!(@token:decimals!(${from}) + 10) == 16] "m"`,
        ),
      ).toBe(true);
      expect(
        await holds(
          `load safe\nassert [@calc!(@safe:nonce!(${from}) + @safe:threshold!(${from})) == 12] "m"`,
        ),
      ).toBe(true);
    });
  }

  it("is a list of the length it declares", async () => {
    const sum = `load lang\nassert @lang:sum!(${n(LONG, "uint256[2]")})`;
    expect(await holds(`${sum} == 7 "m"`)).toBe(true);
    expect(await holds(`${sum} != 7 "m"`)).toBe(false);
  });

  it("does not move the argument after a list or a tuple of a fixed size", async () => {
    for (const type of ["uint256[2]", "(uint256,uint256)", "(address,uint8)"]) {
      const given = `${THIRD}::!{f(${type},uint256)(uint256) ${n(LONG, type)} 77}`;
      expect(await holds(`assert [${given} == 77] "m"`)).toBe(true);
    }
  });

  it("is judged by its first word, without another hop", async () => {
    const line = `assert [${n(LONG)} == 6] "m"`;
    expect(await holds(line)).toBe(true);
    expect(await holds(`assert [${n(LONG)} == 1] "m"`)).toBe(false);
    const { param } = (await compile(line)).compiled;
    const [target] = decodeAbiParameters(
      [{ type: "address" }, { type: "bytes" }],
      param.paramData,
    );
    expect(target.toLowerCase()).toBe(LONG);
  });

  it("does not make up for one that answers nothing", async () => {
    expect(
      await holds(`assert [@calc!(${n(NOTHING)} + ${n(LONG)}) == 7] "m"`),
    ).toBe(false);
  });

  it("is one address when it is chosen from two, and a valid one", async () => {
    const e = (...from: Address[]) => `@pick:either!(${from.join(" ")})`;
    const given = `${SECOND}::!{f(address,uint256)(uint256) ${e(LONG, LONG, DIRTY)} 77}`;
    expect(
      await holds(
        `load pick\nassert [${e(LONG, LONG, DIRTY)} == ${OWNER}] "m"`,
      ),
    ).toBe(true);
    expect(
      await holds(
        `load pick\nassert [${e(DIRTY, DIRTY, LONG)} == ${OWNER}] "m"`,
      ),
    ).toBe(true);
    expect(await holds(`load pick\nassert [${given} == 77] "m"`)).toBe(true);
    for (const op of ["==", "!="])
      expect(
        await holds(
          `load pick\nassert [${e(EXACT, DIRTY, LONG)} ${op} ${OWNER}] "m"`,
        ),
      ).toBe(false);
  });

  it("is not an address when it does not fit one, whatever it is compared with", async () => {
    for (const [mod, helper] of [
      ["vault", "share"],
      ["proxies", "implementation"],
    ])
      for (const [from, equal, other] of [
        [LONG, true, false],
        [DIRTY, false, false],
      ] as const) {
        const line = `load ${mod}\nassert @${mod}:${helper}!(${from})`;
        expect(await holds(`${line} == ${OWNER} "m"`)).toBe(equal);
        expect(await holds(`${line} != ${OWNER} "m"`)).toBe(other);
      }
  });

  it("is an address to read from", async () => {
    expect(await holds(`assert [${n(LONG, "address")} == ${OWNER}] "m"`)).toBe(
      true,
    );
  });
});
