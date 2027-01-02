import { describe, expect, it } from "bun:test";
import "../../setup.js";

import type { Action } from "@evmcrispr/sdk";
import { BindingsSpace, text } from "@evmcrispr/sdk";
import { custom } from "viem";
import { evml, Interpreter } from "../../../src/index";

// Block commands (`if`, `loop`, def bodies) thread the action callback into
// their block AND return the block's actions as their own result, so the
// same action object reaches the execution boundary twice. These tests pin
// the guard that keeps every action executing exactly once.
describe("Interpreter - action callback", () => {
  const ACCOUNT = "0x000000000000000000000000000000000000dEaD";
  const EXEC = `exec 0x4f4F9b8D5B4d0Dc10506e5551B0513B61fD59e75 "transfer(address,uint256)" ${ACCOUNT} 1`;

  // Only `eth_chainId` is needed (chain-id stamping); anything else is a bug.
  const fakeTransport = custom({
    request: async ({ method }: { method: string }) => {
      if (method === "eth_chainId") return "0x1";
      throw new Error(`unexpected RPC call: ${method}`);
    },
  });

  const interpretCounting = async (script: string) => {
    const interpreter = new Interpreter(evml.registry, {
      account: ACCOUNT,
      transports: { 1: fakeTransport },
    });
    const seen: Action[] = [];
    const returned = await interpreter.interpret(script, async (action) => {
      seen.push(action);
      return undefined;
    });
    return { seen, returned };
  };

  it("can run again without carrying over symbols or the script's acting context", async () => {
    const logs: string[] = [];
    const runtime = new Interpreter(evml.registry, {
      onLog: (line) => logs.push(line),
    });
    runtime.bindingsManager.setBinding(
      "$seed",
      text("host"),
      BindingsSpace.USER,
    );
    for (let i = 0; i < 2; i++) {
      await runtime.interpret(`print $seed
set $seed changed
set $local 7
switch gnosis --as ${ACCOUNT}`);
      expect(await runtime.getChainId()).toBe(100);
    }
    expect(logs).toEqual(["host", "host"]);
    await runtime.interpret("print $seed");
    expect(await runtime.getChainId()).toBe(1);
    expect(runtime.getBinding("$local", BindingsSpace.USER)).toBeUndefined();
    await expect(runtime.getConnectedAccount()).rejects.toThrow(
      "No connected account",
    );
    runtime.switchChainId(10);
    runtime.setConnectedAccount(ACCOUNT);
    await runtime.interpret("set $who @me");
    expect(await runtime.getChainId()).toBe(10);
    expect(await runtime.getConnectedAccount()).toBe(ACCOUNT);
  });

  it("a parse failure cannot leave a previous script's bindings and account visible", async () => {
    const runtime = new Interpreter(evml.registry);
    await runtime.interpret(`set $previous 7\nswitch gnosis --as ${ACCOUNT}`);
    await expect(runtime.interpret("if true (")).rejects.toThrow(
      "Parse errors",
    );
    expect(runtime.getBinding("$previous", BindingsSpace.USER)).toBeUndefined();
    expect(await runtime.getChainId()).toBe(1);
    await expect(runtime.getConnectedAccount()).rejects.toThrow(
      "No connected account",
    );
    await runtime.interpret("set $ok true");
    expect(runtime.getBinding("$ok", BindingsSpace.USER)).toBe(true);
  });

  it("keeps a synchronous host response valid with cancellation enabled", async () => {
    const runtime = new Interpreter(evml.registry, {
      account: ACCOUNT,
      transports: { 1: fakeTransport },
    });
    // @ts-expect-error A JavaScript host may return synchronously.
    const actions = await runtime.interpret(EXEC, () => undefined, {
      signal: new AbortController().signal,
    });
    expect(actions).toHaveLength(1);
  });

  it("releases a failed run and rejects overlapping scripts before touching the active one", async () => {
    const runtime = new Interpreter(evml.registry, {
      account: ACCOUNT,
      transports: { 1: fakeTransport },
    });
    const active = runtime.interpret(EXEC, async () => {
      await expect(runtime.interpret("set $other 1")).rejects.toThrow(
        "already running",
      );
      throw new Error("host declined");
    });
    await expect(active).rejects.toThrow("host declined");
    await runtime.interpret("set $accepted true");
    expect(runtime.getBinding("$accepted", BindingsSpace.USER)).toBe(true);
  });

  it("executes a top-level action once", async () => {
    const { seen, returned } = await interpretCounting(EXEC);
    expect(seen.length).toBe(1);
    expect(returned.length).toBe(1);
  });

  it("executes an action inside an if block once", async () => {
    const { seen, returned } = await interpretCounting(
      `if @bool(1 > 0) (\n  ${EXEC}\n)`,
    );
    expect(seen.length).toBe(1);
    expect(returned.length).toBe(1);
  });

  it("executes an action inside nested if blocks once", async () => {
    const { seen, returned } = await interpretCounting(
      `if @bool(1 > 0) (\n  if @bool(1 > 0) (\n    ${EXEC}\n  )\n)`,
    );
    expect(seen.length).toBe(1);
    expect(returned.length).toBe(1);
  });

  it("still executes distinct actions in the same block separately", async () => {
    const { seen, returned } = await interpretCounting(
      `if @bool(1 > 0) (\n  ${EXEC}\n  ${EXEC}\n)`,
    );
    expect(seen.length).toBe(2);
    expect(returned.length).toBe(2);
  });

  it("checks the core once before delivering a batch, without evaluating the checks early", async () => {
    const runtime = new Interpreter(evml.registry, { account: ACCOUNT });
    let code = "0x";
    let reads = 0;
    runtime.setClient({
      getCode: async () => {
        reads++;
        return code;
      },
    } as never);
    const script = `batch (
  ${EXEC}
  assert [@balance!(ETH @me) > 0]
  assert [@balance!(ETH @me) < 100]
)`;
    const sent: Action[] = [];
    const send = async (action: Action) => sent.push(action);
    await runtime.interpret(script);
    expect(reads).toBe(0);
    await expect(runtime.interpret(script, send)).rejects.toThrow(
      /core.*not deployed/i,
    );
    expect(sent).toHaveLength(0);
    code = "0x6080";
    await runtime.interpret(script, send);
    expect(sent).toHaveLength(1);
    expect(reads).toBe(2);
  });

  it("executes a batch as a single batched action", async () => {
    const { seen } = await interpretCounting(
      `batch (\n  ${EXEC}\n  ${EXEC}\n)`,
    );
    expect(seen.length).toBe(1);
    expect(seen[0].type).toBe("batched");
  });
});

describe("Interpreter - tx captures", () => {
  const ACCOUNT = "0x000000000000000000000000000000000000dEaD";
  const EXEC = `exec 0x4f4F9b8D5B4d0Dc10506e5551B0513B61fD59e75 "transfer(address,uint256)" ${ACCOUNT} 1`;
  const HASH = (n: number) => `0x${String(n).padStart(64, "0")}`;

  const fakeTransport = custom({
    request: async ({ method }: { method: string }) => {
      if (method === "eth_chainId") return "0x1";
      throw new Error(`unexpected RPC call: ${method}`);
    },
  });

  const interpretWithReceipts = async (script: string) => {
    const interpreter = new Interpreter(evml.registry, {
      account: ACCOUNT,
      transports: { 1: fakeTransport },
    });
    let sent = 0;
    await interpreter.interpret(script, async (_action) => {
      sent += 1;
      return { status: "success", transactionHash: HASH(sent), logs: [] };
    });
    const value = (name: string) =>
      interpreter.getBinding(name, BindingsSpace.USER);
    return { sent, value };
  };

  it("> binds the last transaction's hash", async () => {
    const { sent, value } = await interpretWithReceipts(`${EXEC} -> $tx`);
    expect(sent).toBe(1);
    expect(value("$tx")).toBe(HASH(1));
  });

  it("> binds the LAST hash when a command emits several txs (def)", async () => {
    const script = [
      `def sendTwice "()" (`,
      `  ${EXEC}`,
      `  ${EXEC}`,
      `)`,
      `sendTwice -> $tx -*> $txs`,
    ].join("\n");
    const { sent, value } = await interpretWithReceipts(script);
    expect(sent).toBe(2);
    expect(value("$tx")).toBe(HASH(2));
    expect(value("$txs")).toEqual([HASH(1), HASH(2)]);
  });

  it("*> binds all hashes as an array", async () => {
    const { value } = await interpretWithReceipts(`${EXEC} -*> $txs`);
    expect(value("$txs")).toEqual([HASH(1)]);
  });

  it("executes each action exactly once with captures attached", async () => {
    const { sent } = await interpretWithReceipts(`${EXEC} -> $tx -*> $txs`);
    expect(sent).toBe(1);
  });

  it("captures on an if block reuse recorded receipts (no double-send)", async () => {
    const { sent, value } = await interpretWithReceipts(
      `if @bool(1 > 0) (\n  ${EXEC}\n  ${EXEC}\n) -> $tx -*> $txs`,
    );
    expect(sent).toBe(2);
    expect(value("$tx")).toBe(HASH(2));
    expect(value("$txs")).toEqual([HASH(1), HASH(2)]);
  });

  it("rejects error captures on block commands", async () => {
    const interpreter = new Interpreter(evml.registry, {
      account: ACCOUNT,
      transports: { 1: fakeTransport },
    });
    let sent = 0;
    await expect(
      interpreter.interpret(
        `if @bool(1 > 0) (\n  ${EXEC}\n) -!> [$reason]`,
        async () => {
          sent += 1;
          return { status: "success", transactionHash: HASH(sent), logs: [] };
        },
      ),
    ).rejects.toThrow(/not supported on block commands/);
    // Refused before the block runs: nothing is sent.
    expect(sent).toBe(0);
  });

  it("rejects combining tx and error captures", async () => {
    const interpreter = new Interpreter(evml.registry, {
      account: ACCOUNT,
      transports: { 1: fakeTransport },
    });
    await expect(
      interpreter.interpret(`${EXEC} -> $tx -!> [$reason]`, async () => ({
        transactionHash: HASH(1),
        logs: [],
      })),
    ).rejects.toThrow(/cannot be combined with error captures/);
  });
});
