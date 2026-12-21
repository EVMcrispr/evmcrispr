import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
} from "bun:test";
import { encodeErc7579Execution } from "@evmcrispr/sdk/onchain/compiler";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  concatHex,
  createPublicClient,
  type Hex,
  http,
  padHex,
  size,
  sliceHex,
  zeroAddress,
} from "viem";
import { checkWalletInterface, first, transfers } from "./native-fork";
import { type SafeFixture, setupSafe } from "./safe-fork";
import { protectedData, protectedRequest } from "./safe-protected";
import { installProtection } from "./safe-protected-policy";

let node: LocalNode;
let unguarded: Awaited<ReturnType<typeof setupSafe>>;
let fixture: SafeFixture;
beforeAll(async () => {
  node = await startNode(["--chain-id", "31337"]);
  unguarded = await setupSafe(node);
  fixture = unguarded.protectedSafe;
});
afterAll(() => node?.kill());

let snapshot: Hex;
beforeEach(async () => {
  snapshot = await fixture.anvil.snapshot();
});
afterEach(async () => {
  await fixture.anvil.revert({ id: snapshot });
});

it("matches ERC-4337 batches and retains batch mode for one payment", () => {
  expect(protectedData()).toBe(encodeErc7579Execution(transfers()));
  expect(sliceHex(protectedData([transfers()[0]]), 4, 5)).toBe("0x01");
});

it("requires the protected profile for a signed Safe7579 self-call", async () => {
  await expect(fixture.activate()).rejects.toThrow("Incompatible Safe profile");
  await unguarded.activate();
  await unguarded.check(await protectedRequest(unguarded, "owners"), false);
});

it("refuses an unguarded replacement for a protected Safe", async () => {
  await installProtection(node, unguarded);
  await expect(unguarded.activate()).rejects.toThrow(
    "Incompatible Safe profile",
  );
  await expect(
    unguarded.safe.native(unguarded.swap("activate")),
  ).rejects.toThrow("Fixture transaction reverted");
});

it("never switches dispatch when a direct Safe acquires the supported guards and hook", async () => {
  await unguarded.activate();
  await installProtection(node, unguarded);
  await checkWalletInterface(node, unguarded.wallet, 0);
  for (const route of ["owners", "validator"] as const) {
    await unguarded.check(await protectedRequest(unguarded, route), false);
    await unguarded.check(await unguarded.request(route), false);
  }
  await unguarded.restore();
});

it("refuses an unrecognized guard runtime before migration and at verification", async () => {
  const { guard } = await installProtection(node, fixture);
  const client = createPublicClient({ transport: http(node.url) });
  // An unreachable STOP changes only the test guard's runtime hash.
  const bytecode = concatHex([
    (await client.getCode({ address: guard }))!,
    "0x00",
  ]);
  const initial = await fixture.anvil.snapshot();
  await fixture.anvil.setCode({ address: guard, bytecode });
  await expect(fixture.activate()).rejects.toThrow("Incompatible Safe profile");
  await fixture.anvil.revert({ id: initial });
  await fixture.activate();
  await fixture.anvil.setCode({ address: guard, bytecode });
  for (const route of ["owners", "validator"] as const) {
    await fixture.check(await protectedRequest(fixture, route), false);
    await fixture.check(await fixture.request(route), false);
  }
});

it("approves only the protected batch for either authority within the prefix budget", async () => {
  await installProtection(node, fixture);
  await fixture.activate();
  await checkWalletInterface(node, fixture.wallet, 1);
  for (const route of ["owners", "validator"] as const) {
    await fixture.check(await fixture.request(route), false);
    for (let n = 1; n <= 8; n++) {
      const payments = Array.from({ length: n }, () => ({
        to: first,
        value: 1n,
      }));
      const request = await protectedRequest(fixture, route, payments);
      const { result } = await fixture.check(request, true);
      const prefix =
        result.gasUsed +
        100n +
        request.frames
          .filter((f) => f.mode === 3)
          .reduce((sum, f) => sum + f.limits.execution, 0n);
      expect(prefix).toBeLessThanOrEqual(100000n);
      if (n === 8)
        console.info(
          `Protected Safe7579 ${route} eight-payment verification prefix`,
          prefix,
        );
    }
  }
});

it("rejects extra frames, non-batch modes, malformed ABI and disallowed payments", async () => {
  await installProtection(node, fixture);
  await fixture.activate();
  const request = await protectedRequest(fixture, "owners");
  await fixture.check(request, true);
  const frames = request.frames.slice(0, -1);
  const body = request.frames.at(-1)!;
  if (body.mode !== 2) throw Error();
  const reject = (data: Hex) =>
    fixture.check(
      { ...request, frames: [...frames, { ...body, data }] },
      false,
    );
  for (const change of [
    { target: first },
    { valueWei: 1n },
    { mode: 0 as const },
    { flags: 1 },
  ])
    await fixture.check(
      { ...request, frames: [...frames, { ...body, ...change }] },
      false,
    );
  await fixture.check({ ...request, frames: [...frames, body, body] }, false);
  for (const actions of [
    [],
    Array.from({ length: 9 }, () => ({ to: first, value: 1n })),
    ...[
      { to: zeroAddress, value: 1n },
      { to: fixture.wallet, value: 1n },
      { to: first, value: 0n },
    ].map((item) => [transfers()[0], item]),
  ])
    await reject(protectedData(actions));
  const data = body.data;
  await reject(concatHex([data, "0x00"]));
  await reject(sliceHex(data, 0, size(data) - 1));
  // Alter one ABI word at a time, keeping the rest of the signed payload intact.
  const replace = (start: number, word: Hex) => {
    const end = start + size(word);
    return concatHex([
      sliceHex(data, 0, start),
      word,
      end === size(data) ? "0x" : sliceHex(data, end),
    ]);
  };
  for (const start of [0, 5, 35]) await reject(replace(start, "0xff"));
  await reject(replace(4, "0x00")); // single
  await reject(replace(5, "0x01")); // try
  await reject(replace(4, "0xff")); // delegatecall
  // Outer bytes offset and length, array offset, count, both tuple offsets,
  // then the target, bytes offset and bytes length in each tuple.
  for (const start of [
    36, 68, 100, 132, 164, 196, 228, 292, 324, 356, 420, 452,
  ])
    await reject(replace(start, padHex("0x01", { size: 32, dir: "right" })));
});
