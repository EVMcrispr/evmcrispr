import { afterAll, beforeAll, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Address,
  concatHex,
  createPublicClient,
  encodeFunctionData,
  getAddress,
  http,
  padHex,
  parseEventLogs,
  toFunctionSelector,
} from "viem";
import policies from "../fixtures/safe-policies.json";
import {
  assertNativeCalls,
  first,
  operationResult,
  second,
  transfers,
} from "./native-fork";
import { type SafeFixture, setupSafe } from "./safe-fork";
import { hookAbi, installProtection } from "./safe-protected-policy";

let node: LocalNode;
let fixture: SafeFixture;
let hook: Address;
beforeAll(async () => {
  const source = readFileSync(
    new URL("../fixtures/Safe7579TestHook.sol", import.meta.url),
  );
  expect(createHash("sha256").update(source).digest("hex")).toBe(
    policies.localHookSourceHash,
  );
  node = await startNode(["--chain-id", "31337"]);
  fixture = (await setupSafe(node)).protectedSafe;
  ({ hook } = await installProtection(node, fixture));
}, 60000);
afterAll(() => node?.kill());

for (const route of ["owners", "validator"] as const) {
  it(`enforces the second recipient on the original Safe via ${route}`, async () => {
    const { safe, client } = fixture;
    const denied = padHex("0x9992", { size: 20 });
    const balance = (address: Address) => client.getBalance({ address });
    for (const permitted of [true, false]) {
      const calls = transfers();
      if (!permitted) calls[1].to = denied;
      const before = await Promise.all([first, second, denied].map(balance));
      const [signed] = await safe.sign([calls], route);
      const receipt = await safe.handleOps([signed]);
      expect(
        operationResult(
          receipt,
          safe.entryPoint,
          safe.address,
          signed.userOpHash,
        ).success,
      ).toBe(permitted);
      const events = parseEventLogs({
        abi: hookAbi,
        logs: receipt.logs.filter(
          (log) => getAddress(log.address) === getAddress(hook),
        ),
      });
      expect(events.map((e) => [e.eventName, e.args.caller])).toEqual(
        permitted
          ? [
              ["Pre", getAddress(safe.entryPoint)],
              ["Post", getAddress(safe.entryPoint)],
            ]
          : [],
      );
      assertNativeCalls(safe.address, receipt.logs, permitted);
      expect(await Promise.all([first, second, denied].map(balance))).toEqual(
        permitted ? [before[0] + 7n, before[1] + 12n, before[2]] : before,
      );
    }
  });
}

it("the transaction guard refuses extra migration data, value and owner calls to adapter-only selectors", async () => {
  const { safe, swap } = fixture;
  const client = createPublicClient({ transport: http(node.url) });
  const transition = swap("activate");
  const pre = encodeFunctionData({
    abi: hookAbi,
    functionName: "preCheck",
    args: [safe.address, 0n, "0x"],
  });
  const post = encodeFunctionData({
    abi: hookAbi,
    functionName: "postCheck",
    args: [padHex(safe.address)],
  });
  for (const action of [
    { ...transition, data: concatHex([transition.data, "0x00"]) },
    { ...transition, value: 1n },
    { to: hook, data: pre },
    { to: hook, data: post },
    {
      to: safe.validator,
      data: toFunctionSelector(
        "validateUserOp((address,uint256,bytes,bytes,bytes32,uint256,bytes32,bytes,bytes),bytes32)",
      ),
    },
  ]) {
    await expect(safe.native(action)).rejects.toThrow(
      "Fixture transaction reverted",
    );
    // Confirm the policy rejected it before invoking the helper, hook or validator.
    const [hash] = (await client.getBlock({ blockTag: "latest" })).transactions;
    const trace = await client.transport.request({
      method: "debug_traceTransaction",
      params: [hash, { tracer: "callTracer" }],
    });
    expect(trace).toMatchObject({
      output: expect.stringMatching(
        `^${toFunctionSelector("PolicyReverted(address,bytes)")}`,
      ),
    });
  }
});
