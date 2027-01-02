import { describe, expect, it } from "bun:test";
import "../../setup.js";

import { registerChains } from "@evmcrispr/sdk/host";
import type { WalletClient } from "viem";
import { prepareChainsForScript } from "../../../src/evml/execute";
import { createEvml } from "../../../src/evml/tag";
import { classifyError } from "../../../src/interpreter/classify";

const refusal = Object.assign(new Error("User rejected the request."), {
  code: 4001,
});

/** A wallet on mainnet that answers each change of chain from `answers`. */
function wallet(answers: (Error | null)[]) {
  let chainId = 1;
  const asked: number[] = [];
  const client = {
    getChainId: async () => chainId,
    switchChain: async ({ id }: { id: number }) => {
      asked.push(id);
      const answer = answers.shift();
      if (answer) throw answer;
      chainId = id;
    },
    addChain: async () => {},
  } as unknown as WalletClient;
  return { client, asked };
}

describe("prepareChainsForScript", () => {
  it("prepares a module's chain by the same name execution accepts", async () => {
    registerChains({
      id: 7654312,
      key: "prepL1",
      name: "Prep L1",
      rpcUrl: "http://127.0.0.1:3",
    });
    const { client, asked } = wallet([]);
    await prepareChainsForScript(client, "switch prepL1");
    expect(asked).toEqual([7654312]);
  });

  it("uses the value of a scaled number instead of its leading digits", async () => {
    for (const [source, expected] of [
      ["switch 1e2", [100]],
      ["set $chain 1e2\nswitch $chain", [100, 1]],
    ] as const) {
      const { client, asked } = wallet([]);
      await prepareChainsForScript(client, source);
      expect(asked).toEqual([...expected]);
    }
  });

  it("does not ask for a rounded id, a shadowed literal or another module's command", async () => {
    for (const script of [
      "switch 9007199254740993",
      "switch 100.0000000000000001",
      "set $chain gnosis\nset $chain @num(42)\nswitch $chain",
      "set $chain gnosis\nset [$chain] @unknown()\nswitch $chain",
      "other:switch gnosis",
      "switch constructor",
    ]) {
      const { client, asked } = wallet([]);
      await prepareChainsForScript(client, script);
      expect(asked).toEqual([]);
    }
  });

  it("leaves invalid numbers in an inactive branch for validation", async () => {
    const { client, asked } = wallet([]);
    await prepareChainsForScript(client, "if false (\n set $unused 1e10001\n)");
    expect(asked).toEqual([]);
  });

  it("follows literal destructuring and simultaneous swaps", async () => {
    const { client, asked } = wallet([]);
    await prepareChainsForScript(
      client,
      "set [$a [$b]] [gnosis [optimism]]\nset [$a $b] [$b $a]\nswitch $a\nswitch $b",
    );
    expect(asked).toEqual([10, 100, 1]);
  });

  it("prepares an imported fork by its bound name", async () => {
    const { client, asked } = wallet([]);
    await prepareChainsForScript(
      client,
      "load sim [fork>try]\ntry --on gnosis (\n print 1\n)",
    );
    expect(asked).toEqual([100, 1]);
  });

  it("uses the configured starting chain when no leading switch overrides it", async () => {
    const { client, asked } = wallet([]);
    await createEvml().with({ chainId: 100 }).script("print 1").execute(client);
    expect(asked).toEqual([100]);
  });

  it("does not ask to add a chain after a rejected switch", async () => {
    const { client, asked } = wallet([refusal]);
    let additions = 0;
    client.addChain = async () => {
      additions++;
    };
    await expect(
      prepareChainsForScript(client, "switch gnosis"),
    ).rejects.toThrow("Wallet only supports");
    expect(asked).toEqual([100]);
    expect(additions).toBe(0);
  });

  it("can still add an unknown chain", async () => {
    const { client, asked } = wallet([
      Object.assign(new Error("Unknown chain"), { code: 4902 }),
    ]);
    await prepareChainsForScript(client, "switch gnosis");
    expect(asked).toEqual([100, 100]);
  });

  it("never prepares chains for a run that was already cancelled", async () => {
    const { client, asked } = wallet([]);
    await expect(
      createEvml()
        .script("switch gnosis")
        .execute(client, { signal: AbortSignal.abort() }),
    ).rejects.toThrow("cancelled");
    expect(asked).toEqual([]);
  });

  it("stops a held change of chain if the run ended before the host let it through", async () => {
    const { client, asked } = wallet([]);
    const controller = new AbortController();
    await expect(
      createEvml()
        .script("switch gnosis")
        .execute(client, {
          signal: controller.signal,
          prepareChain: async (_id, align) => {
            controller.abort();
            await align();
          },
        }),
    ).rejects.toThrow("cancelled");
    expect(asked).toEqual([]);
  });

  it("suggests the wallet chain when it refuses the implicit start chain", async () => {
    const { client } = wallet([refusal]);
    await expect(
      prepareChainsForScript(client, "print 1", undefined, undefined, {
        chainId: 100,
      }),
    ).rejects.toThrow("The script should start with `switch mainnet`");
  });

  it("keeps its message when the wallet refuses, with the refusal as the cause", async () => {
    const { client } = wallet([refusal]);
    const failed = await prepareChainsForScript(client, "switch gnosis").then(
      () => null,
      (error: Error) => error,
    );
    expect(failed?.message).toBe(
      "Wallet only supports mainnet, but the script targets gnosis.",
    );
    expect(classifyError(failed).kind).toBe("rejected");
  });

  it("lets a host hold a change of chain and ask again", async () => {
    const { client, asked } = wallet([refusal, null]);
    const held: number[] = [];
    await prepareChainsForScript(
      client,
      "switch gnosis",
      undefined,
      async (chainId, align) => {
        held.push(chainId);
        await align().catch(() => align());
      },
    );
    expect(held).toEqual([100]);
    expect(asked).toEqual([100, 100]);
    expect(await client.getChainId()).toBe(100);
  });

  it("starts on the chain of a leading bare switch", async () => {
    const { client, asked } = wallet([null, null]);
    await prepareChainsForScript(client, "switch gnosis\nswitch optimism");
    expect(asked).toEqual([100, 10, 100]);
    expect(await client.getChainId()).toBe(100);
  });

  it("prepares the chain of a block-form switch and ends on the start chain", async () => {
    const { client, asked } = wallet([null, null]);
    await prepareChainsForScript(
      client,
      "switch gnosis --as @me (\n  print 1\n)\nprint 2",
    );
    // The block puts the chain back: the script starts, and ends, on mainnet.
    expect(asked).toEqual([100, 1]);
    expect(await client.getChainId()).toBe(1);
  });

  it("prepares a block-form switch nested in other blocks", async () => {
    const { client, asked } = wallet([null, null]);
    await prepareChainsForScript(
      client,
      "if true (\n  switch optimism (\n    print 1\n  )\n)",
    );
    expect(asked).toEqual([10, 1]);
  });

  it("asks nothing for a switch that only names an account", async () => {
    const { client, asked } = wallet([]);
    await prepareChainsForScript(client, "switch --as @me (\n  print 1\n)");
    expect(asked).toEqual([]);
  });

  it("prepares the chain sim:fork --on names", async () => {
    const { client, asked } = wallet([null, null]);
    await prepareChainsForScript(
      client,
      "load sim\nsim:fork --on gnosis --block-number 123 (\n  print 1\n)",
    );
    expect(asked).toEqual([100, 1]);
  });

  it("prepares the chain of a bare switch inside a block, and ends on the start chain", async () => {
    const { client, asked } = wallet([null, null, null]);
    await prepareChainsForScript(
      client,
      "if true (\n  switch gnosis\n)\nload sim\nsim:fork (\n  switch optimism\n)",
    );
    expect(asked).toEqual([100, 10, 1]);
  });

  it("prepares the chains of bare switches in a loop and in a def body", async () => {
    const { client, asked } = wallet([null, null, null]);
    await prepareChainsForScript(
      client,
      'loop $i of [1 2] (\n  switch gnosis\n)\ndef there "" (\n  switch optimism\n)\nthere',
    );
    expect(asked).toEqual([100, 10, 1]);
  });
});
