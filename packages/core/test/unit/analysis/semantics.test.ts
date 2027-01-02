import "../../setup";

import { beforeEach, describe, it } from "bun:test";
import type { ModuleContext } from "@evmcrispr/sdk";
import { defineCommand, defineHelper, Module } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";

import type { ParseDiagnostic } from "../../../src";
import { createEvml, type EvmlTag } from "../../../src";

// A stub module exercising every schema-driven check. Its commands are
// referenced with the `stub:` prefix (bare module commands don't resolve at
// top level — the interpreter only looks at std / the scope module).
class StubModule extends Module {
  constructor(context: ModuleContext) {
    super(
      {
        name: "stub",
        commands: {
          needtwo: defineCommand({
            name: "needtwo",
            args: [
              { name: "a", type: "string" },
              { name: "b", type: "string" },
            ],
            run: async () => [],
          }),
          optone: defineCommand({
            name: "optone",
            args: [],
            opts: [{ name: "foo", type: "string" }],
            run: async () => [],
          }),
          olddep: defineCommand({
            name: "olddep",
            args: [],
            opts: [
              { name: "foo", type: "string" },
              {
                name: "old",
                type: "string",
                deprecated: "Write --foo instead.",
              },
            ],
            run: async () => [],
          }),
          addrone: defineCommand({
            name: "addrone",
            args: [{ name: "x", type: "address" }],
            run: async () => [],
          }),
          numone: defineCommand({
            name: "numone",
            args: [{ name: "n", type: "number" }],
            run: async () => [],
          }),
          give: defineCommand({
            name: "give",
            args: [
              { name: "what", type: "any" },
              { name: "to", type: "keyword" },
              { name: "whom", type: "any" },
            ],
            run: async () => [],
          }),
          blockcmd: defineCommand({
            name: "blockcmd",
            args: [{ name: "body", type: "block" }],
            run: async () => [],
          }),
          nob: defineCommand({
            name: "nob",
            args: [],
            batchable: false,
            run: async () => [],
          }),
          waiter: defineCommand({
            name: "waiter",
            args: [],
            opts: [{ name: "async", type: "bool" }],
            waits: "until it is over",
            run: async () => {},
          }),
          carrier: defineCommand({
            name: "carrier",
            args: [{ name: "body", type: "block" }],
            sendsTogether: true,
            run: async () => {},
          }),
          openbatch: defineCommand({
            name: "openbatch",
            args: [{ name: "body", type: "block" }],
            createsBatchContext: true,
            run: async () => [],
          }),
          setv: defineCommand({
            name: "setv",
            args: [
              { name: "v", type: "variable" },
              { name: "val", type: "any" },
            ],
            run: async () => [],
          }),
          // Declares errors; its optional argument is where a declaring
          // helper goes when a test needs both owners on one line.
          risky: defineCommand({
            name: "risky",
            args: [{ name: "value", type: "any", optional: true }],
            errors: {
              BelowMinimum: {
                description: "Amount below the minimum",
                fields: [{ name: "minimum", type: "number" }],
              },
              SameToken: { description: "Both sides are the same token" },
              Shared: {
                description: "Declared by the command with a code",
                fields: [{ name: "code", type: "number" }],
              },
              Twin: { description: "Declared identically by both owners" },
            },
            run: async () => [],
          }),
          // Takes a write-abi argument: it can raise contract errors, which
          // must not disable the declaration checks on its helpers.
          abicall: defineCommand({
            name: "abicall",
            args: [
              { name: "target", type: "address" },
              { name: "signature", type: "write-abi" },
              { name: "params", type: "any", rest: true },
            ],
            run: async () => [],
          }),
        },
        helpers: {
          htwo: defineHelper({
            name: "htwo",
            args: [
              { name: "a", type: "string" },
              { name: "b", type: "string" },
            ],
            run: async () => "ok",
          }),
          hnob: defineHelper({
            name: "hnob",
            args: [],
            batchable: false,
            run: async () => "ok",
          }),
          // hnob's on-chain face: same file, same declared flag, but a `!`
          // node never evaluates at batch-build time.
          "hnob!": defineHelper({
            name: "hnob!",
            args: [],
            batchable: false,
            run: async () => "ok",
          }),
          hopt: defineHelper({
            name: "hopt",
            args: [
              { name: "a", type: "string" },
              { name: "b", type: "string", optional: true },
              { name: "c", type: "number", optional: true },
            ],
            run: async () => "ok",
          }),
          // Batchable flag carried ONLY by registry metadata (below) — the
          // wrapper deliberately has no `.batchable` so the analyzer must
          // read the declared flag without dynamically importing.
          hmeta: defineHelper({
            name: "hmeta",
            args: [],
            run: async () => "ok",
          }),
          // Declares errors of its own; `Shared` collides with the command's
          // same-named declaration, `Twin` is identical to it.
          hfail: defineHelper({
            name: "hfail",
            args: [],
            errors: {
              NoExplorer: {
                description: "The chain has no supported explorer",
                fields: [{ name: "chain", type: "number" }],
              },
              Failure: {
                description: "The helper refused",
                fields: [
                  { name: "first", type: "number" },
                  { name: "second", type: "number" },
                ],
              },
              Shared: { description: "Declared by the helper without fields" },
              Twin: { description: "Declared identically by both owners" },
            },
            run: async () => "ok",
          }),
        },
        helperReturnTypes: {
          htwo: "string",
          hnob: "string",
          "hnob!": "string",
          hopt: "string",
          hmeta: "string",
          hfail: "string",
        },
        helperHasArgs: {
          htwo: true,
          hnob: false,
          "hnob!": false,
          hopt: true,
          hmeta: false,
          hfail: false,
        },
        helperArgDefs: {
          htwo: [
            { name: "a", type: "string" },
            { name: "b", type: "string" },
          ],
          hnob: [],
          hfail: [],
          hopt: [
            { name: "a", type: "string" },
            { name: "b", type: "string", optional: true },
            { name: "c", type: "number", optional: true },
          ],
        },
        configs: [
          { name: "svc", type: "string", description: "Service URL." },
          { name: "target", type: "address", description: "Address config." },
          {
            name: "endpoint",
            type: "string",
            description: "Config with a default.",
            default: "https://example.com",
          },
        ],
        helperBatchable: { hmeta: false },
      },
      context,
    );
  }
}

describe("Analysis > semantic diagnostics", () => {
  let tag: EvmlTag;

  beforeEach(() => {
    tag = createEvml();
    tag.use(
      { name: "stub", load: async () => ({ default: StubModule }) },
      // Registered but never loaded, for the module-not-loaded check.
      { name: "other", load: async () => ({ default: StubModule }) },
    );
  });

  const analyze = (script: string): Promise<ParseDiagnostic[]> =>
    tag.workspace().getFullDiagnostics(script);

  const semantic = async (script: string): Promise<ParseDiagnostic[]> =>
    (await analyze(script)).filter((d) => d.source === "semantic");

  const codes = (ds: ParseDiagnostic[]): string[] => ds.map((d) => d.code!);

  describe("the arrows of captures", () => {
    it("says how the hash arrows of 0.11 are written now", async () => {
      const found = (await semantic("send @me $> $tx $*> $txs")).filter(
        (d) => d.code === "older-tx-capture",
      );
      expect(found.map((d) => d.severity)).to.eql(["warning", "warning"]);
      expect(found.map((d) => d.fix?.title)).to.eql(["Write ->", "Write -*>"]);
      const lines = "send @me $> $tx $*> $txs".split("");
      for (const { line, col, endCol, text } of found.flatMap(
        (d) => d.fix!.edits,
      )) {
        expect([line, endCol - col]).to.eql([1, 1]);
        lines[col] = text;
      }
      expect(lines.join("")).to.equal("send @me -> $tx -*> $txs");
      expect(await semantic("send @me -> $tx -*> $txs")).to.eql([]);
    });

    it("says how the arrows that were never released are written", async () => {
      for (const [line, now] of [
        ["send @me => [$x]", "`> $name`"],
        ["send @me =!> Foo", "`!>`"],
        ["send @me =?!> Foo", "`?!>`"],
      ])
        expect(
          (await semantic(line)).find((d) => d.code === "former-arrow")
            ?.message,
        ).to.include(now);
    });

    it("marks one with nothing after it", async () => {
      for (const arrow of [">", "->", "-*>", "!>", "-?!>"])
        expect(codes(await semantic(`print 1 ${arrow}`))).to.include(
          "empty-capture",
        );
      expect(codes(await semantic('print 1 ">"'))).to.not.include(
        "empty-capture",
      );
    });
  });

  describe("unknown-module", () => {
    it("checks a quoted module against the same registry and schema", async () => {
      expect(codes(await semantic('load "ghost"'))).to.eql(["unknown-module"]);
      expect(codes(await semantic('load "stub"\nstub:needtwo x'))).to.eql([
        "arg-count",
      ]);
      expect(codes(await semantic('load stub\nload "stub"'))).to.eql([
        "module-name-collision",
      ]);
    });

    it("reports a module collision once at the second binding", async () => {
      const def = 'def module stub (\n  def @x "number" 1\n)';
      for (const [source, line] of [
        [`load stub\n${def}`, 2],
        [`${def}\nload stub`, 4],
      ] as const) {
        const diagnostics = await semantic(source);
        expect(
          diagnostics
            .filter((d) => d.code === "module-name-collision")
            .map((d) => d.line),
        ).to.eql([line]);
      }
    });

    it("flags an unregistered load target", async () => {
      const ds = await semantic("load ghost");
      expect(codes(ds)).to.include("unknown-module");
      expect(ds[0].message).to.match(/not registered/);
    });

    it("suggests a close module name", async () => {
      const ds = await semantic("load stubb");
      expect(ds[0].message).to.match(/Did you mean "stub"/);
    });

    it("does not flag a registered module", async () => {
      const ds = await semantic("load stub");
      expect(codes(ds)).to.not.include("unknown-module");
    });

    it("flags an unknown module prefix", async () => {
      const ds = await semantic("load stub\nghost:foo");
      expect(codes(ds)).to.include("unknown-module");
    });
  });

  describe("module-not-loaded", () => {
    it("forgets a load removed from an earlier edit and a suggested auto-import", async () => {
      const workspace = tag.workspace();
      const call = "stub:needtwo a b";
      await workspace.getFullDiagnostics(`load stub\n${call}`);
      expect(codes(await workspace.getFullDiagnostics(call))).to.include(
        "module-not-loaded",
      );
      await workspace.getAutoImportEdits(call);
      expect(codes(await workspace.getFullDiagnostics(call))).to.include(
        "module-not-loaded",
      );
    });

    it("keeps an unloaded module out of command completions and available to load", async () => {
      const workspace = tag.workspace();
      await workspace.getKeywords("load stub");
      const labels = async (script: string) =>
        (
          await workspace.getCompletions(script, {
            line: 1,
            col: script.length,
          })
        ).map((i) => i.label);
      expect(await labels("")).not.to.include("stub:needtwo");
      expect(await labels("load ")).to.include("stub");
      expect(
        await workspace.getSignatureHelp("stub:needtwo a ", {
          line: 1,
          col: 15,
        }),
      ).to.equal(null);
    });

    it("reports repeated loads by local name in the same block", async () => {
      expect(codes(await semantic("load stub\nload stub"))).to.include(
        "module-name-collision",
      );
      expect(codes(await semantic("load std"))).to.include(
        "module-name-collision",
      );
      const workspace = tag.workspace();
      workspace.setRemoteModules(false);
      expect(
        codes(
          await workspace.getFullDiagnostics(
            "load a>lib --from ipfs://a\nload b>lib --from ipfs://b",
          ),
        ),
      ).to.include("module-name-collision");
    });

    it("refuses invalid external aliases without losing the standard module", async () => {
      for (const alias of ["std", "bad-", "a.b"]) {
        const workspace = tag.workspace();
        workspace.setRemoteModules(false);
        const ds = await workspace.getFullDiagnostics(
          `load a>${alias} --from ipfs://a`,
        );
        expect(codes(ds)).to.include("invalid-module-name");
        expect(codes(await workspace.getFullDiagnostics("exec"))).to.include(
          "arg-count",
        );
      }
    });

    it("flags a registered-but-not-loaded module prefix", async () => {
      const ds = await semantic("other:needtwo a b");
      expect(codes(ds)).to.include("module-not-loaded");
      expect(ds[0].message).to.match(/load other/);
    });

    it("does not flag once the module is loaded", async () => {
      const ds = await semantic("load other\nother:needtwo a b");
      expect(codes(ds)).to.not.include("module-not-loaded");
    });
  });

  describe("unknown-command", () => {
    it("flags a typo on a loaded module", async () => {
      const ds = await semantic("load stub\nstub:needtoo a b");
      expect(codes(ds)).to.include("unknown-command");
      expect(ds[0].message).to.match(/does not exist on module "stub"/);
      expect(ds[0].message).to.match(/Did you mean "needtwo"/);
    });

    it("does not flag a valid module command", async () => {
      const ds = await semantic("load stub\nstub:needtwo a b");
      expect(codes(ds)).to.not.include("unknown-command");
    });

    it("does not flag a std command", async () => {
      const ds = await semantic("set $x 1");
      expect(codes(ds)).to.not.include("unknown-command");
    });

    it("does not flag a def-declared command", async () => {
      const ds = await semantic('def greet "()" (\n  set $x 1\n)\ngreet');
      expect(codes(ds)).to.not.include("unknown-command");
    });
  });

  describe("arg-count", () => {
    it("flags too few command arguments", async () => {
      const ds = await semantic("load stub\nstub:needtwo onlyone");
      const d = ds.find((x) => x.code === "arg-count");
      expect(d).to.exist;
      expect(d!.message).to.match(/needtwo/);
    });

    it("flags too many command arguments", async () => {
      const ds = await semantic("load stub\nstub:needtwo a b c");
      expect(codes(ds)).to.include("arg-count");
    });

    it("does not flag the right count", async () => {
      const ds = await semantic("load stub\nstub:needtwo a b");
      expect(codes(ds)).to.not.include("arg-count");
    });

    it("flags wrong helper arity", async () => {
      const ds = await semantic("load stub [@htwo]\nset $x @htwo(1)");
      const d = ds.find((x) => x.code === "arg-count");
      expect(d).to.exist;
      expect(d!.message).to.match(/@htwo/);
    });

    it("does not flag correct helper arity", async () => {
      const ds = await semantic('load stub [@htwo]\nset $x @htwo(1 "two")');
      expect(codes(ds)).to.not.include("arg-count");
    });
  });

  describe("options", () => {
    it("flags an unknown option", async () => {
      const ds = await semantic("load stub\nstub:optone --bar 1");
      const d = ds.find((x) => x.code === "unknown-option");
      expect(d).to.exist;
      expect(d!.message).to.match(/Valid options: --foo/);
    });

    it("refuses a duplicate option", async () => {
      const ds = await semantic("load stub\nstub:optone --foo a --foo b");
      const d = ds.find((x) => x.code === "duplicate-option");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
    });

    it("does not flag a valid option", async () => {
      const ds = await semantic("load stub\nstub:optone --foo a");
      expect(codes(ds)).to.not.include("unknown-option");
    });
  });

  describe("deprecated-option", () => {
    const SENDER = "0x44fA8E6f47987339850636F88629646662444217";

    it("warns on an option its command marks deprecated, saying what to write", async () => {
      const ds = await semantic("load stub\nstub:olddep --old a");
      const d = ds.find((x) => x.code === "deprecated-option");
      expect(d).to.exist;
      expect(d!.severity).to.equal("warning");
      expect(d!.message).to.equal(
        '--old is deprecated for "stub:olddep". Write --foo instead.',
      );
    });

    it("does not warn on the other options of that command", async () => {
      const ds = await semantic("load stub\nstub:olddep --foo a");
      expect(codes(ds)).to.not.include("deprecated-option");
    });

    it("warns on exec --from and points at switch --as", async () => {
      const ds = await semantic(`exec ${SENDER} "foo()" --from ${SENDER}`);
      const d = ds.find((x) => x.code === "deprecated-option");
      expect(d).to.exist;
      expect(d!.severity).to.equal("warning");
      expect(d!.message).to.include("switch --as <address> ( … )");
    });

    it("warns on send --from and points at switch --as", async () => {
      const ds = await semantic(`send ${SENDER} --value 1 --from ${SENDER}`);
      const d = ds.find((x) => x.code === "deprecated-option");
      expect(d).to.exist;
      expect(d!.message).to.include("switch --as <address> ( … )");
    });

    it("does not warn on load --from", async () => {
      const ds = await semantic("load x --from ipfs://QmSomeCid");
      expect(codes(ds)).to.not.include("deprecated-option");
    });
  });

  describe("switch", () => {
    it("accepts a bare switch at the top level", async () => {
      const ds = await semantic("switch gnosis\nswitch --as @me");
      expect(ds).to.eql([]);
    });

    it("accepts the block form anywhere", async () => {
      const ds = await semantic(
        "if true (\n  switch gnosis --as @me (\n    print 1\n  )\n)",
      );
      expect(ds).to.eql([]);
    });

    it("accepts a bare switch inside a block: it lasts until the block ends", async () => {
      const ds = await semantic(
        "if true (\n  switch gnosis\n)\nswitch gnosis (\n  switch --as @me\n)",
      );
      expect(ds).to.eql([]);
    });

    it("refuses both forms inside a batch", async () => {
      for (const inner of [
        "switch gnosis",
        "switch gnosis (\n    print 1\n  )",
      ]) {
        const ds = await semantic(`batch (\n  ${inner}\n)`);
        expect(codes(ds)).to.include("not-batchable");
      }
    });

    it("refuses both forms inside a smart batch", async () => {
      for (const inner of [
        "switch gnosis",
        "switch gnosis (\n    print 1\n  )",
      ]) {
        const ds = await semantic(`batch !(\n  ${inner}\n)`);
        expect(codes(ds)).to.include("not-batchable");
      }
    });

    it("refuses a switch with neither a chain nor --as", async () => {
      expect(codes(await semantic("switch"))).to.include("switch-needs-target");
      expect(codes(await semantic("switch (\n  print 1\n)"))).to.include(
        "switch-needs-target",
      );
    });

    it("lets a revert capture's structure rule see the block form", async () => {
      const ds = await semantic(
        'switch gnosis (\n  exec @me "foo()"\n) -?!> $failed',
      );
      expect(codes(ds)).to.include("capture-on-block-command");
    });
  });

  describe("wrong-keyword", () => {
    it("flags another word where a keyword goes, before the script runs", async () => {
      const ds = await semantic("load stub\nstub:give bread into ana");
      expect(ds.map((d) => [d.code, d.message])).to.deep.equal([
        ["wrong-keyword", 'expected keyword "to", got "into"'],
      ]);
    });

    it("flags the keyword in quotes, and a value in its place", async () => {
      for (const [written, message] of [
        ['"to"', "the keyword to is written without quotes"],
        ["@me", 'expected keyword "to"'],
        ["5", 'expected keyword "to"'],
      ]) {
        const ds = await semantic(`load stub\nstub:give bread ${written} ana`);
        expect(ds.map((d) => [d.code, d.message])).to.deep.equal([
          ["wrong-keyword", message],
        ]);
      }
    });

    it("says nothing of the keyword itself", async () => {
      const ds = await semantic("load stub\nstub:give bread to ana");
      expect(codes(ds)).to.not.include("wrong-keyword");
    });
  });

  describe("literal-type-mismatch", () => {
    it("flags a non-address literal in an address slot", async () => {
      const ds = await semantic("load stub\nstub:addrone notanaddress");
      const d = ds.find((x) => x.code === "literal-type-mismatch");
      expect(d).to.exist;
      expect(d!.message).to.match(/must be a valid address/);
    });

    it("flags a non-number literal in a number slot", async () => {
      const ds = await semantic("load stub\nstub:numone abc");
      expect(codes(ds)).to.include("literal-type-mismatch");
    });

    it("does not flag a valid literal", async () => {
      const ds = await semantic("load stub\nstub:numone 42");
      expect(codes(ds)).to.not.include("literal-type-mismatch");
    });

    it("does not flag a variable in a typed slot (unknown statically)", async () => {
      const ds = await semantic("load stub\nset $a 1\nstub:numone $a");
      expect(codes(ds)).to.not.include("literal-type-mismatch");
    });
  });

  describe("malformed-hex-literal", () => {
    it("flags a truncated address placeholder", async () => {
      const ds = await semantic("set $x 0x1234...abcd");
      const d = ds.find((x) => x.code === "malformed-hex-literal");
      expect(d).to.exist;
      expect(d!.message).to.match(/not a valid address or hex value/);
    });

    it("flags a 0x-prefixed bareword nested in a helper arg", async () => {
      const ds = await semantic("set $x @get(0x8F94...)");
      expect(codes(ds)).to.include("malformed-hex-literal");
    });

    it("does not flag a valid address literal", async () => {
      const ds = await semantic(
        "set $x 0x4F2083f5fBede34C2714aFfb3105539775f7FE64",
      );
      expect(codes(ds)).to.not.include("malformed-hex-literal");
    });

    it("does not flag a valid hex value (upper or lower case)", async () => {
      const ds = await semantic("set $x 0xdeadBEEF");
      expect(codes(ds)).to.not.include("malformed-hex-literal");
    });

    it("does not flag a plain identifier bareword", async () => {
      const ds = await semantic("switch gnosis");
      expect(codes(ds)).to.not.include("malformed-hex-literal");
    });
  });

  describe("undefined-variable", () => {
    it("errors on a never-defined variable", async () => {
      const ds = await semantic("load stub\nstub:needtwo $missing a");
      const d = ds.find((x) => x.code === "undefined-variable");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(d!.message).to.match(/not defined/);
    });

    it("warns on use-before-definition", async () => {
      const ds = await semantic(
        "load stub\nstub:needtwo $later a\nset $later 1",
      );
      const d = ds.find((x) => x.code === "undefined-variable");
      expect(d).to.exist;
      expect(d!.severity).to.equal("warning");
    });

    it("does not flag a defined variable", async () => {
      const ds = await semantic("set $x 1\nload stub\nstub:needtwo $x a");
      expect(codes(ds)).to.not.include("undefined-variable");
    });

    it("does not flag a loop variable inside the loop body", async () => {
      const ds = await semantic(
        "set $items [1 2 3]\nloop $item of $items (\n  set $y $item\n)",
      );
      expect(codes(ds)).to.not.include("undefined-variable");
    });

    it("does not flag a destructure slot", async () => {
      const ds = await semantic("set [$a $b] @htwo\nprint $a $b");
      const undef = (await semantic("set [$a $b] @htwo\nprint $a $b")).filter(
        (d) => d.code === "undefined-variable" && d.message.includes("$a"),
      );
      expect(undef).to.have.length(0);
      void ds;
    });

    it("does not flag a capture slot used later", async () => {
      const ds = await semantic(
        "load stub\nstub:needtwo a b -> Transfer(address) [$to]\nprint $to",
      );
      const undef = ds.filter(
        (d) => d.code === "undefined-variable" && d.message.includes("$to"),
      );
      expect(undef).to.have.length(0);
    });

    it("does not flag a tx-capture variable used later", async () => {
      const ds = await semantic(
        "load stub\nstub:needtwo a b -> $tx -*> $txs\nprint $tx $txs",
      );
      const undef = ds.filter((d) => d.code === "undefined-variable");
      expect(undef).to.have.length(0);
    });

    it("does not flag module config variables", async () => {
      const ds = await semantic("print $stub:someconfig");
      expect(codes(ds)).to.not.include("undefined-variable");
    });
  });

  describe("not-batchable", () => {
    it("flags a non-batchable command inside batch", async () => {
      const ds = await semantic("load stub\nbatch (\n  stub:nob\n)");
      const d = ds.find((x) => x.code === "not-batchable");
      expect(d).to.exist;
      expect(d!.message).to.match(/cannot be used inside batch/);
    });

    it("tells by its options a command that only some of them keep out", async () => {
      const flagged = async (line: string) =>
        codes(await semantic(`load stub\nbatch (\n  ${line}\n)`)).includes(
          "not-batchable",
        );
      expect(await flagged("stub:waiter")).to.equal(true);
      expect(await flagged("stub:waiter --async false")).to.equal(true);
      expect(await flagged("stub:waiter --async true")).to.equal(false);
      // Also in a block that is no batch, and sends all its calls as one.
      const carried = async (line: string) =>
        codes(
          await semantic(`load stub [@hnob]\nstub:carrier (\n  ${line}\n)`),
        );
      expect(await carried("stub:waiter")).to.include("not-batchable");
      for (const line of [
        "stub:waiter --async true",
        "stub:nob",
        "set $z @hnob",
      ])
        expect(await carried(line)).to.not.include("not-batchable");
      // Known when it runs.
      expect(await flagged("set $x true\n  stub:waiter --async $x")).to.equal(
        false,
      );
      expect(codes(await semantic("load stub\nstub:waiter"))).to.not.include(
        "not-batchable",
      );
    });

    it("takes a non-batchable helper in the set commands a batch opens with", async () => {
      const ds = await semantic(
        "load stub [@hnob @hmeta]\nbatch (\n  set $x @hnob\n  set $y @hmeta\n  print $x $y\n)",
      );
      expect(codes(ds)).to.not.include("not-batchable");
    });

    it("flags a non-batchable helper after another command of the batch", async () => {
      const ds = await semantic(
        "load stub [@hnob]\nbatch (\n  print 1\n  set $x @hnob\n)",
      );
      const d = ds.find((x) => x.code === "not-batchable");
      expect(d).to.exist;
      expect(d!.message).to.match(/@hnob/);
    });

    it("does not flag an on-chain face inside batch", async () => {
      // `@stub:hnob!` compiles into the batch's transaction and reads state
      // when it executes, so the build-time gate does not apply.
      const ds = await semantic(
        "load stub\nbatch (\n  assert [@stub:hnob! > 0]\n)",
      );
      expect(codes(ds)).to.not.include("not-batchable");
    });

    it("does not flag an imported on-chain face inside batch", async () => {
      const ds = await semantic(
        "load stub [@hnob!]\nbatch (\n  assert [@hnob! > 0]\n)",
      );
      expect(codes(ds)).to.not.include("not-batchable");
    });

    it("does not flag a batchable command inside batch", async () => {
      const ds = await semantic("load stub\nbatch (\n  stub:needtwo a b\n)");
      expect(codes(ds)).to.not.include("not-batchable");
    });

    it("does not flag a non-batchable command outside a batch", async () => {
      const ds = await semantic("load stub\nstub:nob");
      expect(codes(ds)).to.not.include("not-batchable");
    });

    it("flags a helper whose batchable flag lives only in registry metadata", async () => {
      // hmeta's wrapper has no `.batchable`; the diagnostic can only come
      // from the ModuleData.helperBatchable map (registry-first read).
      const ds = await semantic(
        "load stub [@hmeta]\nbatch (\n  print 1\n  set $x @hmeta\n)",
      );
      const d = ds.find((x) => x.code === "not-batchable");
      expect(d).to.exist;
      expect(d!.message).to.match(/@hmeta/);
    });

    it("does not flag the registry-metadata helper outside a batch", async () => {
      const ds = await semantic("load stub [@hmeta]\nset $x @hmeta");
      expect(codes(ds)).to.not.include("not-batchable");
    });

    it("honors createsBatchContext on non-std commands", async () => {
      // A module command (governor:propose, safe:execute, …) that opens its own
      // batch context rejects non-batchable commands in its block too.
      const ds = await semantic("load stub\nstub:openbatch (\n  stub:nob\n)");
      const d = ds.find((x) => x.code === "not-batchable");
      expect(d).to.exist;
      expect(d!.message).to.match(/cannot be used inside stub:openbatch/);
    });
  });

  describe("block body resolution", () => {
    it("resolves unprefixed commands inside blocks via imports and std only", async () => {
      // Block scope no longer exists: inside stub:blockcmd, `needtwo` must
      // be imported (or qualified) and `wait` resolves via the std prelude.
      const ds = await semantic(
        "load stub [needtwo]\nstub:blockcmd (\n  needtwo a b\n  wait 60\n)",
      );
      expect(ds).to.deep.equal([]);

      const unimported = await semantic(
        "load stub\nstub:blockcmd (\n  needtwo a b\n)",
      );
      expect(unimported.map((d) => d.code)).to.include("unknown-command");
    });
  });

  describe("missing-block", () => {
    it("flags a missing required block", async () => {
      const ds = await semantic("load stub\nstub:blockcmd");
      expect(codes(ds)).to.include("missing-block");
    });

    it("does not flag a provided block", async () => {
      const ds = await semantic("load stub\nstub:blockcmd (\n  set $x 1\n)");
      expect(codes(ds)).to.not.include("missing-block");
    });
  });

  describe("named args", () => {
    it("accepts a named optional arg, skipping earlier optionals", async () => {
      const ds = await semantic('load stub [@hopt]\nset $x @hopt("a" c:3)');
      expect(codes(ds)).to.be.empty;
    });

    it("flags an unknown named arg with a suggestion", async () => {
      const ds = await semantic('load stub [@hopt]\nset $x @hopt("a" cc:3)');
      const d = ds.find((x) => x.code === "unknown-named-arg");
      expect(d).to.exist;
      expect(d!.message).to.match(/Did you mean "c"/);
    });

    it("flags a duplicate named arg", async () => {
      const ds = await semantic('load stub [@hopt]\nset $x @hopt("a" c:1 c:2)');
      expect(codes(ds)).to.include("duplicate-named-arg");
    });

    it("flags a named arg before a positional one", async () => {
      const ds = await semantic('load stub [@hopt]\nset $x @hopt(c:1 "a")');
      expect(codes(ds)).to.include("named-before-positional");
    });

    it("flags a def filled both positionally and by name", async () => {
      const ds = await semantic('load stub [@hopt]\nset $x @hopt("a" "b" b:2)');
      expect(codes(ds)).to.include("named-arg-conflict");
    });

    it("counts named args out of the positional arity", async () => {
      const ds = await semantic("load stub [@hopt]\nset $x @hopt(c:3)");
      expect(codes(ds)).to.include("arg-count");
    });

    it("flags mixed record/positional array elements", async () => {
      const ds = await semantic("set $x [1 a:2]");
      expect(codes(ds)).to.include("mixed-array-elements");
    });

    it("accepts a pure record literal", async () => {
      const ds = await semantic("set $x [a:1 b:2]");
      expect(codes(ds)).to.be.empty;
    });

    it("flags named args inside inline call expressions", async () => {
      const ds = await semantic(
        "set $t 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d\nset $x $t::transfer(a:1)",
      );
      expect(codes(ds)).to.include("named-arg-in-call");
    });

    it("flags a name:value entry in a load import list", async () => {
      const ds = await semantic("load stub [needtwo:foo]");
      expect(ds.some((d) => /name:value/.test(d.message))).to.be.true;
    });
  });

  describe("control-flow placement", () => {
    it("flags loop break outside a loop", async () => {
      const ds = await semantic("loop break");
      expect(codes(ds)).to.include("control-flow-placement");
      expect(ds[0].message).to.match(/inside a loop block/);
    });

    it("flags loop continue outside a loop", async () => {
      const ds = await semantic("loop continue");
      expect(codes(ds)).to.include("control-flow-placement");
    });

    it("accepts loop break nested under if inside a loop", async () => {
      const ds = await semantic(
        "loop $i of [1 2] (\n  if @bool($i == 1) (\n    loop break\n  )\n)",
      );
      expect(codes(ds)).to.not.include("control-flow-placement");
    });

    it("flags loop break with extra arguments", async () => {
      const ds = await semantic("loop $i of [1 2] (\n  loop break now\n)");
      expect(codes(ds)).to.include("arg-count");
    });

    it("flags a def body as a boundary for loop break", async () => {
      const ds = await semantic(
        'def leaky "" (\n  loop break\n)\nloop $i of [1 2] (\n  leaky\n)',
      );
      expect(codes(ds)).to.include("control-flow-placement");
    });

    it("accepts loop break in a loop inside a def body", async () => {
      const ds = await semantic(
        'def fine "" (\n  loop $i of [1 2] (\n    loop break\n  )\n)\nfine',
      );
      expect(codes(ds)).to.not.include("control-flow-placement");
    });

    it("flags a loop break crossing a batch boundary", async () => {
      const ds = await semantic(
        "load stub\nloop $i of [1 2] (\n  stub:openbatch (\n    loop break\n  )\n)",
      );
      const d = ds.find((x) => x.code === "control-flow-placement");
      expect(d).to.exist;
      expect(d!.message).to.match(/cannot cross the stub:openbatch boundary/);
    });

    it("flags def return outside a def command body", async () => {
      const ds = await semantic("def return");
      expect(codes(ds)).to.include("control-flow-placement");
      expect(ds[0].message).to.match(/inside a def command body/);
    });

    it("accepts def return inside a def command body", async () => {
      const ds = await semantic(
        'def guarded "" (\n  if true (\n    def return\n  )\n  set $x 1\n)\nguarded',
      );
      expect(codes(ds)).to.not.include("control-flow-placement");
    });

    it("flags def return directly inside a module block", async () => {
      const ds = await semantic("def module m (\n  def return\n)");
      expect(codes(ds)).to.include("control-flow-placement");
    });

    it("accepts def return in a command def inside a module block", async () => {
      const ds = await semantic(
        'def module m (\n  def early "" (\n    def return\n  )\n)',
      );
      expect(codes(ds)).to.not.include("control-flow-placement");
    });

    it("flags a loop of form without a block", async () => {
      const ds = await semantic("loop $i of [1 2]");
      expect(codes(ds)).to.include("missing-block");
    });

    it("flags an unknown loop form", async () => {
      const ds = await semantic("loop $i (\n  set $x 1\n)");
      expect(codes(ds)).to.include("unknown-loop-form");
    });
  });

  describe("return-capture-marker", () => {
    it("flags a return destructure without a $ marker", async () => {
      const ds = await semantic("set $x $dao::getInfo()[_ _]\nset $dao 1");
      expect(codes(ds)).to.include("return-capture-marker");
    });

    it("flags one with more than one place to read from", async () => {
      for (const lens of ["[$ $]", "[$ [_ $]]", "[... $ ...]"]) {
        const ds = await semantic(`set $dao 1\nset $x $dao::getInfo()${lens}`);
        expect(codes(ds), lens).to.include("return-capture-marker");
      }
    });

    it("flags an arrow with nothing after it", async () => {
      expect(codes(await semantic("set $x -!>"))).to.include("empty-capture");
      // Inside a helper it is a word, as in `@reverts(... -!> Error(string))`.
      expect(codes(await semantic("set $x @bool(-!> == a)"))).to.not.include(
        "empty-capture",
      );
      expect(codes(await semantic('set $x "-!>"'))).to.not.include(
        "empty-capture",
      );
    });

    it("warns that a command gives no result", async () => {
      const result = 'def f "$a: number -> number" (\n  set $x 1\n)';
      expect(codes(await semantic(result))).to.include("def-signature");
      expect(codes(await semantic('def f "hello" (\n)'))).to.include(
        "def-signature",
      );
      expect(codes(await semantic('def @f "hello" 1'))).to.not.include(
        "def-signature",
      );
    });

    it("does not flag a return destructure with a $ marker", async () => {
      const ds = await semantic("set $dao 1\nset $x $dao::getInfo()[_ $]");
      expect(codes(ds)).to.not.include("return-capture-marker");
    });
  });

  describe("editor formatting", () => {
    it("carries a precise semantic range from the node loc", async () => {
      const [d] = await semantic("load stub\nstub:numone abc");
      // `abc` is on line 2 (1-indexed), starting after `stub:numone ` (12 cols).
      expect(d.line).to.equal(2);
      expect(d.col).to.equal(12);
      expect(d.endLine).to.equal(2);
      expect(d.endCol).to.equal(15);
      expect(d.source).to.equal("semantic");
    });

    it("sorts diagnostics by line then column", async () => {
      const ds = await semantic(
        "load stub\nstub:numone abc\nstub:addrone nope",
      );
      const lines = ds.map((d) => d.line);
      const sorted = [...lines].sort((a, b) => a - b);
      expect(lines).to.deep.equal(sorted);
    });
  });

  describe("clean script", () => {
    it("produces no diagnostics for a valid script", async () => {
      const ds = await semantic(
        "load stub\nset $x 1\nstub:needtwo $x two\nstub:optone --foo a",
      );
      expect(ds).to.have.length(0);
    });
  });

  describe("config variables", () => {
    it("accepts declared config sets and reads", async () => {
      const ds = await semantic(
        'load stub\nset $stub:svc "https://x"\nprint $stub:svc',
      );
      expect(ds).to.have.length(0);
    });

    it("flags unknown config keys with a suggestion", async () => {
      const ds = await semantic('load stub\nset $stub:scv "https://x"');
      expect(codes(ds)).to.include("unknown-config");
      expect(ds[0].message).to.include('Did you mean "svc"');
    });

    it("flags config vars of unloaded/unregistered modules", async () => {
      expect(codes(await semantic('set $other:svc "x"'))).to.include(
        "module-not-loaded",
      );
      expect(codes(await semantic('set $ghost:svc "x"'))).to.include(
        "unknown-module",
      );
    });

    it("warns when reading a config that is never set and has no default", async () => {
      const ds = await semantic("load stub\nprint $stub:svc");
      expect(codes(ds)).to.include("unset-config");
      expect(ds[0].severity).to.equal("warning");
    });

    it("does not warn when a default exists or the config is set", async () => {
      expect(await semantic("load stub\nprint $stub:endpoint")).to.have.length(
        0,
      );
      expect(
        await semantic('load stub\nset $stub:svc "x"\nprint $stub:svc'),
      ).to.have.length(0);
    });

    it("rejects config vars in non-set binding positions", async () => {
      const ds = await semantic("load stub\nstub:setv $stub:svc 1");
      expect(codes(ds)).to.include("config-set-only");
    });

    it("type-checks literal config values", async () => {
      const ds = await semantic("load stub\nset $stub:target 42");
      expect(codes(ds)).to.include("literal-type-mismatch");
    });

    it("flags malformed colon names", async () => {
      const ds = await semantic('load stub\nset $stub:bad.key "x"');
      expect(codes(ds)).to.include("invalid-config-var");
    });

    it("hints legacy dotted names toward the declared config", async () => {
      const ds = await semantic('load stub\nset $token.svc "x"');
      expect(codes(ds)).to.include("config-near-miss");
      expect(ds[0].message).to.include("$stub:svc");
    });
  });

  describe("inline module blocks", () => {
    it("validates qualified calls against the synthesized schema", async () => {
      const clean = await semantic(
        `def module m (
  def @double "$n: number -> number" @num($n * 2)
  def show "$a: string $b: string" (
    print $a
  )
)
print @m:double(2)
m:show one two`,
      );
      expect(clean).to.have.length(0);

      const wrongArity = await semantic(
        `def module m (
  def show "$a: string $b: string" (
    print $a
  )
)
m:show one`,
      );
      expect(codes(wrongArity)).to.include("arg-count");

      const unknown = await semantic(
        `def module m (
  def @double "$n: number -> number" @num($n * 2)
)
print @m:nope(1)`,
      );
      expect(codes(unknown)).to.include("unknown-helper");
    });

    it("flags non-def commands inside module blocks", async () => {
      const ds = await semantic(
        `def module m (
  set $x 1
)`,
      );
      expect(codes(ds)).to.include("module-def-only");
    });

    it("flags duplicate defs and invalid names", async () => {
      expect(
        codes(
          await semantic(
            `def module m (
  def @x "number" 1
  def @x "number" 2
)`,
          ),
        ),
      ).to.include("duplicate-def");

      expect(
        codes(
          await semantic(
            `def module std (
  def @x "number" 1
)`,
          ),
        ),
      ).to.include("invalid-module-name");

      const shadow = await semantic(
        `def module stub (
  def @x "number" 1
)`,
      );
      expect(codes(shadow)).to.include("module-shadows-registered");
      expect(shadow[0].severity).to.equal("warning");

      // Actually loaded name → hard collision.
      expect(
        codes(
          await semantic(
            `load stub
def module stub (
  def @x "number" 1
)`,
          ),
        ),
      ).to.include("module-name-collision");
    });
  });

  describe("load --from", () => {
    it("accepts a quoted module link with a share key", async () => {
      expect(
        codes(
          await semantic(
            `load x --from "ipfs://QmSomeCid#${"aB_4-".repeat(8)}abc"`,
          ),
        ),
      ).to.be.empty;
    });

    it("refuses a computed source before running the load", async () => {
      const ds = await semantic(
        'set $source "ipfs://QmSomeCid"\nload x --from $source',
      );
      expect(codes(ds)).to.include("invalid-module-source");
    });

    it("reports both kinds of collisions across load lists", async () => {
      const ds = await semantic(
        "load stub [needtwo @hopt]\nload other [optone>needtwo @htwo>@hopt]",
      );
      expect(
        ds.filter((d) => d.code === "import-collision").map((d) => d.line),
      ).to.eql([2, 2]);
    });

    it("keeps the command and helper name spaces separate across lists", async () => {
      const ds = await semantic(
        "load stub [needtwo]\nload other [@htwo>@needtwo]",
      );
      expect(codes(ds)).not.to.include("import-collision");
    });

    it("reports a numeric module name without throwing", async () => {
      expect((await analyze("load 123")).length).to.be.greaterThan(0);
    });

    it("treats external modules as opaque (zero diagnostics offline)", async () => {
      const ds = await semantic(
        `load x --from ipfs://QmSomeCid
x:anything 1 2 3
print @x:whatever(5)`,
      );
      expect(ds).to.have.length(0);
    });

    it("validates the source scheme and warns on registry shadowing", async () => {
      expect(
        codes(await semantic("load x --from https://example.com/lib.evml")),
      ).to.include("invalid-module-source");
      const shadow = await semantic("load stub --from ipfs://QmSomeCid");
      expect(codes(shadow)).to.include("module-shadows-registered");
      expect(shadow[0].severity).to.equal("warning");
    });
  });
  describe("capture structure", () => {
    it("allows tx and event captures on if/loop", async () => {
      const ifDs = await semantic("if true (\n  set $x 5\n) -> $tx");
      expect(codes(ifDs)).to.not.include("capture-on-block-command");

      const evDs = await semantic(
        "loop 2 (\n  set $x 5\n) -> Transfer(address) [$to]",
      );
      expect(codes(evDs)).to.not.include("capture-on-block-command");
    });

    it("flags error captures on if/loop and def commands", async () => {
      const ifDs = await semantic("if true (\n  set $x 5\n) -!> [$reason]");
      expect(codes(ifDs)).to.include("capture-on-block-command");

      const defDs = await semantic(
        'def go "()" (\n  set $x 5\n)\ngo -!> [$reason]',
      );
      expect(codes(defDs)).to.include("capture-on-block-command");
    });

    it("does not flag captures on batch", async () => {
      const ds = await semantic(
        "load stub\nbatch (\n  stub:needtwo a b\n) -> $tx",
      );
      expect(codes(ds)).to.not.include("capture-on-block-command");
    });

    it("flags tx captures combined with error captures", async () => {
      const ds = await semantic(
        "load stub\nstub:needtwo a b -> $tx -!> [$reason]",
      );
      expect(codes(ds)).to.include("tx-capture-with-error-capture");
    });

    it("flags duplicate tx-capture forms", async () => {
      const ds = await semantic("load stub\nstub:needtwo a b -> $a -> $b");
      expect(codes(ds)).to.include("duplicate-tx-capture");

      const ok = await semantic("load stub\nstub:needtwo a b -> $a -*> $b");
      expect(codes(ok)).to.not.include("duplicate-tx-capture");
    });
  });

  describe("declared error captures", () => {
    const DECLARATION_CODES = [
      "unknown-declared-error",
      "ambiguous-declared-error",
      "invalid-error-signature",
      "error-capture-destructure",
      "refusal-under-revert-arrow",
      "revert-under-refusal-arrow",
    ];
    const declarationCodes = (ds: ParseDiagnostic[]): string[] =>
      codes(ds).filter((c) => DECLARATION_CODES.includes(c));

    it("accepts a declared name, with and without a destructure", async () => {
      expect(await semantic("load stub\nstub:risky ?!> SameToken")).to.be.empty;
      expect(await semantic("load stub\nstub:risky !> BelowMinimum [$min]")).to
        .be.empty;
    });

    it("warns with a did-you-mean on a near-miss name", async () => {
      const ds = await semantic("load stub\nstub:risky ?!> BelowMinimun");
      const d = ds.find((x) => x.code === "unknown-declared-error");
      expect(d).to.exist;
      expect(d!.severity).to.equal("warning");
      expect(d!.message).to.match(/Did you mean "BelowMinimum"/);
    });

    it("stays silent on an unknown name with no close declaration", async () => {
      // Declarations are not exhaustive: the command may raise a contract
      // error the analyzer cannot see.
      expect(await semantic("load stub\nstub:risky ?!> Unauthorized")).to.be
        .empty;
    });

    it("says nothing about any bare name under a revert arrow", async () => {
      // A revert is decoded with the failing action's ABI, which the
      // analyzer never sees: not even a near miss of a declared name is
      // evidence of a mistake.
      expect(await semantic("load stub\nstub:risky -!> Nope")).to.be.empty;
      expect(await semantic("load stub\nstub:risky -!> BelowMinimun")).to.be
        .empty;
    });

    it("accepts an explicit signature without a matching declaration", async () => {
      expect(await semantic("load stub\nstub:risky -?!> Unauthorized(address)"))
        .to.be.empty;
      expect(await semantic("load stub\nstub:risky -!> Error(string) [$why]"))
        .to.be.empty;
    });

    it("checks an explicit signature against its own fields", async () => {
      // Same name as the fieldless declaration, different signature: the
      // inline one wins and one slot fits it.
      expect(
        await semantic("load stub\nstub:risky -!> SameToken(uint256) [$a]"),
      ).to.be.empty;

      const ds = await semantic(
        "load stub\nstub:risky -!> SameToken(uint256) [$a $b]",
      );
      const d = ds.find((x) => x.code === "error-capture-destructure");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(d!.message).to.match(/SameToken\(uint256\)/);
    });

    it("checks a revert destructure against the inline signature", async () => {
      const ds = await semantic(
        "load stub\nstub:risky -!> Unauthorized(address) [$a $b]",
      );
      const d = ds.find((x) => x.code === "error-capture-destructure");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(d!.message).to.match(/Unauthorized\(address\)/);
    });

    it("checks a revert destructure against a builtin signature", async () => {
      const ds = await semantic(
        "load stub\nstub:risky -?!> Error [$why $more]",
      );
      const d = ds.find((x) => x.code === "error-capture-destructure");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(d!.message).to.match(/Error\(string\)/);
      expect(await semantic("load stub\nstub:risky -?!> Panic [$code]")).to.be
        .empty;
    });

    it("flags a malformed inline signature under either timing", async () => {
      for (const arrow of ["-?!>", "?!>"]) {
        const ds = await semantic(
          `load stub\nstub:risky ${arrow} Weird(notatype)`,
        );
        const d = ds.find((x) => x.code === "invalid-error-signature");
        expect(d, arrow).to.exist;
        expect(d!.severity).to.equal("error");
      }
    });

    it("flags a destructure wider than the declared signature", async () => {
      const ds = await semantic(
        "load stub\nstub:risky !> BelowMinimum [$min $extra]",
      );
      const d = ds.find((x) => x.code === "error-capture-destructure");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(d!.message).to.match(/BelowMinimum\(uint256\)/);
    });

    it("accepts trailing holes past the declared fields", async () => {
      // The runtime skips holes before bounds-checking, so a trailing `_`
      // binds nothing and costs no field.
      expect(await semantic("load stub\nstub:risky !> BelowMinimum [$min _]"))
        .to.be.empty;
      expect(await semantic("load stub\nstub:risky !> SameToken [_]")).to.be
        .empty;
    });

    it("sees a helper's declarations under a refusal arrow", async () => {
      expect(await semantic("load stub\nset $x @stub:hfail ?!> NoExplorer")).to
        .be.empty;
      expect(
        await semantic("load stub\nset $x @stub:hfail !> NoExplorer [$chain]"),
      ).to.be.empty;
      // Binding a field straight into the assignment target.
      expect(await semantic("load stub\nset $x @stub:hfail !> Failure [_ $x]"))
        .to.be.empty;

      const ds = await semantic(
        "load stub\nset $x @stub:hfail !> NoExplorer [$chain $extra]",
      );
      expect(declarationCodes(ds)).to.deep.equal(["error-capture-destructure"]);
    });

    it("finds a helper nested in an array and in an option value", async () => {
      expect(await semantic("load stub\nset $x [1 @stub:hfail] ?!> NoExplorer"))
        .to.be.empty;
      const ds = await semantic(
        "load stub\nstub:optone --foo @stub:hfail ?!> NoExplorre",
      );
      const d = ds.find((x) => x.code === "unknown-declared-error");
      expect(d).to.exist;
      expect(d!.message).to.match(/Did you mean "NoExplorer"/);
    });

    it("flags an ambiguous bare name declared by both owners", async () => {
      const ds = await semantic("load stub\nstub:risky @stub:hfail ?!> Shared");
      const d = ds.find((x) => x.code === "ambiguous-declared-error");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(d!.message).to.match(/more than one signature/);
    });

    it("never reads the declared union for a revert clause", async () => {
      // The ambiguity that stops a refusal clause is irrelevant here — the
      // name is simply on the wrong arrow.
      const ds = await semantic(
        "load stub\nstub:risky @stub:hfail -?!> Shared",
      );
      expect(declarationCodes(ds)).to.deep.equal([
        "refusal-under-revert-arrow",
      ]);
    });

    it("accepts the inline signature that resolves an ambiguous name", async () => {
      expect(
        await semantic(
          "load stub\nstub:risky @stub:hfail ?!> Shared(uint256) [$code]",
        ),
      ).to.be.empty;
      expect(await semantic("load stub\nstub:risky @stub:hfail ?!> Shared()"))
        .to.be.empty;
    });

    it("accepts a signature declared identically by both owners", async () => {
      expect(await semantic("load stub\nstub:risky @stub:hfail !> Twin")).to.be
        .empty;
    });

    it("checks helpers on a command that takes an abi signature", async () => {
      const ds = await semantic(
        'load stub\nstub:abicall 0x4F2083f5fBede34C2714aFfb3105539775f7FE64 "transfer(address,uint256)" @stub:hfail 1 ?!> NoExplorre',
      );
      const d = ds.find((x) => x.code === "unknown-declared-error");
      expect(d).to.exist;
      expect(d!.message).to.match(/Did you mean "NoExplorer"/);
    });

    it("says nothing about declarations when the schema is unavailable", async () => {
      // Unknown module, unknown command and an opaque def command each
      // leave the line's declaration set unknown, not empty.
      expect(
        declarationCodes(await semantic("ghost:thing ?!> Whatever [$a $b]")),
      ).to.be.empty;
      expect(
        declarationCodes(
          await semantic("load stub\nstub:nosuch ?!> Whatever [$a $b]"),
        ),
      ).to.be.empty;

      const defDs = await semantic(
        'def go "()" (\n  set $x 5\n)\ngo !> Whatever [$a $b]',
      );
      expect(codes(defDs)).to.include("capture-on-block-command");
      expect(declarationCodes(defDs)).to.be.empty;
    });

    it("keeps the structural checks on a declaring command", async () => {
      const ds = await semantic(
        "load stub\nstub:risky -> $tx !> BelowMinimum [$min]",
      );
      expect(codes(ds)).to.include("tx-capture-with-error-capture");
    });

    it("says nothing about a generic clause", async () => {
      expect(await semantic("load stub\nstub:risky -?!> $failed")).to.be.empty;
      expect(await semantic("load stub\nstub:risky -!> [$reason]")).to.be.empty;
      expect(await semantic("load stub\nstub:risky ?!> $refused")).to.be.empty;
      expect(await semantic("load stub\nstub:risky !> [$reason]")).to.be.empty;
    });
  });

  describe("capture timing", () => {
    it("points a declared name under a revert arrow at the refusal arrows", async () => {
      const ds = await semantic("load stub\nstub:risky -?!> SameToken");
      const d = ds.find((x) => x.code === "refusal-under-revert-arrow");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(d!.message).to.equal(
        '"SameToken" is a refusal declared by this line; capture it with !> or ?!>',
      );
    });

    it("points a builtin name under a refusal arrow at the revert arrows", async () => {
      for (const name of ["Error", "Panic"]) {
        const ds = await semantic(`load stub\nstub:risky ?!> ${name}`);
        const d = ds.find((x) => x.code === "revert-under-refusal-arrow");
        expect(d, name).to.exist;
        expect(d!.severity).to.equal("error");
        expect(d!.message).to.equal(
          `"${name}" is a revert; capture it with -!> or -?!>`,
        );
      }
    });

    it("leaves inline signatures out of both hints", async () => {
      // `!> Error(string)` is a legal refusal clause: a read that reverted
      // while the line's arguments were evaluated fails before any send.
      expect(await semantic("load stub\nstub:risky ?!> Error(string)")).to.be
        .empty;
      expect(await semantic("load stub\nstub:risky -!> SameToken()")).to.be
        .empty;
    });

    it("rejects both required timings on one line", async () => {
      const ds = await semantic(
        "load stub\nstub:risky !> SameToken -!> Failure()",
      );
      const d = ds.find((x) => x.code === "mixed-required-capture-timing");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(
        await semantic("load stub\nstub:risky ?!> SameToken -!> Failure()"),
      ).to.be.empty;
    });

    it("rejects a revert capture inside a collecting block", async () => {
      const ds = await semantic(
        "load stub\nbatch (\nstub:risky -?!> Failure()\n)",
      );
      const d = ds.find((x) => x.code === "revert-capture-in-block");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(d!.message).to.match(/capture it on the block command instead/);
      expect(await semantic("load stub\nbatch (\nstub:risky ?!> SameToken\n)"))
        .to.be.empty;
    });

    it("rejects a revert capture on a command that sends nothing", async () => {
      const ds = await semantic("load stub\nset $x 1 -?!> $r");
      const d = ds.find((x) => x.code === "revert-capture-without-transaction");
      expect(d).to.exist;
      expect(d!.severity).to.equal("error");
      expect(d!.message).to.match(/sends no transaction/);
      expect(await semantic("load stub\nset $x @stub:hfail ?!> NoExplorer")).to
        .be.empty;
    });
  });
});
