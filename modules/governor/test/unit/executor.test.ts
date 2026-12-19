import { expect, it } from "bun:test";
import type { Module } from "@evmcrispr/sdk";
import { createPublicClient, http } from "viem";
import { governorExecutor } from "../../src/utils";

// Who a governor's proposals execute from decides what they may do: a
// timelock the network did not tell us about is not a governor without one.

const governor = "0x00000000000000000000000000000000000000aa";
const executor = async (answer: () => Response) => {
  const server = Bun.serve({ port: 0, fetch: answer });
  const client = createPublicClient({
    transport: http(server.url.href, { retryCount: 0 }),
  });
  try {
    return await governorExecutor(
      { getClient: async () => client } as unknown as Module,
      governor,
    );
  } finally {
    server.stop(true);
  }
};

it("is the governor itself when it has no timelock", async () => {
  expect(
    await executor(() =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: 3, message: "execution reverted" },
      }),
    ),
  ).toBe(governor);
});

it("is not guessed when the network does not answer", async () => {
  await expect(
    executor(() => new Response("busy", { status: 503 })),
  ).rejects.toThrow("the network did not answer");
});
