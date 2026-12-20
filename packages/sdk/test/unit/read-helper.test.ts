import { expect, test } from "bun:test";
import { parseAbi } from "viem";
import { defineReadHelper } from "../../src/onchain/read-helper";

const abi = parseAbi([
  "function held(address account, uint256 id) view returns (uint256)",
  "function pair() view returns (uint256, uint256)",
]);
const args = [
  { name: "vault", type: "address" as const },
  { name: "id", type: "number" as const },
  { name: "account", type: "address" as const, optional: true },
];
const define = (read: object) => () =>
  defineReadHelper({
    name: "held",
    returnType: "number",
    args,
    read: {
      abi,
      function: "held",
      on: "vault",
      expects: "a vault",
      args: ["account", "id"],
      defaults: { account: `0x${"11".repeat(20)}` },
      ...read,
    },
  });

test("a read that does not fit its function is refused when it is defined", () => {
  expect(define({})).not.toThrow();
  expect(define({ function: "gone" })).toThrow("no function gone");
  expect(define({ function: "pair", args: [] })).toThrow("not clear");
  expect(define({ function: "pair", args: [], word: 1 })).not.toThrow();
  expect(define({ function: "pair", args: [], word: 2 })).toThrow("not clear");
  expect(define({ on: () => `0x${"22".repeat(20)}` })).not.toThrow();
  expect(define({ args: ["id"] })).toThrow("takes 2 argument(s)");
  expect(define({ args: ["owner", "id"] })).toThrow("no argument owner");
  expect(define({ on: "safe" })).toThrow("no argument safe");
  expect(define({ defaults: {} })).toThrow("<account> is optional");
});
