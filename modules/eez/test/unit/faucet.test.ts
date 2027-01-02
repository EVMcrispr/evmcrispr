import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { custom, keccak256, stringToHex } from "viem";
import Eez from "../../src";

const KEY = keccak256(stringToHex("evmcrispr-eez-inert-faucet"));
const TO = "0x00000000000000000000000000000000e2e30071";

/** A chain that only says which one it is, and remembers what it is asked. */
function inert(answers: Record<string, () => unknown> = {}) {
  const asked: string[] = [];
  const transport = custom({
    request: async ({ method }: { method: string }) => {
      asked.push(method);
      if (method === "eth_chainId") return "0x27d8";
      if (answers[method]) return answers[method]();
      throw new Error(`unexpected RPC call: ${method}`);
    },
  });
  const evml = createEvml({
    account: TO,
    chainId: 10200,
    transports: { 10200: transport },
  });
  evml.use(Eez as never);
  const source = `load eez\nset $eez:faucetKey ${KEY}\neez:faucet ${TO} --amount 1`;
  return { asked, evml, source, script: evml.script(source) };
}

describe("eez:faucet", () => {
  it("fills, signs and sends nothing while a script is only prepared", async () => {
    const { asked, script } = inert();
    await expect(script.interpret()).rejects.toThrow(
      "Sending from the faucet needs a live run",
    );
    expect(asked.filter((method) => method !== "eth_chainId")).toEqual([]);
  });

  it("sends nothing once the run was cancelled", async () => {
    const { asked, script } = inert();
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      script.interpret({
        onAction: async () => ({ status: "success" }),
        signal: cancelled.signal,
      }),
    ).rejects.toThrow("Execution cancelled");
    expect(asked.filter((method) => method !== "eth_chainId")).toEqual([]);
  });

  it("signs and sends nothing when the run is cancelled while it is filled", async () => {
    const running = new AbortController();
    const { asked, script } = inert({
      eth_getTransactionCount: () => {
        running.abort();
        return "0x0";
      },
      eth_getBlockByNumber: () => ({
        number: "0x1",
        hash: `0x${"11".repeat(32)}`,
        timestamp: "0x1",
        baseFeePerGas: "0x1",
        gasLimit: "0x1c9c380",
        gasUsed: "0x0",
        transactions: [],
      }),
      eth_maxPriorityFeePerGas: () => "0x1",
      eth_gasPrice: () => "0x1",
      eth_estimateGas: () => "0x5208",
      eth_sendRawTransaction: () => `0x${"22".repeat(32)}`,
    });
    await expect(
      script.interpret({
        onAction: async () => ({ status: "success" }),
        signal: running.signal,
      }),
    ).rejects.toThrow("Execution cancelled");
    // What was under way goes on alone for a while.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(asked).toContain("eth_getTransactionCount");
    expect(asked).not.toContain("eth_sendRawTransaction");
  });

  it("is skipped by a simulation, which says so", async () => {
    const { asked, evml, source } = inert();
    const said: string[] = [];
    const actions = await new Interpreter(evml.registry, {
      ...evml.config,
      onLog: (line) => said.push(line),
    }).interpret(source, undefined, { simulation: true });
    expect(actions).toEqual([]);
    expect(said.join("\n")).toContain("a simulation does not use the faucet");
    expect(asked.filter((method) => method !== "eth_chainId")).toEqual([]);
  });
});
