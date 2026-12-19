import "../setup";
import { describe, expect, it } from "bun:test";
import type { Module } from "@evmcrispr/sdk";
import { createPublicClient, custom, RpcRequestError } from "viem";
import { creditToken } from "../../src/utils/sim";

const TOKEN = "0x2222222222222222222222222222222222222222";
const WHO = "0x3333333333333333333333333333333333333333";
/** A module whose chain answers a call with what `request` gives. */
const on = (request: () => Promise<unknown>) =>
  ({
    getClient: async () =>
      createPublicClient({
        transport: custom({ request }, { retryCount: 0 }),
      }),
  }) as unknown as Module;

describe("crediting a delivery on a fork", () => {
  it("adds to what the recipient holds", async () => {
    const action = await creditToken(
      on(async () => `0x${7n.toString(16).padStart(64, "0")}`),
      TOKEN,
      WHO,
      5n,
    );
    expect(action).toMatchObject({ params: [TOKEN, WHO, "0xc"] });
  });

  it("counts a token with no code as nothing held", async () => {
    const action = await creditToken(
      on(async () => "0x"),
      TOKEN,
      WHO,
      5n,
    );
    expect(action).toMatchObject({ params: [TOKEN, WHO, "0x5"] });
  });

  it("fails when the balance could not be asked for, instead of taking it away", async () => {
    const down = on(async () => {
      throw new RpcRequestError({
        body: {},
        error: { code: -32005, message: "limit exceeded" },
        url: "http://node",
      });
    });
    await expect(creditToken(down, TOKEN, WHO, 5n)).rejects.toThrow(
      "limit exceeded",
    );
  });
});
