import { describe, expect, it } from "bun:test";
import { ErrorException, RevertError } from "@evmcrispr/sdk";
import { createPublicClient } from "viem";
import { CallHalted, forkTransport } from "../../src/lib/backend";

/** How often a fork is asked when it answers with `errors` first. */
async function asked(
  errors: Error[],
  {
    signal,
    config,
  }: { signal?: AbortSignal; config?: { retryCount: number } } = {},
) {
  let times = 0;
  const transport = forkTransport(async () => {
    const error = errors[times++];
    if (error) throw error;
    return "0x7";
  }, signal);
  const request = config
    ? transport(config).request
    : createPublicClient({ transport }).request;
  const answer = await (request as any)({
    method: "eth_call",
    params: [{}],
  }).catch((err: Error) => err);
  return { times, answer };
}

const broken = () => new ErrorException("upstream RPC returned HTTP 502");

describe("Sim > the transport of an in-process fork", () => {
  it("does not ask again for a call that reverts", async () => {
    const reverted = new RevertError("no", "0x1234");
    const { times, answer } = await asked([reverted]);
    expect(times).toBe(1);
    // Its data still reaches whoever reads the error.
    expect((answer as Error).cause).toBe(reverted);
  });

  it("does not ask again for a call that halts", async () => {
    expect((await asked([new CallHalted("out of gas")])).times).toBe(1);
  });

  it("asks again when the chain's RPC failed", async () => {
    expect(await asked([broken(), broken()])).toEqual({
      times: 3,
      answer: "0x7",
    });
  });

  it("does not ask again once the run is cancelled", async () => {
    const signal = AbortSignal.abort();
    expect((await asked([broken()], { signal })).times).toBe(1);
  });

  it("asks once when it is told to", async () => {
    const once = { config: { retryCount: 0 } };
    expect((await asked([broken()], once)).times).toBe(1);
  });
});
