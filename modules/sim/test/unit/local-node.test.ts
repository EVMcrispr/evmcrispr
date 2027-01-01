import "../setup";
import { afterAll, describe, expect, it } from "bun:test";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { http } from "viem";
import { ARB_SYS } from "../../src/lib/arb-sys";
import { LOCAL_RPC, localNodeUrl } from "../../src/lib/forks";
import TestComposer, { BLOCK_GATED } from "../fixtures/test-composer";

// `sim:fork --using anvil` swaps the state of one anvil. Which anvil: the
// one the script's chain already reads from, when that is a local anvil;
// otherwise the default one on 8545.

const asked: { url: string; probed: string[] } = { url: "", probed: [] };
const probe = async (url: string) => {
  asked.probed.push(url);
  return url === "http://127.0.0.1:8600";
};

describe("the anvil a fork swaps", () => {
  it("is the chain's own RPC when that is a local anvil", async () => {
    expect(await localNodeUrl("http://127.0.0.1:8600", probe)).toBe(
      "http://127.0.0.1:8600",
    );
    expect(await localNodeUrl("http://localhost:8600/", probe)).toBe(LOCAL_RPC);
  });

  it("is the default one for a remote RPC or a local node that is not an anvil", async () => {
    asked.probed = [];
    expect(await localNodeUrl("https://rpc.gnosischain.com", probe)).toBe(
      LOCAL_RPC,
    );
    expect(await localNodeUrl(undefined, probe)).toBe(LOCAL_RPC);
    expect(asked.probed).toEqual([]);
    expect(await localNodeUrl("http://127.0.0.1:14337/rpc", probe)).toBe(
      LOCAL_RPC,
    );
  });
});

// A fake anvil: it records what it is asked, and answers as an anvil forked
// from an upstream. Anvil up to 1.5 reports that upstream in
// `anvil_nodeInfo`; later versions redact it to its origin.
const COMPLETE = "https://upstream.invalid/gnosis/secret";
const REDACTED = "https://upstream.invalid/";
const fake = {
  forkUrl: COMPLETE,
  chainId: 100,
  gasLimit: 17_000_000,
  partialArbSys: false,
};
// The block each upstream ends at, as the fake reports it after a reset.
const GNOSIS_BLOCK = {
  number: "0x10",
  baseFeePerGas: "0xa",
  gasLimit: "0x1036640",
};
const MAINNET_BLOCK = {
  number: "0x20",
  baseFeePerGas: "0x3e8",
  gasLimit: "0x3938700",
};
let onMainnet = false;
/** What the node was told its next block is to be like. */
const settings: [string, unknown][] = [];
const calls: string[] = [];
const resets: unknown[][] = [];
const node = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = (await req.json()) as {
      id: number;
      method: string;
      params?: unknown[];
    }[] & { id: number; method: string; params?: unknown[] };
    const answer = ({
      id,
      method,
      params,
    }: {
      id: number;
      method: string;
      params?: unknown[];
    }) => {
      calls.push(method);
      const rejectedProbe =
        fake.partialArbSys &&
        method === "eth_call" &&
        (params?.[0] as { to?: string })?.to === ARB_SYS;
      if (method === "eth_getBalance" || method === "eth_getTransactionCount")
        return { jsonrpc: "2.0", id, result: "0x1" };
      if (
        rejectedProbe ||
        method === "eth_estimateGas" ||
        method === "eth_sendTransaction"
      )
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32003,
            message:
              rejectedProbe || method === "eth_estimateGas"
                ? "EVM error PrecompileError"
                : "Insufficient funds for gas * price + value",
          },
        };
      if (method === "anvil_reset") {
        resets.push(params ?? []);
        onMainnet = !!forkedFrom(params ?? [])?.includes("mainnet");
      }
      if (/^(anvil_setChainId|anvil_setNextBlock|evm_setBlock)/.test(method))
        settings.push([method, params?.[0]]);
      if (method === "anvil_setChainId") fake.chainId = params?.[0] as number;
      const block = {
        ...(onMainnet ? MAINNET_BLOCK : GNOSIS_BLOCK),
        ...(params?.[0] === "pending" && {
          gasLimit: `0x${fake.gasLimit.toString(16)}`,
        }),
        timestamp: "0x1",
        transactions: [],
      };
      const result: Record<string, unknown> = {
        anvil_nodeInfo: { forkConfig: { forkUrl: fake.forkUrl } },
        eth_chainId: `0x${fake.chainId.toString(16)}`,
        eth_getBlockByNumber: block,
        eth_blockNumber: "0x10",
        anvil_dumpState: "0x",
      };
      return { jsonrpc: "2.0", id, result: result[method] ?? null };
    };
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body));
  },
});
const declaredBefore = process.env.EVMCRISPR_FORK_URL_100;
afterAll(() => {
  node.stop(true);
  if (declaredBefore === undefined) delete process.env.EVMCRISPR_FORK_URL_100;
  else process.env.EVMCRISPR_FORK_URL_100 = declaredBefore;
});

const url = () => `http://127.0.0.1:${node.port}`;
const DECLARED = "EVMCRISPR_FORK_URL_100";
const run = (script: string, forkUrl: string, declared?: string) => {
  fake.forkUrl = forkUrl;
  // The test preload declares the runner's own anvil upstream; these runs
  // say for themselves what was declared.
  if (declared) process.env[DECLARED] = declared;
  else delete process.env[DECLARED];
  calls.length = 0;
  resets.length = 0;
  settings.length = 0;
  onMainnet = false;
  const interpreter = new Interpreter(evml.registry, {
    account: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    chainId: 100,
    transports: {
      100: http(url()),
      42161: http("https://arbitrum.invalid"),
      1: http("https://mainnet.invalid/secret"),
    },
  });
  return interpreter.interpret(script);
};
const forkedFrom = (params: unknown[]) =>
  (params[0] as { forking?: { jsonRpcUrl?: string } } | undefined)?.forking
    ?.jsonRpcUrl;

describe("sim:fork --using anvil", () => {
  it("refuses an unsafe or fractional pin before resetting the node", async () => {
    for (const pin of ["9007199254740993", "-1", "1.5"]) {
      await expect(
        run(
          `load sim\nsim:fork --using anvil --block-number ${pin} (\n)`,
          COMPLETE,
        ),
      ).rejects.toThrow("block-number");
      expect(resets).toHaveLength(0);
    }
  });

  it("uses the whole number of a calculation as other numeric options do", async () => {
    await run(
      "load sim\nsim:fork --using anvil --block-number @num(10 / 3) (\n)",
      COMPLETE,
    );
    expect(resets[0]).toEqual([{ forking: { blockNumber: 3 } }]);
  });

  it("resets the anvil the chain's RPC points at", async () => {
    await run("load sim\nsim:fork --using anvil (\n)", COMPLETE).catch(
      () => {},
    );
    expect(calls).toContain("anvil_reset");
  });

  it("re-forks that anvil's own upstream without naming it, which anvil keeps even when it redacts it", async () => {
    for (const forkUrl of [COMPLETE, REDACTED]) {
      await run("load sim\nsim:fork --using anvil (\n)", forkUrl).catch(
        () => {},
      );
      expect(resets.length).toBeGreaterThan(0);
      // Never a bare reset: that drops anvil out of fork mode.
      for (const params of resets) {
        expect(params).toHaveLength(1);
        expect(forkedFrom(params)).toBeUndefined();
      }
    }
  });

  it("comes back to that upstream by its URL after another chain, when anvil reports it", async () => {
    await run(
      "load sim\nsim:fork --using anvil (\n  switch 1\n  switch 100\n)",
      COMPLETE,
    ).catch(() => {});
    expect(resets.map(forkedFrom)).toEqual([
      undefined,
      "https://mainnet.invalid/secret",
      COMPLETE,
    ]);
  });

  it("comes back by the URL declared where the node was started, though anvil redacts it", async () => {
    const declared = "https://upstream.invalid/gnosis/declared";
    await run(
      "load sim\nsim:fork --using anvil (\n  switch 1\n  switch 100\n)",
      REDACTED,
      declared,
    ).catch(() => {});
    expect(resets.map(forkedFrom)).toEqual([
      undefined,
      "https://mainnet.invalid/secret",
      declared,
    ]);
  });

  it("says why it cannot come back when anvil redacted that URL", async () => {
    const error = await run(
      "load sim\nsim:fork --using anvil (\n  switch 1\n  switch 100\n)",
      REDACTED,
    ).then(
      () => undefined,
      (e: Error) => e.message,
    );
    expect(error).toContain("does not report the URL it forks");
    // It stops instead of resetting into an empty, unforked chain.
    expect(resets.map(forkedFrom)).toEqual([
      undefined,
      "https://mainnet.invalid/secret",
    ]);
  });

  const swap =
    "load sim\nsim:fork --using anvil (\n  switch 1\n  switch 100\n)";
  const set = (method: string) =>
    settings.filter(([name]) => name === method).map(([, value]) => value);
  const started = (chainId: number, gasLimit: number) => {
    fake.chainId = chainId;
    fake.gasLimit = gasLimit;
  };

  it("reports an incompatible ArbSys precompile before submitting a doomed withdrawal", async () => {
    started(100, 17_000_000);
    await expect(
      run(
        `load sim
sim:fork --using anvil (
  switch 42161
  exec ${ARB_SYS} "withdrawEth(address)" @me --value 1
)`,
        COMPLETE,
      ),
    ).rejects.toThrow(/ArbSys.*revm/);
    expect(calls).toContain("eth_estimateGas");
    expect(calls).toContain("anvil_setCode");
    expect(calls).not.toContain("eth_simulateV1");
    expect(calls).not.toContain("eth_sendTransaction");
  });

  it("explains why a composer cannot mine a trial on an ArbSys replay", async () => {
    evml.use(TestComposer);
    started(100, 17_000_000);
    fake.partialArbSys = true;
    try {
      await expect(
        run(
          `load sim
load testcomposer
sim:fork --using anvil (
  switch 42161
  exec ${BLOCK_GATED} ping()
)`,
          COMPLETE,
        ),
      ).rejects.toThrow(/Arbitrum.*eth_simulateV1/);
      expect(calls).not.toContain("anvil_setCode");
      expect(calls).not.toContain("evm_snapshot");
      expect(calls).not.toContain("eth_sendTransaction");
    } finally {
      fake.partialArbSys = false;
    }
  });

  it("gives each chain its own id, base fee and gas limit, which a reset keeps from the last one", async () => {
    started(100, 17_000_000);
    await run(swap, COMPLETE);
    expect(set("anvil_setChainId")).toEqual([100, 1, 100]);
    expect(set("anvil_setNextBlockBaseFeePerGas")).toEqual([
      "0xa",
      "0x3e8",
      "0xa",
    ]);
    expect(set("evm_setBlockGasLimit")).toEqual([
      "0x1036640",
      "0x3938700",
      "0x1036640",
    ]);
  });

  it("keeps the id and the gas limit the node was started with", async () => {
    started(31337, 900_000_000);
    await run(swap, COMPLETE);
    expect(set("anvil_setChainId")).toEqual([31337, 1, 31337]);
    expect(set("evm_setBlockGasLimit")).toEqual([
      "0x35a4e900",
      "0x3938700",
      "0x35a4e900",
    ]);
  });

  it("takes nothing from a node an earlier simulation left on another chain", async () => {
    started(1, 60_000_000);
    await run("load sim\nsim:fork --using anvil (\n)", COMPLETE);
    expect(set("anvil_setChainId")).toEqual([100]);
    expect(set("evm_setBlockGasLimit")).toEqual(["0x1036640"]);
  });
});
