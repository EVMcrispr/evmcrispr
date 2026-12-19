import { describe, expect, it } from "bun:test";
import type { ComposeCtx } from "@evmcrispr/sdk";
import {
  ContractFunctionExecutionError,
  ContractFunctionZeroDataError,
  HttpRequestError,
  type PublicClient,
} from "viem";
import { eezBaseAbi } from "../../src/abis";
import { eezForkComposer } from "../../src/utils/forkComposer";

const FROM = "0x00000000000000000000000000000000000000aa";
const TO = "0x00000000000000000000000000000000000000bb";

/** What the composer makes of a call to `TO` on a Chiado fork whose
 *  registry read fails with `cause`. */
const composeWith = (cause: Error) =>
  eezForkComposer.compose({ from: FROM, to: TO }, {
    chainId: 10200,
    supported: true,
    traces: true,
    rpc: async () => ({ type: "CALL", from: FROM, to: TO, input: "0x" }),
    publicClient: {
      readContract: async () => {
        throw new ContractFunctionExecutionError(cause as any, {
          abi: eezBaseAbi,
          functionName: "authorizedProxies",
          args: [TO],
        });
      },
    } as unknown as PublicClient,
  } as unknown as ComposeCtx);

describe("Eez > fork composer > telling proxies apart", () => {
  it("does not take a network error for an answer", async () => {
    const err = await composeWith(
      new HttpRequestError({ url: "http://localhost", status: 502 }),
    ).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err?.message).toContain(
      `could not tell whether ${TO} is an EEZ proxy`,
    );
  });

  it("finds no proxy on a chain whose registry does not exist yet", async () => {
    expect(
      await composeWith(
        new ContractFunctionZeroDataError({
          functionName: "authorizedProxies",
        }),
      ),
    ).toBeUndefined();
  });
});
