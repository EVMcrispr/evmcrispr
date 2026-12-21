import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Hex, numberToHex, padHex } from "viem";
import { startNode } from "../../../../packages/test-utils/src/node";
import { type Accounts, coinbase } from "./transition";

// Expose only read methods. Anvil is a disposable mirror, never the state owner.
export async function openView(alloc: Accounts, revision: number) {
  const dir = mkdtempSync(join(tmpdir(), "frames-view-"));
  const path = join(dir, "genesis.json");
  const block = numberToHex(revision);
  const accounts = Object.fromEntries(
    Object.entries(alloc).map(([a, v]) => [
      a,
      {
        ...v,
        storage: Object.fromEntries(
          Object.entries(v.storage ?? {}).map(([k, val]) => [
            padHex(k as Hex),
            padHex(val),
          ]),
        ),
      },
    ]),
  );
  try {
    await Bun.write(
      path,
      JSON.stringify({
        config: { chainId: 31337 },
        gasLimit: "0xbebc200",
        baseFeePerGas: "0x1",
        number: block,
        coinbase,
        timestamp: numberToHex(1800000000 + revision),
        alloc: accounts,
      }),
    );
    const node = await startNode([
      "--chain-id",
      "31337",
      "--accounts",
      "0",
      "--disable-default-create2-deployer",
      "--no-mining",
      "--init",
      path,
    ]);
    return {
      url: node.url,
      close: () => node.kill(),
      async read(method: string, params: unknown[]) {
        if (method === "eth_chainId") return "0x7a69";
        if (method === "eth_blockNumber") return block;
        if (method === "eth_getBlockByNumber") {
          assert(
            params.length === 2 &&
              [block, "latest"].includes(String(params[0])) &&
              params[1] === false,
          );
          params = ["latest", false];
        }
        const count = method === "eth_getStorageAt" ? 2 : 1;
        assert(
          [
            "eth_getBlockByNumber",
            "eth_getBalance",
            "eth_getTransactionCount",
            "eth_getStorageAt",
            "eth_call",
            "eth_getCode",
          ].includes(method),
        );
        assert(params.length === count || params.length === count + 1);
        const height =
          method === "eth_getBlockByNumber"
            ? "latest"
            : (params[count] ?? "latest");
        assert(
          height === "latest" || height === block,
          "Stale session revision",
        );
        const response = await fetch(node.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          redirect: "error",
          body: JSON.stringify({
            id: 1,
            jsonrpc: "2.0",
            method,
            params:
              method === "eth_getBlockByNumber"
                ? params
                : [...params.slice(0, count), "latest"],
          }),
          signal: AbortSignal.timeout(5000),
        });
        const output = (await response.json()) as {
          result?: unknown;
          error?: { code: number };
        };
        if (output.error?.code === 3)
          throw Object.assign(Error("execution reverted"), { code: 3 });
        assert(response.ok && !output.error && output.result !== undefined);
        return output.result;
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export type View = Awaited<ReturnType<typeof openView>>;
