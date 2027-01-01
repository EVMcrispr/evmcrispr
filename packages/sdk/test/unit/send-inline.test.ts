import { describe, expect, it } from "bun:test";
import type { PublicClient } from "viem";
import { sendInline } from "../../src/utils/sendInline";

const HASH = `0x${"ab".repeat(32)}` as const;
const TO = "0x0000000000000000000000000000000000000001";

/** A module whose client answers `receipt` for any hash it is asked about. */
const moduleWith = (receipt: unknown) => {
  const asked: string[] = [];
  return {
    asked,
    getClient: async () =>
      ({
        waitForTransactionReceipt: async ({ hash }: { hash: string }) => {
          asked.push(hash);
          return receipt;
        },
      }) as unknown as PublicClient,
  };
};

const host = (answer: unknown) => ({
  actionCallback: async () => answer,
});

describe("sendInline", () => {
  it("needs an execution context with a wallet", async () => {
    await expect(
      sendInline(moduleWith(undefined), {}, { to: TO, data: "0x" }),
    ).rejects.toThrow("needs an execution context with a wallet");
  });

  it("waits for the receipt of the hash the wallet answers", async () => {
    const module = moduleWith({ status: "success", transactionHash: HASH });
    const receipt = await sendInline(module, host(HASH), { to: TO });
    expect(receipt.status).toBe("success");
    expect(module.asked).toEqual([HASH]);
  });

  it("waits for the receipt of a hash the host wraps in an object", async () => {
    const module = moduleWith({ status: "success", transactionHash: HASH });
    await sendInline(module, host({ transactionHash: HASH }), { to: TO });
    expect(module.asked).toEqual([HASH]);
  });

  it("does not accept an unrelated successful receipt for an inline send", async () => {
    const module = moduleWith({
      status: "success",
      transactionHash: `0x${"cc".repeat(32)}`,
    });
    await expect(sendInline(module, host(HASH), { to: TO })).rejects.toThrow(
      "receipt",
    );
  });

  it("takes a receipt the host answers as it is", async () => {
    const module = moduleWith(undefined);
    const receipt = await sendInline(
      module,
      host({ status: "success", contractAddress: TO }),
      { data: "0x00" },
    );
    expect(receipt.contractAddress).toBe(TO);
    expect(module.asked).toEqual([]);
  });

  it("refuses malformed hashes on successful host receipts", async () => {
    await expect(
      sendInline(
        moduleWith(undefined),
        host({ status: "success", transactionHash: "0x12" }),
        { to: TO },
      ),
    ).rejects.toThrow("transaction hash");
  });

  it("refuses an answer that is not a transaction hash", async () => {
    await expect(
      sendInline(moduleWith(undefined), host("0x1234"), { to: TO }),
    ).rejects.toThrow("not a transaction hash");
  });

  it("refuses a transaction that did not succeed, naming what it was", async () => {
    await expect(
      sendInline(moduleWith(undefined), host({ status: "reverted" }), {
        to: TO,
      }),
    ).rejects.toThrow("the transaction did not succeed (status reverted)");
    await expect(
      sendInline(moduleWith(undefined), host({ status: "reverted" }), {
        data: "0x00",
      }),
    ).rejects.toThrow("the deployment did not succeed");
    await expect(
      sendInline(moduleWith(undefined), host({ status: "reverted" }), {
        type: "rpc",
        method: "eth_sendRawTransaction",
        params: ["0x00"],
      }),
    ).rejects.toThrow("the transaction did not succeed");
  });

  it("strips control and bidi characters from what the host reports", async () => {
    const error = await sendInline(
      moduleWith(undefined),
      host({ status: "reverted", reason: "a‮b\u0007c" }),
      { to: TO },
    ).catch((e: Error) => e);
    expect((error as Error).message).toEndWith(": abc");
  });
});
