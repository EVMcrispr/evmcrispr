import { describe, expect, it } from "bun:test";
import { zeroAddress } from "viem";
import { buildRegistration } from "../../src/ethRegistrar";

const ALICE = "0x1111111111111111111111111111111111111111";
const secret = `0x${"12".repeat(32)}` as const;

describe("Ens > what a registration commits to", () => {
  it("has no resolver and no registry of subnames unless given", () => {
    expect(buildRegistration("a", ALICE, 100, { secret })).toMatchObject({
      label: "a",
      owner: ALICE,
      secret,
      duration: 100n,
      resolver: zeroAddress,
      subregistry: zeroAddress,
    });
    expect(
      buildRegistration("a", ALICE, 100, {
        secret,
        resolver: ALICE,
        subregistry: ALICE,
      }),
    ).toMatchObject({ resolver: ALICE, subregistry: ALICE });
  });

  it("refuses --reverse-record, saying how to do it on ENSv2", () => {
    expect(() =>
      buildRegistration("a", ALICE, 100, { secret, "reverse-record": true }),
    ).toThrow("set it with ens:set-primary-name");
  });

  it("refuses to go without a secret", () => {
    expect(() => buildRegistration("a", ALICE, 100, {})).toThrow(
      "missing --secret",
    );
  });
});
