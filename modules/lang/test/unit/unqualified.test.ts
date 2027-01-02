import "../setup";
import { describe, expect, it } from "bun:test";
import { evml } from "@evmcrispr/core";

const warnings = async (source: string) =>
  (await evml([source] as never).validate()).diagnostics
    .filter((d) => d.code === "unqualified-helper")
    .map((d) => d.message);

describe("X1: an on-chain helper of a module is written with its module", () => {
  const owners =
    "0x44fA8E6f47987339850636F88629646662444217::!{v()(address[])}";

  it("warns of the short form, and names the module", async () => {
    const [message] = await warnings(
      `load lang\nassert [@len!(${owners}) >= 3]`,
    );
    expect(message).toContain("write @lang:len!");
  });

  it("says nothing of a qualified or imported one, nor of std", async () => {
    for (const source of [
      `load lang\nassert [@lang:len!(${owners}) >= 3]`,
      `load lang [@len!]\nassert [@len!(${owners}) >= 3]`,
      "load lang\nassert [@balance!(ETH @me) >= 3]",
    ])
      expect(await warnings(source)).toEqual([]);
  });
});

describe("a definition of a module given to an on-chain helper", () => {
  it("is a name, not a call without its arguments", async () => {
    const list =
      "0x44fA8E6f47987339850636F88629646662444217::!{v()(uint256[])}";
    const module = `load lang
def module access (
  def @big! "$x!: number -> bool" @bool!($x! > 1)
  def @order! "$a!: number $b!: number -> number" @calc!($a! - $b!)
)
`;
    for (const check of [
      `@lang:all!(${list} @access:big!)`,
      `[@lang:len!(@lang:sort!(${list} @access:order!)) == 2]`,
    ]) {
      const { diagnostics } = await evml([
        `${module}assert ${check}`,
      ] as never).validate();
      expect(diagnostics.map((d) => d.message)).toEqual([]);
    }
  });
});
