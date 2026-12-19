import "../setup";
import { expect, it } from "bun:test";
import type { CommandReport, Words } from "@evmcrispr/sdk";
import { readWords } from "@evmcrispr/sdk/host";
import { named } from "../../src/named";

it("leaves an address only the chain knows out of the title, with the word before it", () => {
  const title = (about: unknown) => {
    let said: Words | undefined;
    const report = {
      task(words: Words) {
        said = words;
        return { send: () => ({}) };
      },
    } as unknown as CommandReport;
    named(report, {} as never, "Cancel the admin transfer of", about, {
      does: "cancel",
      noun: "cancellation",
    } as never);
    return readWords(said as never, {} as never);
  };
  expect(JSON.stringify(title({ runtime: true }))).not.toContain(" of");
  expect(
    JSON.stringify(title("0x2222222222222222222222222222222222222222")),
  ).toContain("transfer of");
});
