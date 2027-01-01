import { afterAll, beforeAll, expect, it } from "bun:test";
import { address, bytes, text } from "@evmcrispr/sdk";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
  resolveValue,
  runTypedExpression,
  sameValue,
} from "@evmcrispr/test-utils/onchain";
import {
  type Address,
  createPublicClient,
  encodeAbiParameters,
  http,
  keccak256,
  type PublicClient,
  toHex,
  walletActions,
} from "viem";

let node: LocalNode;
let client: PublicClient;
let from: Address;
let transport: ReturnType<typeof http>;
beforeAll(async () => {
  node = await startNode(["--chain-id", "1"]);
  transport = http(node.url, { retryCount: 0 });
  client = createPublicClient({ transport });
  [from] = await client.extend(walletActions).getAddresses();
  await installAssertionsCore(client);
});
afterAll(async () => {
  node.kill();
  await node.exited;
});

const hex = `0x${"12".repeat(20)}` as const;
for (const [type, kind, input] of [
  ["string", "Text", hex],
  ["bytes20", "Bytes", hex],
  ["bytes", "Bytes", hex],
  ["address", "Address", hex],
  ["bytes4", "Bytes", "0x12120000"],
  ["bytes32", "Bytes", `0x${"cd".repeat(32)}`],
] as const) {
  it(`keeps ${type} through evaluation, resolution and hashing`, async () => {
    const target = "0x3434343434343434343434343434343434343434";
    await installConstantMock(
      client,
      target,
      encodeAbiParameters([{ type }], [input]),
    );
    const env = { chainId: 1, transports: { 1: transport } };
    const read = `${target}::{f()(${type})}`;
    const run = async (expr: string) => runTypedExpression(expr, env);
    const chain = async (expr: string) => {
      const { operand, ctx } = await compileExpression(expr, env);
      return resolveValue(client, operand, {
        core: ctx.core,
        from,
      });
    };
    const off = await run(read);
    const on = await chain(read);
    const digest = keccak256(type === "string" ? toHex(input) : input);
    expect(await run(`@hash(${read})`)).toEqual({
      kind: "Bytes",
      value: digest,
    });
    expect(await chain(`@hash!(${read})`)).toEqual({
      kind: "Bytes",
      value: digest,
    });
    const make = { Address: address, Bytes: bytes, Text: text };
    const expected = make[kind](input);
    expect(off).toEqual(expected);
    expect(on).toEqual(expected);
    expect(sameValue(off, on)).toBe(true);
    if (input === hex) {
      for (const other of ["Bytes", "Address", "Text"] as const)
        expect(sameValue(on, make[other](hex))).toBe(kind === other);
    }
  });
}
