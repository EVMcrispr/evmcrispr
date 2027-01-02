import "../setup";
import { describe, expect, it } from "bun:test";
import { evml } from "@evmcrispr/core";

const errors = async (source: string) =>
  (await evml([`load receipts\n${source}`] as never).validate()).diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => d.code);

describe("an on-chain helper that counts its own arguments", () => {
  it("is not held to those of its off-chain face", async () => {
    expect(await errors("assert [@receipts:tx.from! == @me]")).toEqual([]);
    expect(
      await errors(
        "assert [@receipts:block.hash!(@receipts:block.number! - 1) != 0x00]",
      ),
    ).toEqual([]);
  });

  it("leaves the off-chain face checked", async () => {
    expect(await errors("print @receipts:tx.from")).toContain("arg-count");
  });
});
