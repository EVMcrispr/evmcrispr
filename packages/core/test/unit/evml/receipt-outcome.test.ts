import { describe, expect, it } from "bun:test";
import type { TransactionAction } from "@evmcrispr/sdk";
import {
  blockOf,
  checkReceiptOutcome,
} from "../../../src/interpreter/outcomes";

const address = "0x1111111111111111111111111111111111111111";
const successTopic = `0x${"11".repeat(32)}` as const;
const failureTopic = `0x${"22".repeat(32)}` as const;
const id = `0x${"33".repeat(32)}` as const;
const action: TransactionAction = {
  to: address,
  receiptCheck: { address, successTopic, failureTopic, eventIdentifier: id },
};
describe("receipt event outcomes", () => {
  it("accepts only exact numeric or hexadecimal block numbers", () => {
    for (const blockNumber of [42, 42n, "0x2a"])
      expect(blockOf({ blockNumber })).toBe(42n);
    for (const blockNumber of [-1, -1n, 0.1, 2 ** 53, "42", "0x", true])
      expect(blockOf({ blockNumber })).toBeUndefined();
  });

  it("checks a transaction's inner outcome inside a smart batch", () => {
    const batch = {
      type: "smartBatch",
      chainId: 1,
      from: address,
      plan: {
        version: 1,
        salt: id,
        chainId: 1,
        account: address,
        route: "executor",
        executor: address,
        storage: address,
        steps: [{ kind: "transaction", action, label: "execute" }],
        captures: [],
        dependencies: [],
      },
    } satisfies Parameters<typeof checkReceiptOutcome>[0];
    expect(() =>
      checkReceiptOutcome(batch, {
        status: "success",
        logs: [{ address, topics: [failureTopic], data: id }],
      }),
    ).toThrow("ExecutionFailure");
  });

  it("checks a CREATE receipt against the address bound by the script", () => {
    const deployment = {
      data: "0x6000",
      expectedContractAddress: address,
    } as const;
    expect(() =>
      checkReceiptOutcome(deployment, { contractAddress: address }),
    ).not.toThrow();
    for (const contractAddress of [null, undefined, "0x1234"]) {
      expect(() =>
        checkReceiptOutcome(deployment, { contractAddress }),
      ).toThrow("missing the contract address");
    }
  });
  for (const indexed of [false, true]) {
    const log = (topic: string) => ({
      address,
      topics: indexed ? [topic, id] : [topic],
      data: indexed ? "0x" : id,
    });
    it(`rejects removed or unrelated ${indexed ? "indexed" : "unindexed"} evidence`, () => {
      for (const change of [
        { removed: true },
        { transactionHash: failureTopic },
        { blockHash: failureTopic },
      ]) {
        expect(() =>
          checkReceiptOutcome(action, {
            transactionHash: id,
            blockHash: successTopic,
            logs: [{ ...log(successTopic), ...change }],
          }),
        ).toThrow();
      }
    });
    it(`checks ${indexed ? "indexed" : "unindexed"} identifiers and distinguishes inner failure`, () => {
      expect(() =>
        checkReceiptOutcome(action, { logs: [log(successTopic)] }),
      ).not.toThrow();
      expect(() =>
        checkReceiptOutcome(action, { logs: [log(failureTopic)] }),
      ).toThrow("ExecutionFailure");
      expect(() =>
        checkReceiptOutcome(action, {
          logs: [
            {
              ...log(successTopic),
              address: "0x2222222222222222222222222222222222222222",
            },
          ],
        }),
      ).toThrow("missing");
      expect(() =>
        checkReceiptOutcome(action, {
          logs: [
            indexed
              ? { ...log(successTopic), topics: [successTopic, failureTopic] }
              : { ...log(successTopic), data: failureTopic },
          ],
        }),
      ).toThrow("missing");
    });
  }
});
