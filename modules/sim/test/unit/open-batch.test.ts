import "../setup";
import { afterAll, describe, expect, it } from "bun:test";
import {
  type Action,
  type BatchedAction,
  defineCommand,
  defineModule,
  ErrorException,
  encodeAction,
  isBatchedAction,
  Num,
} from "@evmcrispr/sdk";
import { failureDiagnostic } from "@evmcrispr/sdk/host";
import { CORE_ADDRESS } from "@evmcrispr/sdk/onchain";
import { evml } from "@evmcrispr/test-utils/evml";
import { type Address, concat, http, pad, parseAbi, slice, toHex } from "viem";
import { stubNode } from "../fixtures/stub-node";

// What a command reads inside a batch that is still being built: the state
// its earlier calls leave, in the one transaction they will be made in.

const FROM: Address = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
/** `mark(uint256)` adds one to what `at()` returns. */
const COUNTER = "0x00000000000000000000000000000000000c0017";
const REVERTER = "0x00000000000000000000000000000000000e1119";
/** Calldata sets transient slot 0 to 42 and slot 0 to 7. None returns both,
 *  the caller and the origin. */
const TARGET = "0x2222222222222222222222222222222222222222";

const node = stubNode({
  [FROM]: { balance: 10n ** 19n },
  [COUNTER]: { code: "0x36600410600f575f545f5260205ff35b5f546001015f5500" },
  [REVERTER]: { code: "0x5f5ffd" },
  [TARGET]: {
    code: "0x3615600e57602a5f5d60075f55005b5f5c5f525a6080525f546020525a60a052336040523260605260c05ff3",
  },
});
// What its contracts answer before anything is sent.
node.answers.eth_call = concat(
  [0, 0, FROM, FROM, 0, 0].map((word) =>
    pad(typeof word === "number" ? toHex(word) : word),
  ),
);
afterAll(() => node.stop());

const at = parseAbi(["function at() view returns (uint256)"]);
let ran = 0;
const seen: string[][] = [];

const probe = {
  /** Marks the counter with what it holds. */
  copy: defineCommand({
    name: "copy",
    description: "Marks the counter with its own count",
    args: [],
    async run(module, _args, { report }) {
      ran++;
      const client = await module.getClient();
      const read = () =>
        client.readContract({ address: COUNTER, abi: at, functionName: "at" });
      const now = await read();
      if (now !== (await read())) throw new Error("a read changed the state");
      return report
        .task("Copy")
        .send(
          "copy",
          encodeAction(COUNTER, "mark(uint256)", [Num.fromBigInt(now)]),
        );
    },
  }),
  look: defineCommand({
    name: "look",
    description: "Notes what the target sees",
    args: [],
    async run(module) {
      const client = await module.getClient();
      const account = await module.getSender();
      const { data } = await client.call({ account, to: TARGET, data: "0x" });
      const word = (i: number) => slice(data!, i * 32, i * 32 + 32);
      const stored = await client.getStorageAt({
        address: TARGET,
        slot: "0x0",
      });
      seen.push([
        BigInt(word(0)).toString(),
        BigInt(stored!).toString(),
        slice(word(2), 12),
        slice(word(3), 12),
      ]);
    },
  }),
  far: defineCommand({
    name: "far",
    description: "Calls another chain",
    args: [{ name: "to", type: "address" }],
    async run(_module, { to }, { report }) {
      return report.task("Call another chain").send("call it", {
        to: to.value,
        data: "0x01",
        crossChain: true,
      });
    },
  }),
  fail: defineCommand({
    name: "fail",
    description: "Refuses once its block was built",
    args: [{ name: "block", type: "block" }],
    async run(_module, { block }, { interpreters }) {
      await interpreters.interpretNode(block);
      throw new ErrorException("refused");
    },
  }),
};
evml.use({
  name: "probe",
  load: async () => ({
    default: defineModule({
      name: "probe",
      commands: Object.fromEntries(
        Object.entries(probe).map(([name, command]) => [
          name,
          { load: async () => ({ default: command }) },
        ]),
      ) as never,
    }),
  }),
} as never);

const tag = evml.with({
  account: FROM,
  chainId: 100,
  transports: { 100: http(node.url) },
});
const count = `exec ${COUNTER} "mark(uint256)" 9`;
const script = (...lines: string[]) =>
  tag.script(["load probe", "batch (", ...lines, ")"].join("\n"));
/** What the calls of a batch were given. */
const given = (actions: readonly Action[]) =>
  (actions.find(isBatchedAction) as BatchedAction).actions.map(({ data }) =>
    Number(BigInt(`0x${data!.slice(10)}`)),
  );

const runs = {
  prepared: async (...lines: string[]) => [
    ...(await script(...lines).interpret()),
  ],
  live: async (...lines: string[]) => {
    const sent: Action[] = [];
    await script(...lines).interpret({
      onAction: async (action) => {
        sent.push(action);
        return undefined;
      },
    });
    return sent;
  },
  ...Object.fromEntries(
    ["revm", "ethereumjs"].map((using) => [
      using,
      async (...lines: string[]) => {
        const result = await script(...lines).simulate({ using } as never);
        if (result.error) throw new Error(result.error);
        return [...result.actions];
      },
    ]),
  ),
} as Record<string, (...lines: string[]) => Promise<Action[]>>;

for (const [how, run] of Object.entries(runs))
  describe(`a batch being built (${how})`, () => {
    it("shows each command what the calls before it leave", async () => {
      ran = 0;
      const actions = await run("probe:copy", count, count, "probe:copy");
      expect(given(actions)).toEqual([0, 9, 9, 3]);
      expect(actions).toHaveLength(1);
      expect(ran).toBe(2);
    });

    it("is one transaction, sent by the account", async () => {
      seen.length = 0;
      await run(
        "probe:look",
        `exec ${TARGET} "set()"`,
        "probe:look",
        "probe:look",
      );
      const me = FROM;
      expect(seen).toEqual([
        ["0", "0", me, me],
        ["42", "7", me, me],
        ["42", "7", me, me],
      ]);
    });

    it("forgets the calls of a line that was refused", async () => {
      const actions = await run(
        count,
        `probe:fail ( `,
        count,
        "probe:copy",
        ") =?!> $refused",
        "probe:copy",
      );
      expect(given(actions)).toEqual([9, 1]);
    });

    it("reads past an assertion on another chain, and past no other call to it", async () => {
      const actions = await run(
        count,
        `probe:far ${CORE_ADDRESS}`,
        "probe:copy",
      ).catch((err) => err);
      // A simulation makes the whole batch, and this chain has no core.
      if (how === "prepared" || how === "live")
        expect((actions[0] as BatchedAction).actions[2].data).toBe(
          encodeAction(COUNTER, "mark(uint256)", [1]).data,
        );
      const error = await run(`probe:far ${TARGET}`, "probe:copy").catch(
        (err) => err,
      );
      expect(String(error?.message)).toContain("a call to another chain");
    });

    it("stops at a read past a call that fails", async () => {
      let sent: Action[] = [];
      const error = await run(
        count,
        `exec ${REVERTER} "fail()"`,
        "probe:copy",
      ).then(
        (actions) => {
          sent = actions;
        },
        (err) => err,
      );
      expect(sent).toEqual([]);
      expect(String(error?.message)).toContain("Line 5");
      if (how === "prepared" || how === "live") {
        expect(failureDiagnostic(error)?.reason).toBe("failed-action");
        expect(failureDiagnostic(error)?.action?.line).toBe(4);
      }
    });
  });
