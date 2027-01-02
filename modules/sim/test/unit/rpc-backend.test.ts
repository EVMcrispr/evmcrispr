import "../setup";
import { expect, it } from "bun:test";
import { createPublicClient } from "viem";
import { anvilUrl } from "../../../../scripts/anvil-config";
import { createRpcBackend } from "../../src/lib/rpc-backend";
import { describeBackendSuite } from "./backend-suite";

// The node behind the suite's upstream (the test anvil) runs eth_simulateV1.
// It simulates the blocks after the forked one.
describeBackendSuite("Rpc Backend (unit)", "rpc", createRpcBackend, {
  laterBlocks: true,
});

it("keeps consecutive one-second waits contiguous in a replay", async () => {
  const backend = await createRpcBackend({
    upstreamRpcUrl: anvilUrl(),
    chainId: 100,
  });
  const rpc = (method: string, ...params: unknown[]) =>
    backend.handleAction({ type: "rpc", method, params });
  const address = "0x00000000000000000000000000000000000e1119";
  await rpc("rpc_setBalance", address, "0x42");
  for (let i = 0; i < 2; i++) {
    await rpc("evm_increaseTime", "0x1");
    await rpc("rpc_mine", "0x1");
  }
  const client = createPublicClient({ transport: backend.transport });
  expect(await client.getBalance({ address })).toBe(0x42n);
});

it("says the reason of a revert the node gives as text only", async () => {
  // Some nodes put the revert data in the error, and one in between (anvil,
  // for the block it forked) leaves it out.
  const node = Bun.serve({
    port: 0,
    async fetch(request) {
      const asked = await request.text();
      const reply = (await (
        await fetch(anvilUrl(), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: asked,
        })
      ).json()) as any;
      if (asked.includes("eth_simulateV1"))
        for (const { calls } of reply.result ?? [])
          for (const call of calls)
            if (call.status === "0x0") {
              call.returnData = "0x";
              call.error = { code: 3, message: "execution reverted: nope" };
            }
      return Response.json(reply);
    },
  });
  try {
    const backend = await createRpcBackend({
      upstreamRpcUrl: node.url.href,
      chainId: 100,
    });
    const reverter = "0x00000000000000000000000000000000000e1119";
    // PUSH0 PUSH0 REVERT
    await backend.handleAction({
      type: "rpc",
      method: "rpc_setCode",
      params: [reverter, "0x5f5ffd"],
    } as never);
    await expect(
      backend.handleAction({
        from: "0x00000000000000000000000000000000000a11ce",
        to: reverter,
        data: "0x",
      } as never),
    ).rejects.toThrow(/^nope$/);
  } finally {
    void node.stop(true);
  }
});
