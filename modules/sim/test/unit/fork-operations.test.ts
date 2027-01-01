import "../setup";
import { afterAll, describe, expect, it } from "bun:test";
import {
  type Action,
  addNative,
  addToken,
  defineCommand,
  defineModule,
  passOn,
  writeStorage,
} from "@evmcrispr/sdk";
import { evml } from "@evmcrispr/test-utils/evml";
import { type Address, erc20Abi, http, toHex } from "viem";
import { stubNode } from "../fixtures/stub-node";

// What a module may ask of a fork that no transaction could do.

const FROM: Address = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
const HOLDER: Address = "0x3333333333333333333333333333333333333333";
/** `balanceOf(a)` is what the mapping at slot 0 holds for `a`. */
const TOKEN: Address = "0x4444444444444444444444444444444444444444";

const node = stubNode({
  [FROM]: { balance: 10n ** 19n },
  [HOLDER]: { balance: 5n },
  [TOKEN]: { code: "0x6004355f5260405f20545f5260205ff3" },
});
afterAll(() => node.stop());

const seen: unknown[] = [];
const does = (actions: () => Action[]) =>
  defineCommand({
    name: "does",
    description: "Changes a fork",
    args: [],
    batchable: false,
    run: async () => passOn(actions()),
  });
const commands = {
  // Both are made before either is run: each adds to what is there by then.
  credit: does(() => [
    addToken(TOKEN, HOLDER, 5n),
    addToken(TOKEN, HOLDER, 7n),
    addNative(HOLDER, 10n),
    addNative(HOLDER, 10n),
  ]),
  write: does(() => [writeStorage(TOKEN, toHex(9, { size: 32 }), 42n)]),
  nowhere: does(() => [addToken(HOLDER, HOLDER, 1n)]),
  look: defineCommand({
    name: "look",
    description: "Notes what the fork holds",
    args: [],
    async run(module) {
      const client = await module.getClient();
      seen.push(
        await client.readContract({
          address: TOKEN,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [HOLDER],
        }),
        await client.getBalance({ address: HOLDER }),
        BigInt(
          (await client.getStorageAt({
            address: TOKEN,
            slot: toHex(9, { size: 32 }),
          }))!,
        ),
      );
    },
  }),
};
evml.use({
  name: "forkops",
  load: async () => ({
    default: defineModule({
      name: "forkops",
      commands: Object.fromEntries(
        Object.entries(commands).map(([name, command]) => [
          name,
          { load: async () => ({ default: command }) },
        ]),
      ) as never,
    }),
  }),
} as never);
const script = (...lines: string[]) =>
  evml
    .with({ account: FROM, chainId: 100, transports: { 100: http(node.url) } })
    .script(["load forkops", ...lines].join("\n"));

for (const using of ["revm", "ethereumjs"] as const)
  describe(`what a module does to a fork (${using})`, () => {
    it("adds to the balances it finds when it is run, and writes storage", async () => {
      seen.length = 0;
      const result = await script(
        "forkops:credit",
        "forkops:write",
        "forkops:look",
      ).simulate({ using });
      expect(result.error).toBeUndefined();
      expect(seen).toEqual([12n, 25n, 42n]);
    });

    it("says which token it could not credit", async () => {
      const result = await script("forkops:nowhere").simulate({ using });
      expect(result.error).toContain(HOLDER);
    });
  });

it("is never asked of a real chain", async () => {
  const before = node.asked.length;
  await expect(
    script("forkops:credit").execute({
      account: { address: FROM },
      getChainId: async () => 100,
    } as never),
  ).rejects.toThrow("only a simulation");
  expect(
    node.asked.slice(before).some(({ method }) => /set|deal/i.test(method)),
  ).toBe(false);
});
