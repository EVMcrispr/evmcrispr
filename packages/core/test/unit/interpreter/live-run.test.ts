import { describe, expect, it } from "bun:test";
import "../../setup.js";

import type { BlockExpressionNode, Module } from "@evmcrispr/sdk";
import { defineCommand, defineModule, requireLive } from "@evmcrispr/sdk";
import { custom } from "viem";
import { createEvml } from "../../../src/evml/tag";

/** Whether a run is live is said by where a line is, never by which client
 *  the script reads through at that moment. */

const ACCOUNT = "0x000000000000000000000000000000000000dEaD";

const command = (
  name: string,
  config: Omit<Parameters<typeof defineCommand>[0], "name" | "description">,
) => ({
  description: name,
  load: async () => ({
    default: defineCommand({ name, description: name, ...config } as never),
  }),
});

function setup() {
  const wrote: string[] = [];
  const latest: bigint[] = [];
  let head = 1;
  const asked: string[] = [];
  const evml = createEvml({
    account: ACCOUNT,
    chainId: 1,
    transports: {
      1: custom({
        request: async ({ method }: { method: string }) => {
          asked.push(method);
          return method === "eth_getBlockByNumber"
            ? {
                number: `0x${head.toString(16)}`,
                hash: `0x${"11".repeat(32)}`,
                timestamp: "0x1",
              }
            : "0x1";
        },
      }),
    },
  });
  evml.use(
    defineModule({
      name: "stub",
      commands: {
        write: command("write", {
          args: [],
          async run(module: Module) {
            requireLive(module, "Writing");
            wrote.push("write");
          },
        } as never),
        // As `@eez:on` does after reading another chain.
        visit: command("visit", {
          args: [],
          async run(module: Module) {
            module.context.setClient(await module.getClient());
          },
        } as never),
        // What a follower does: it reads where the chain is by then.
        follow: command("follow", {
          args: [],
          async run(module: Module) {
            await (await module.getClient()).getBlock();
            for (head of [5, 6])
              latest.push(
                (await (await module.getLiveClient()).getBlock()).number!,
              );
          },
        } as never),
        send: command("send", {
          args: [],
          batchable: true,
          run: async () => [{ to: ACCOUNT, data: "0x" }],
        } as never),
        read: command("read", {
          args: [],
          async run(module: Module) {
            await (await module.getClient()).getBalance({ address: ACCOUNT });
          },
        } as never),
        // As `sim:fork` does when it ends.
        fork: command("fork", {
          args: [{ name: "block", type: "block" }],
          async run(
            module: Module,
            { block }: { block: BlockExpressionNode },
            { interpreters }: any,
          ) {
            try {
              await interpreters.interpretNode(block, {
                simulation: true,
                actionCallback: async () => undefined,
              });
            } finally {
              module.context.switchChainId(1);
            }
          },
        } as never),
      },
    } as never) as never,
  );
  const run = (script: string) =>
    evml
      .script(`load stub\n${script}`)
      .interpret({ onAction: async () => ({ status: "success" }) });
  return { run, wrote, asked, latest };
}

describe("a live run", () => {
  it("is still live after the client was put back by a read of another chain", async () => {
    const { run, wrote } = setup();
    await run("stub:visit\nstub:write");
    expect(wrote).toHaveLength(1);
  });

  for (const script of [
    "stub:visit",
    "batch (\n stub:send\n stub:visit\n)",
    "switch 1\nbatch (\n stub:send\n stub:visit\n)",
  ])
    it(`still follows the chain as it moves after ${JSON.stringify(script)}`, async () => {
      const { run, latest } = setup();
      await run(`${script}\nstub:follow`);
      expect(latest).toEqual([5n, 6n]);
    });

  it("still reads at one block after that", async () => {
    const { run, asked } = setup();
    await run("stub:visit\nstub:read");
    expect(asked).toContain("eth_getBlockByNumber");
  });

  it("is a simulation in the whole of a fork, also after a fork inside it", async () => {
    const { run, wrote } = setup();
    for (const body of [
      "stub:write",
      "stub:fork (\n print 1\n)\nstub:write",
      "stub:visit\nstub:write",
    ])
      await expect(run(`stub:fork (\n${body}\n)`)).rejects.toThrow(
        "this is a simulation",
      );
    expect(wrote).toEqual([]);
  });

  it("is live again after the fork, also one that failed", async () => {
    const { run, wrote } = setup();
    await run("stub:fork (\n print 1\n)\nstub:write");
    await expect(run("stub:fork (\n stub:write\n)")).rejects.toThrow();
    await run("stub:write");
    expect(wrote).toHaveLength(2);
  });
});
