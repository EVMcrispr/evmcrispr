import { describe, it } from "bun:test";
import {
  bytes,
  defineModule,
  Num,
  registeredChain,
  resolveChain,
  text,
} from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import { EvmlScript } from "../../../src/evml/script";
import { createEvml } from "../../../src/evml/tag";

const StubModule = defineModule({ name: "stub" });

describe("evml > tag", () => {
  it("still runs an explicitly declared helper with the same spelling", async () => {
    const printed: string[] = [];
    const tag = createEvml().with({ onOutput: (line) => printed.push(line) });
    await tag
      .script("def @constructor [x: number] number $x\nprint @constructor(1)")
      .execute(undefined);
    expect(printed).to.deep.equal(["1"]);
  });
  it("only resolves exports the module declares", async () => {
    const tag = createEvml().use(StubModule);
    for (const [script, code] of [
      ["constructor 1", "unknown-command"],
      ["print @toString(3)", "unknown-helper"],
      ["print @std:constructor(1)", "unknown-helper"],
      ["load stub\nstub:constructor 1", "unknown-command"],
      ["load stub\nprint @stub:valueOf", "unknown-helper"],
    ]) {
      const { diagnostics } = await tag.script(script).validate();
      expect(
        diagnostics.map((d) => d.code),
        script,
      ).to.include(code);
    }
  });

  it("gives no signature or auto-import for an inherited name", async () => {
    const workspace = createEvml().workspace();
    expect(
      await workspace.getSignatureHelp("constructor 1", { line: 1, col: 13 }),
    ).to.equal(null);
    const script = "print @std:constructor(1)";
    expect(await workspace.getAutoImportEdits(script)).to.deep.equal([]);
    const signature = await workspace.getSignatureHelp(script, {
      line: 1,
      col: script.length - 1,
    });
    expect(signature?.signatures[0].label).to.match(/^print /);
  });

  it("builds EvmlScript from templates with serialized interpolations", () => {
    const evml = createEvml();
    const addr = "0x3aD736904E9e65189c3000c7DD2c8AC8bB7cD4e3";
    const script = evml`set $target ${addr}
set $amount ${100n}
set $label ${"it's fine"}`;
    expect(script).to.be.instanceOf(EvmlScript);
    expect(script.source).to.equal(
      `set $target ${addr}\nset $amount 100\nset $label 'it\\'s fine'`,
    );
    expect(script.diagnostics).to.eql([]);
    expect(script.ast.body).to.have.lengthOf(3);
  });

  it("composes nested fragments", () => {
    const evml = createEvml();
    const inner = evml`set $x 1`;
    const outer = evml`${inner}
set $y 2`;
    expect(outer.source).to.equal("set $x 1\nset $y 2");
  });

  it("registers eager module classes via their moduleName static", () => {
    const evml = createEvml();
    evml.use(StubModule);
    expect(evml.registry.has("stub")).to.be.true;
  });

  it("registers lazy loader entries", () => {
    const evml = createEvml();
    evml.use({
      name: "lazystub",
      load: async () => ({ default: StubModule }),
      description: "a stub",
    });
    expect(evml.registry.has("lazystub")).to.be.true;
    expect(evml.registry.description("lazystub")).to.equal("a stub");
  });

  it("registers a lazy entry's chains before the module loads", () => {
    const evml = createEvml();
    evml.use({
      name: "chainy",
      load: async () => ({ default: StubModule }),
      chains: [
        { id: 6543210, name: "Chainy Net", rpcUrl: "http://127.0.0.1:2" },
      ],
    });
    expect(registeredChain(6543210)?.name).to.equal("Chainy Net");
    expect(resolveChain(6543210)?.rpcUrls.default.http).to.eql([
      "http://127.0.0.1:2",
    ]);
  });

  it("rejects module classes without a moduleName", () => {
    const evml = createEvml();
    class Bare {}
    expect(() => evml.use(Bare as any)).to.throw(/moduleName/);
  });

  it("with() derives config but shares the registry", () => {
    const evml = createEvml({ chainId: 1 });
    const derived = evml.with({ chainId: 100 });
    derived.use(StubModule);
    expect(evml.registry.has("stub")).to.be.true;
    expect(derived.config.chainId).to.equal(100);
    expect(evml.config.chainId).to.equal(1);
  });

  it("createEvml() isolates registries", () => {
    const a = createEvml();
    const b = createEvml();
    a.use(StubModule);
    expect(a.registry.has("stub")).to.be.true;
    expect(b.registry.has("stub")).to.be.false;
  });

  it("script() wraps plain strings and raw() escapes serialization", () => {
    const evml = createEvml();
    expect(evml.script("set $x 1").source).to.equal("set $x 1");
    const script = evml`print ${evml.raw("@token(DAI)")}`;
    expect(script.source).to.equal("print @token(DAI)");
  });
});

describe("typed template values", () => {
  it("keeps a tagged string with spaces and line breaks in a single argument", async () => {
    const output: string[] = [];
    const evml = createEvml({ onOutput: (line) => output.push(line) });
    const label = "it's a label\nsecond line";
    const script = evml`print ${text(label)}`;
    expect(script.ast.body).to.have.lengthOf(1);
    await script.interpret();
    expect(output).to.eql([label]);
  });

  it("preserves hexadecimal text and twenty-byte data inside lists", async () => {
    const output: string[] = [];
    const evml = createEvml({ onOutput: (line) => output.push(line) });
    const payload = "0x0000000000000000000000000000000000000001";
    await evml`set [$label $blob] ${[text("0x01"), bytes(payload)]}
print @bytes($label)
print @bool($blob == @abi.encodePacked("uint160" 1))`.interpret();
    expect(output).to.eql(["0x30783031", "true"]);
  });
});

it("interpolates exact fractions without rounding through display text", async () => {
  const output: string[] = [];
  const evml = createEvml({ onOutput: (line) => output.push(line) });
  await evml`print @num(${Num(-1n, 3n)} * 3)
print @num(${Num(1n, 10n ** 20n)} * 1e20)`.interpret();
  expect(output).to.eql(["-1", "1"]);
});

it("asks for explicit base units before losing a Num's scale", () => {
  const evml = createEvml();
  const amount = Num.fromScaled(123n, 100n);
  expect(() => evml`print ${amount}`).to.throw(/toScaledBigInt/);
  expect(evml`print ${amount.toScaledBigInt()}`.source).to.equal("print 123");
});

it("rejects unsafe integer interpolations like the SDK number constructor", () => {
  const evml = createEvml();
  expect(() => evml`print ${Number.MAX_SAFE_INTEGER + 1}`).to.throw(/bigint/);
});
