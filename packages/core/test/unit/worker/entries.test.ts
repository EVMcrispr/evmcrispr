import { describe, expect, it } from "bun:test";
import type { Entry } from "@evmcrispr/sdk/host";

import { classifyError } from "../../../src/interpreter/classify";
import { deserializeError, serializeError } from "../../../src/worker/protocol";

describe("worker entries", () => {
  it("entry messages are cloneable", () => {
    const entry: Entry = {
      id: "box-1",
      state: "active",
      severity: "info",
      permanent: true,
      title: "CoW TWAP 0x45…",
      detail: "1/4 executed",
      history: ["Waiting"],
      amount: { done: 1, total: 4 },
      links: { Order: "https://explorer.cow.fi/gc/orders/0x" },
      simulated: false,
    };
    expect(structuredClone({ kind: "entry", id: "run", entry })).toEqual({
      kind: "entry",
      id: "run",
      entry,
    });
  });

  it("a wallet rejection (EIP-1193 4001) still classifies as rejected across the boundary", () => {
    const raw = Object.assign(new Error("User denied transaction signature"), {
      code: 4001,
    });
    const wrapped = new Error("Transaction failed", { cause: raw });
    const revived = deserializeError(structuredClone(serializeError(wrapped)));
    expect(classifyError(revived)).toEqual({
      kind: "rejected",
      reason: "Rejected in wallet",
    });
  });
});
