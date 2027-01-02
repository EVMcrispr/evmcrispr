import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import { custom, encodeAbiParameters } from "viem";
import { createEvml, Interpreter } from "../../packages/core/src";

/** What a definition asks of the chain, with nothing read before: only what
 *  its body reads, all of it at one block. */
const ACL = resolve(import.meta.dir, "../../modules/acl/src/index.ts");
const ME = "0x1111111111111111111111111111111111111111";
const C = "0x2222222222222222222222222222222222222222";

async function requests(script: string): Promise<string[]> {
  const asked: string[] = [];
  const chain = custom(
    {
      request: async ({ method }: { method: string }) => {
        asked.push(method);
        if (method === "eth_getBlockByNumber")
          return {
            number: "0x9",
            hash: `0x${"cd".repeat(32)}`,
            timestamp: "0x1",
            transactions: [],
          };
        if (method === "eth_call")
          return encodeAbiParameters(
            [{ type: "address" }, { type: "uint48" }],
            [ME, 7],
          );
        throw new Error(`unexpected request: ${method}`);
      },
    },
    { retryCount: 0 },
  );
  const evml = createEvml({
    account: ME,
    chainId: 1,
    transports: { 1: chain },
  }).use({ name: "acl", load: () => import(ACL) });
  await new Interpreter(evml.registry, evml.config).interpret(
    script,
    async () => ({}) as never,
  );
  return asked;
}

const READ = ["eth_getBlockByNumber", "eth_call"];

describe("the requests of", () => {
  for (const [what, script, expected] of [
    ["local math", "print @num(1 + 2)", []],
    [
      "local math in a definition",
      "def @double! [x!: number] number @calc!($x! * 2)\nprint @double(21)",
      [],
    ],
    [
      "an assertion that is only compiled",
      `load acl\nbatch !(\n  exec ${C} "f()"\n  assert [@acl:owner!(${C}) == @me]\n)`,
      [],
    ],
    ["a read", `load acl\nprint @acl:owner(${C})`, READ],
    [
      "one value of a pair, compared",
      `load acl\nprint @bool(@acl:pendingDefaultAdmin(${C}) == @me)`,
      READ,
    ],
    [
      "a read through a definition",
      `load acl\ndef @o! [c!: address] address @acl:owner!($c!)\nprint @o(${C})`,
      READ,
    ],
  ] as [string, string, string[]][])
    it(what, async () => expect(await requests(script)).toEqual(expected));

  it("two reads, which are of the same block", async () => {
    const asked = await requests(
      `load acl\nprint @acl:owner(${C})\nprint @acl:owner(${C})`,
    );
    expect(asked.filter((m) => m === "eth_getBlockByNumber")).toHaveLength(1);
  });
});
