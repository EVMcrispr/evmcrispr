import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createEvml } from "../../packages/core/src";

/** Rule S31 with the helpers we ship: `def @x!` gives `@x` unless a helper of
 *  its body answers something else without `!` (`facesDiffer`). */
const MODULES = resolve(import.meta.dir, "../../modules");
const evml = createEvml().use(
  ...readdirSync(MODULES)
    .filter(
      (name) =>
        name !== "std" && existsSync(join(MODULES, name, "src/index.ts")),
    )
    .map((name) => ({
      name,
      load: () => import(join(MODULES, name, "src/index.ts")),
    })),
);

const C = "0x2222222222222222222222222222222222222222";
const CODE = "no-plain-form";
const ADMIN =
  "load proxies\ndef @f! [c!: address] address @proxies:admin!($c!)";

const check = async (source: string) =>
  (await evml.script(source).validate()).diagnostics;
const source = (module: string, definition: string, arg: string) =>
  `${module && `load ${module}\n`}def @f! ${definition}\nprint @f(${arg})`;

describe("a definition gives no plain form", () => {
  for (const [module, definition, arg] of [
    ["proxies", "[c!: address] address @proxies:admin!($c!)", C],
    ["proxies", "[c!: address] address @proxies:beacon!($c!)", C],
    ["proxies", "[c!: address] address @proxies:implementation!($c!)", C],
    ["safe", "[c!: address] any @safe:modules!($c!)", C],
    ["receipts", "[n!: number] bytes32 @receipts:block.hash!($n!)", "1"],
    [
      "lang",
      "[c!: address] any @lang:lookup!(@lang:zip!($c!::{k()(uint256[])} $c!::{v()(address[])}) 1)",
      C,
    ],
    ["", "[n!: number] any @bytes!($n!)", "1"],
    ["", '[s!: bytes] bool @sigValid!(@me "hello" $s!)', "0x00"],
    [
      "",
      "[d!: bytes] address @abi.decodeCall!($d! transfer(address,uint256) [$ _])",
      "0x00",
    ],
  ])
    it(`with ${definition}`, async () => {
      const found = await check(source(module, definition, arg));
      expect(found.map(({ code }) => code)).toContain(CODE);
    });

  it("when it is another definition that uses the helper", async () => {
    const found = await check(
      `${ADMIN}\ndef @g! [c!: address] address @f!($c!)\nprint @g(${C})`,
    );
    const why = found.find(({ code }) => code === CODE);
    expect(why?.message).toContain("@proxies:admin");
  });
});

describe("a definition gives its plain form", () => {
  // One form fails where the other says that there is nothing.
  for (const [module, definition] of [
    ["ens", "[] address @ens:owner!(vitalik.eth)"],
    ["ens", "[] address @ens:addr!(vitalik.eth)"],
  ])
    it(`with ${definition}`, async () => {
      const found = await check(source(module, definition, ""));
      expect(found.filter(({ severity }) => severity === "error")).toEqual([]);
    });

  it("when the script writes it", async () => {
    const found = await check(
      `${ADMIN}\ndef @f [c: address] address $c\nprint @f(${C})`,
    );
    expect(found.map(({ code }) => code)).not.toContain(CODE);
  });
});
