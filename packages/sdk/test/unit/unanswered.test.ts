import { afterAll, describe, expect, it } from "bun:test";
import {
  createPublicClient,
  custom,
  encodeErrorResult,
  http,
  type PublicClient,
  parseAbi,
} from "viem";
import {
  isChainFailure,
  RevertError,
  rethrowUnanswered,
} from "../../src/errors";
import { classifyAddress } from "../../src/utils/address-info";
import { nativeAmount } from "../../src/utils/format";

const address = "0x00000000000000000000000000000000000000aa";
const abi = parseAbi(["function name() view returns (string)"]);

// A node that says, over HTTP, what `answer` says.
let answer: () => Response | Promise<Response>;
const server = Bun.serve({ port: 0, fetch: () => answer() });
afterAll(() => server.stop(true));
const client = (url = server.url.href) =>
  createPublicClient({ transport: http(url, { retryCount: 0, timeout: 200 }) });
const rpc = (body: object) => () =>
  Response.json({ jsonrpc: "2.0", id: 1, ...body });

const outcome = async (
  from: Pick<PublicClient, "readContract"> = client(),
): Promise<unknown> => {
  try {
    await from.readContract({ address, abi, functionName: "name" });
  } catch (error) {
    try {
      rethrowUnanswered(error);
      return "refused";
    } catch (unanswered) {
      return (unanswered as Error).message;
    }
  }
};

describe("a read that failed", () => {
  it("was refused by the contract: it reverted, with or without data, or has no code", async () => {
    answer = rpc({ error: { code: 3, message: "execution reverted" } });
    expect(await outcome()).toBe("refused");
    answer = rpc({ error: { code: -32000, message: "execution reverted" } });
    expect(await outcome()).toBe("refused");
    answer = rpc({ result: "0x" });
    expect(await outcome()).toBe("refused");
  });

  it("was refused even when the contract's own words sound like a busy RPC", async () => {
    const data = encodeErrorResult({
      abi: parseAbi(["error Error(string)"]),
      errorName: "Error",
      args: ["too many requests"],
    });
    answer = rpc({
      error: {
        code: 3,
        message: "execution reverted: too many requests",
        data,
      },
    });
    expect(await outcome()).toBe("refused");
  });

  it("was not answered: a busy, broken, slow or absent RPC", async () => {
    answer = () => new Response("slow down", { status: 429 });
    expect(await outcome()).toContain("the network did not answer");
    answer = () => new Response("oops", { status: 503 });
    expect(await outcome()).toContain("the network did not answer");
    answer = rpc({ error: { code: -32005, message: "limit exceeded" } });
    expect(await outcome()).toContain("the network did not answer");
    answer = () => Bun.sleep(400).then(() => new Response("late"));
    expect(await outcome()).toContain("the network did not answer");
    expect(await outcome(client("http://127.0.0.1:1"))).toContain(
      "the network did not answer",
    );
  });

  it("was not answered, however a provider words its own trouble", async () => {
    for (const [status, code, message] of [
      [429, 429, "rate limit exceeded"],
      [429, -32007, "50/second request limit reached"],
      [429, 15, "Too many request, try again later"],
      [408, 30, "Request timeout on the free tier"],
      [401, -32001, "Unauthorized"],
      [200, -32000, "header not found"],
      [200, -32000, "execution aborted (timeout = 5s)"],
      [503, -32603, "service temporarily unavailable"],
      [200, -32603, "Internal error"],
    ] as const) {
      answer = () =>
        Response.json(
          { jsonrpc: "2.0", id: 1, error: { code, message } },
          { status },
        );
      expect(await outcome()).toBe(
        `the network did not answer, try again (${message})`,
      );
    }
  });

  it("was refused by a call that ran and failed, however a node words it", async () => {
    for (const [code, message] of [
      [-32000, "invalid opcode: INVALID"],
      [-32000, "out of gas"],
      [-32603, "EVM error InvalidFEOpcode"],
      [-32015, "VM execution error."],
      [-32603, "VM Exception while processing transaction: revert"],
    ] as const) {
      answer = rpc({ error: { code, message } });
      expect(await outcome()).toBe("refused");
    }
  });

  it("was refused when a bare call's revert data says so", async () => {
    const data = encodeErrorResult({
      abi: parseAbi(["error Error(string)"]),
      errorName: "Error",
      args: ["too many requests"],
    });
    for (const code of [3, -32603, -32000, -32015]) {
      answer = rpc({ error: { code, message: "too many requests", data } });
      const error = await client()
        .call({ to: address, data: "0x06fdde03" })
        .catch((err: unknown) => err);
      expect(() => rethrowUnanswered(error)).not.toThrow();
    }
  });

  it("names no URL, which can hold a key", async () => {
    answer = () => new Response("slow down", { status: 429 });
    expect(await outcome()).not.toContain("http");
  });

  it("was not answered when the RPC a simulation forks did not", async () => {
    const fork = createPublicClient({
      transport: custom(
        {
          request: async () => {
            throw new Error("upstream RPC returned HTTP 503 for eth_getCode");
          },
        },
        { retryCount: 0 },
      ),
    });
    expect(await outcome(fork)).toContain("the network did not answer");
  });
});

describe("a fork whose RPC failed, which it reports as a failed call", () => {
  const thrown = async () => {
    try {
      await client().readContract({ address, abi, functionName: "name" });
    } catch (error) {
      return error;
    }
  };

  it("is not a revert, for @reverts and @orElse either", async () => {
    answer = rpc({
      error: { code: -32603, message: "upstream RPC returned HTTP 503" },
    });
    expect(isChainFailure(await thrown())).toBe(false);
    expect(await outcome()).toContain("the network did not answer");
    answer = rpc({ error: { code: 3, message: "execution reverted" } });
    expect(isChainFailure(await thrown())).toBe(true);
  });

  it("is told from a contract that reverted with such words", () => {
    const error = new RevertError("reverted: too many requests", "0x08c379a0");
    expect(isChainFailure(error)).toBe(true);
    expect(() => rethrowUnanswered(error)).not.toThrow();
  });
});

describe("an account whose code could not be read", () => {
  it("is not said to be an EOA", async () => {
    answer = () => new Response("", { status: 503 });
    expect((await classifyAddress(address, client(), undefined))?.kind).toBe(
      "unknown",
    );
    answer = rpc({ result: "0x" });
    expect((await classifyAddress(address, client(), undefined))?.kind).toBe(
      "eoa",
    );
  });
});

it("a balance too small to show is not shown as zero", () => {
  expect(nativeAmount(1n, "ETH")).toBe("<0.000001 ETH");
  expect(nativeAmount(0n, "ETH")).toBe("0 ETH");
  expect(nativeAmount(1_100_000_100_000_000_000n, "ETH")).toBe("1.1 ETH");
  expect(nativeAmount(1_234_567n * 10n ** 18n, "ETH")).toBe("1,234,567 ETH");
});
