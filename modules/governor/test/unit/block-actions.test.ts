import "../setup";
import { describe, expect, it } from "bun:test";
import type { BatchContext, NodesInterpreters } from "@evmcrispr/sdk";
import { collectBlockActions } from "../../src/utils";

describe("a governor block", () => {
  const told = async (around?: BatchContext) => {
    let inside: BatchContext | undefined;
    await collectBlockActions("propose", {}, {
      batchContext: around,
      interpretNode: async (
        _: unknown,
        options: { batchContext: BatchContext },
      ) => {
        inside = options.batchContext;
        return [
          { to: "0x2222222222222222222222222222222222222222", data: "0x" },
        ];
      },
    } as unknown as NodesInterpreters);
    return inside?.hasActions;
  };

  it("knows of the actions a batch around it already holds, which its reads cannot see", async () => {
    expect(await told({ name: "batch", hasActions: true })).toBe(true);
    expect(await told({ name: "batch", hasActions: false })).toBe(false);
    expect(await told()).toBe(false);
  });
});
