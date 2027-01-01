import "../setup";
import { describe, expect, it } from "bun:test";
import { saidWhenUnknown } from "@evmcrispr/test-utils/evml";

/** What the box of a smart batch says of a command, before anybody knows the
 *  values it is given. */
describe("proxies > in a smart batch", () => {
  it.each([
    [
      "upgrade-beacon $account! to $account!",
      "Upgrade the beacon (known when it runs) to an implementation (call upgradeTo on a contract)",
    ],
  ])("%s", async (command, said) => {
    expect(await saidWhenUnknown("proxies", command)).toBe(said);
  });
});
