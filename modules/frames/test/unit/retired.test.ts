import { expect, it } from "bun:test";
import { moduleActionDef } from "@evmcrispr/sdk";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import { custom } from "viem";
import Frames from "../../src";

const account = "0x1111111111111111111111111111111111111111";
const removed = /has no (command|helper)/;
const body = "(\n print 42\n send @me --value 1\n)";
for (const [source, reason] of [
  [`load frames\nframes:tx --gas @balance(ETH @me) ${body}`, /--account/],
  [
    `load frames\nframes:tx --account ${account} --max-fee 1000000 --max-priority-fee-per-gas 1 --gas @balance(ETH @me) --gas 100000 ${body}`,
    /duplicate/i,
  ],
  [
    `load frames\nframes:tx --gas @balance(ETH @me) --mempool canonical ${body}`,
    /mempool/,
  ],
  [
    "load frames\nframes:new-account $a --salt @balance(ETH @me)",
    /--validator/,
  ],
  [
    `load frames\nframes:new-account $a --validator ${account} --init-data 0xab --salt @balance(ETH @me) --salt 1`,
    /duplicate/i,
  ],
  [`load frames\nframes:tx --gas 100000 ${body}`, /--account/],
  [
    `load frames [tx]\ntx --account ${account} --gas 100000 ${body}`,
    /--max-fee/,
  ],
  ["load frames\nframes:new-account $a", /--validator/],
  [`load frames [new-account]\nnew-account $a --owner ${account}`, /owner/],
  [`load frames\nframes:new-sponsor $s --for ${account}`, removed],
  [`load frames [new-sponsor]\nnew-sponsor $s --for ${account}`, removed],
  [`load frames\nprint @frames:account(${account})`, removed],
  [`load frames [@account]\nprint @account(${account})`, removed],
  ["load frames [verify]\nverify @me --approve both", removed],
  [`load frames [post-verify]\npost-verify ${body}`, removed],
  [`load frames\nframes:default ${body}`, /inside frames:tx/],
] as const) {
  it(`refuses unsupported usage before any calls or body effects: ${source.split("\n")[1]}`, async () => {
    const effects: string[] = [];
    const transport = custom(
      {
        async request({ method }) {
          effects.push(method);
          if (method === "eth_getBalance") return "0x186a0";
          throw Error("Unexpected RPC");
        },
      },
      { retryCount: 0 },
    );
    const evm = new Interpreter(createEvml().use(Frames).registry, {
      chainId: 31337,
      account,
      transports: { 31337: transport },
      onOutput: (s) => effects.push(s),
    });
    await expect(evm.interpret(source)).rejects.toThrow(reason);
    expect(effects).toEqual([]);
  });
}

it("does not resolve a stale frame action for sending or simulation", () => {
  expect(moduleActionDef("frames", "frame")).toBeUndefined();
  expect(Reflect.get(Frames.actions, "frame")).toBeUndefined();
});
