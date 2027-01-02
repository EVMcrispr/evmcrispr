import "../setup";
import { describe, expect, it } from "bun:test";
import { saidWhenUnknown } from "@evmcrispr/test-utils/evml";

/** What the box of a smart batch says of a command, before anybody knows the
 *  values it is given. */
describe("acl > in a smart batch", () => {
  it.each([
    [
      "accept-default-admin-transfer $account!",
      "Accept the admin role of a contract (call acceptDefaultAdminTransfer on a contract)",
    ],
    [
      "accept-ownership $account!",
      "Accept the ownership of a contract (call acceptOwnership on a contract)",
    ],
    [
      "cancel-default-admin-transfer $account!",
      "Cancel the admin transfer of a contract (call cancelDefaultAdminTransfer on a contract)",
    ],
    [
      "renounce-ownership $account!",
      "Renounce the ownership of a contract (call renounceOwnership on a contract)",
    ],
    [
      "rollback-default-admin-delay $account!",
      "Cancel the change of the admin transfer delay of a contract (call rollbackDefaultAdminDelay on a contract)",
    ],
    [
      "set-target-closed $account! $account! $truth!",
      "Set whether a target is closed to a value known when it runs (call setTargetClosed on a contract)",
    ],
    [
      "transfer-ownership of $account! to $account!",
      "Transfer the ownership of a contract to a new owner (call transferOwnership on a contract)",
    ],
    [
      "begin-default-admin-transfer $account! $account!",
      "Transfer the admin role to a new admin",
    ],
    [
      'schedule $account! $account! "mint(uint256)" 1',
      "Schedule mint on a target",
    ],
    [
      "change-default-admin-delay $account! $number!",
      "Change the admin transfer delay of a contract",
    ],
  ])("%s", async (command, said) => {
    expect(await saidWhenUnknown("acl", command)).toBe(said);
  });
});
