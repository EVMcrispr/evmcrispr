import "../setup";
import { describe, expect, it } from "bun:test";
import { saidWhenUnknown } from "@evmcrispr/test-utils/evml";

/** What the box of a smart batch says of a command, before anybody knows the
 *  values it is given. */
describe("governor > in a smart batch", () => {
  it.each([
    [
      "delegate $account! to $account!",
      "Delegate the votes of a token to a delegatee (call delegate on a contract)",
    ],
    [
      "timelock-cancel $account! $hash!",
      "Cancel scheduled operation known when it runs (call cancel on a contract)",
    ],
    ["vote $account! $number! for", "Vote for proposal (known when it runs)"],
  ])("%s", async (command, said) => {
    expect(await saidWhenUnknown("governor", command)).toBe(said);
  });
});
