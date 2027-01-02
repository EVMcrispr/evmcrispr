import "../setup";
import { describe, expect, it } from "bun:test";
import { saidWhenUnknown } from "@evmcrispr/test-utils/evml";

/** What the box of a smart batch says of a command, before anybody knows the
 *  values it is given. */
describe("token > in a smart batch", () => {
  it.each([
    [
      "approve $number! $account! for $account!",
      "Approve an amount for a spender (call approve on a contract)",
    ],
    ["burn $number! $account!", "Burn an amount (call burn on a contract)"],
    [
      "burn-from $number! $account! from $account!",
      "Burn an amount of an account (call burnFrom on a contract)",
    ],
    [
      "mint $number! $account! to $account!",
      "Mint an amount to an account (call mint on a contract)",
    ],
    [
      "transfer $number! $account! to $account!",
      "Transfer an amount to a recipient (call transfer on a contract)",
    ],
    [
      "transfer-from $number! $account! from $account! to $account!",
      "Transfer an amount from an owner to a recipient (call transferFrom on a contract)",
    ],
    [
      "set-approval-for-all $account! $account! $truth!",
      "Approve or revoke an operator for all of a token (call setApprovalForAll on a contract)",
    ],
  ])("%s", async (command, said) => {
    expect(await saidWhenUnknown("token", command)).toBe(said);
  });
});
