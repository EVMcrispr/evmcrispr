import "../setup";
import { afterEach, expect, it } from "bun:test";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { RECEIVER, USDCX, XDAIX } from "../fixtures";

const fetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetch;
});

function list(...entries: [string, string, string?][]) {
  const tokens = entries.map(([symbol, address, underlyingTokenAddress]) => ({
    chainId: 100,
    symbol,
    address,
    extensions: { superTokenInfo: { type: "Wrapper", underlyingTokenAddress } },
  }));
  globalThis.fetch = (async () =>
    Response.json({ tokens })) as unknown as typeof globalThis.fetch;
}

async function resolve(input: string) {
  const evm = new Interpreter(evml.registry, {
    account: RECEIVER,
    chainId: 100,
  });
  const [action] = await evm.interpret(
    `load superfluid\nsend @superfluid:token("${input}") --value 1`,
  );
  return action;
}

it("resolves the address-qualified completion for a duplicate symbol", async () => {
  list(["USDx", XDAIX], ["USDx", USDCX]);
  expect(await resolve("USDx")).toMatchObject({ to: XDAIX });
  expect(await resolve(`USDx:${USDCX}`)).toMatchObject({ to: USDCX });
});

it("does not mistake an explicit SuperToken for an underlying address", async () => {
  list(["OTHER", XDAIX, USDCX], ["USDx", USDCX], [`USDx:${USDCX}`, XDAIX]);
  expect(await resolve(`USDx:${USDCX}`)).toMatchObject({ to: USDCX });
});

it("ignores malformed unrelated entries during address lookup", async () => {
  list(["BAD", "invalid", "invalid"], ["USDx", USDCX]);
  expect(await resolve(USDCX)).toMatchObject({ to: USDCX });
});

it("refuses a stale completion even if another symbol spells it literally", async () => {
  list(["USDx", XDAIX], [`USDx:${USDCX}`, XDAIX]);
  await expect(resolve(`USDx:${USDCX}`)).rejects.toThrow("not found");
});
