import { describe, it } from "bun:test";
import Std from "@evmcrispr/module-std";
import type { ModuleContext } from "@evmcrispr/sdk";
import {
  BindingsManager,
  BindingsSpace,
  bytes,
  text,
  type Value,
} from "@evmcrispr/sdk";
import type { HelperResolver } from "@evmcrispr/sdk/host";
import { expect } from "@evmcrispr/test-utils";
import { gnosis, mainnet } from "viem/chains";
import { createEvml } from "../../../src";
import type { PrewarmSnapshot } from "../../../src/scriptWalk";
import { walkScript } from "../../../src/scriptWalk";

/**
 * Incremental prewarm tests, driven directly through `walkScript`.
 *
 * The spy helper returns an incrementing counter, so a binding's value
 * reveals *when* it was resolved: a replayed checkpoint keeps the value
 * from the original walk, a re-walk picks up a fresh counter value.
 * Each walk gets a fresh module cache so helper memoization can't mask
 * whether checkpoint replay happened.
 */
function makeSpy() {
  let counter = 0;
  const calls: {
    name: Parameters<HelperResolver>[0];
    args: Value[];
    chainId: number;
  }[] = [];
  const resolveHelper: HelperResolver = async (name, args, chainId) => {
    calls.push({ name, args, chainId });
    counter += 1;
    return text(String(counter));
  };
  return { calls, resolveHelper };
}

const std = new Std({} as ModuleContext);

const stdBinding = () =>
  new BindingsManager([
    {
      type: BindingsSpace.MODULE,
      identifier: "std",
      value: {
        commands: std.commands,
        helpers: { ...std.helpers, spy: async () => "unused" },
        helperReturnTypes: { ...std.helperReturnTypes, spy: "string" },
        helperHasArgs: { ...std.helperHasArgs, spy: true },
        helperArgDefs: { ...std.helperArgDefs, spy: [] },
        helperDescriptions: std.helperDescriptions,
        commandDescriptions: std.commandDescriptions,
        types: std.types,
      },
    },
  ]);

async function walk(
  script: string,
  resolveHelper: HelperResolver,
  previous?: PrewarmSnapshot,
  initialChainId: number = mainnet.id,
) {
  return walkScript(
    script,
    Number.POSITIVE_INFINITY,
    stdBinding(),
    resolveHelper,
    undefined,
    initialChainId,
    previous,
  );
}

const USER = BindingsSpace.USER;

describe("evml > incremental prewarm", () => {
  it("passes odd-length quoted hex and bytes to completion helpers without erasing their kinds", async () => {
    const { calls, resolveHelper } = makeSpy();
    await walk('set $a @spy("0xabc" 0xab)', resolveHelper);
    expect(calls[0].args).to.deep.equal([text("0xabc"), bytes("0xab")]);
  });

  it("reuses the whole prefix when appending at the end", async () => {
    const { resolveHelper } = makeSpy();
    const scriptV1 = "set $a @spy(one)";
    const first = await walk(scriptV1, resolveHelper);
    expect(first.bindings.getBindingValue("$a", USER)).to.deep.equal({
      kind: "Text",
      value: "1",
    });
    expect(first.snapshot.checkpoints).to.have.lengthOf(1);

    const scriptV2 = "set $a @spy(one)\nset $b @spy(two)";
    const second = await walk(scriptV2, resolveHelper, first.snapshot);
    // $a replayed from the checkpoint (still "1"); only $b resolved anew.
    expect(second.bindings.getBindingValue("$a", USER)).to.deep.equal({
      kind: "Text",
      value: "1",
    });
    expect(second.bindings.getBindingValue("$b", USER)).to.not.deep.equal({
      kind: "Text",
      value: "1",
    });
    expect(second.snapshot.checkpoints).to.have.lengthOf(2);
  });

  it("re-walks from the changed command on mid-script edits", async () => {
    const { resolveHelper } = makeSpy();
    const v1 = "set $a @spy(one)\nset $b @spy(two)\nset $c @spy(three)";
    const first = await walk(v1, resolveHelper);
    expect(first.bindings.getBindingValue("$b", USER)).to.deep.equal({
      kind: "Text",
      value: "2",
    });

    const v2 = "set $a @spy(one)\nset $b @spy(changed)\nset $c @spy(three)";
    const second = await walk(v2, resolveHelper, first.snapshot);
    // $a replayed; $b and $c re-resolved (bindings flow forward).
    expect(second.bindings.getBindingValue("$a", USER)).to.deep.equal({
      kind: "Text",
      value: "1",
    });
    expect(second.bindings.getBindingValue("$b", USER)).to.not.deep.equal({
      kind: "Text",
      value: "2",
    });
  });

  it("does not match on a character prefix when the last token grew", async () => {
    const { resolveHelper } = makeSpy();
    const first = await walk("set $hello @spy(x)", resolveHelper);
    expect(first.bindings.getBindingValue("$hello", USER)).to.deep.equal({
      kind: "Text",
      value: "1",
    });

    // `set $hello …` is a character prefix of `set $hellow …` but the
    // token changed — the checkpoint must not be reused.
    const second = await walk(
      "set $hellow @spy(x)",
      resolveHelper,
      first.snapshot,
    );
    expect(second.bindings.getBindingValue("$hello", USER)).to.be.undefined;
    expect(second.bindings.getBindingValue("$hellow", USER)).to.deep.equal({
      kind: "Text",
      value: "2",
    });
  });

  it("reuses checkpoints across line shifts and remaps history lines", async () => {
    const { resolveHelper } = makeSpy();
    const first = await walk("set $a @spy(one)", resolveHelper);
    expect(first.variableHistory.get("$a")?.[0].line).to.equal(1);

    // Insert two blank lines above: same command text, new line number.
    const second = await walk(
      "\n\nset $a @spy(one)",
      resolveHelper,
      first.snapshot,
    );
    // Replayed (value survives with a fresh helper cache) and remapped.
    expect(second.bindings.getBindingValue("$a", USER)).to.deep.equal({
      kind: "Text",
      value: "1",
    });
    expect(second.variableHistory.get("$a")?.[0].line).to.equal(3);
  });

  it("checkpoints chain state across switch commands", async () => {
    const { calls, resolveHelper } = makeSpy();
    const v1 = "switch gnosis\nset $a @spy(one)";
    const first = await walk(v1, resolveHelper);
    expect(first.chainId).to.equal(gnosis.id);

    const v2 = "switch gnosis\nset $a @spy(one)\nset $b @spy(two)";
    const second = await walk(v2, resolveHelper, first.snapshot);
    expect(second.bindings.getBindingValue("$a", USER)).to.deep.equal({
      kind: "Text",
      value: "1",
    });
    // The new command resolved on the switched-to chain restored from
    // the last reused checkpoint.
    const newCall = calls.find((c) => c.args.some((v) => String(v) === "two"));
    expect(newCall?.chainId).to.equal(gnosis.id);
  });

  it("ignores snapshots recorded from a different starting chain", async () => {
    const { resolveHelper } = makeSpy();
    const first = await walk("set $a @spy(one)", resolveHelper);
    const second = await walk(
      "set $a @spy(one)",
      resolveHelper,
      first.snapshot,
      gnosis.id,
    );
    // Prefix not reused: the helper ran again.
    expect(second.bindings.getBindingValue("$a", USER)).to.not.deep.equal({
      kind: "Text",
      value: "1",
    });
  });

  it("reuses nothing when the previous snapshot is empty", async () => {
    const { resolveHelper } = makeSpy();
    const result = await walk("set $a @spy(one)", resolveHelper, {
      initialChainId: mainnet.id,
      checkpoints: [],
    });
    expect(result.bindings.getBindingValue("$a", USER)).to.deep.equal({
      kind: "Text",
      value: "1",
    });
  });
});

it("replays unresolved reassignments instead of reviving an earlier value", async () => {
  const resolve: HelperResolver = async () => undefined;
  const prefix = "set $a x\nset $a @spy(one)";
  const first = await walk(prefix, resolve);
  expect(first.bindings.getBinding("$a", USER)?.syntax, "initial").to.exist;
  const second = await walk(`${prefix}\nset $b $a`, resolve, first.snapshot);
  expect(second.bindings.getBinding("$a", USER)?.syntax, "replay").to.exist;
  expect(second.bindings.getBindingValue("$a", USER)).to.be.null;
  expect(second.bindings.getBindingValue("$b", USER)).to.be.null;
});

it("keeps a bare operator distinct from quoted text in the helper cache", async () => {
  const { calls, resolveHelper } = makeSpy();
  await walk('set $a @spy(1 + 2)\nset $b @spy(1 "+" 2)', resolveHelper);
  expect(calls).to.have.lengthOf(2);
});

it("only evaluates hex as a number when the comparison uses a bare literal", async () => {
  const workspace = createEvml().workspace();
  for (const [operand, expected] of [
    ["0x01", "true"],
    ['"0x01"', '@bool("0x01" == 1)'],
    ["$b", "@bool($b == 1)"],
  ]) {
    const script = `set $b 0x01\nset $a @bool(${operand} == 1)\nprint $a`;
    await workspace.prewarm(script);
    const hover = await workspace.getHoverInfo(script, { line: 3, col: 7 });
    expect(hover?.contents[0]).to.equal(`**Variable** $a = ${expected}`);
  }
});

it("resolves native symbols against the switched chain", async () => {
  const workspace = createEvml().workspace();
  const script =
    "switch gnosis\nset $a @bool(@token(XDAI) == 0x0000000000000000000000000000000000000000)\nprint $a";
  const real = globalThis.fetch;
  globalThis.fetch = (async () =>
    Response.json({ tokens: [] })) as unknown as typeof fetch;
  try {
    await workspace.prewarm(script);
    const hover = await workspace.getHoverInfo(script, { line: 3, col: 7 });
    expect(hover?.contents[0]).to.equal("**Variable** $a = true");
  } finally {
    globalThis.fetch = real;
  }
});

it("resolves token symbols again when a list changes between edits", async () => {
  const workspace = createEvml().workspace();
  const real = globalThis.fetch;
  const first = `0x${"1".repeat(40)}`;
  const second = `0x${"2".repeat(40)}`;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    return Response.json({
      tokens: [
        {
          chainId: 1,
          symbol: "DAI",
          address: url.endsWith("first") ? first : second,
        },
      ],
    });
  }) as typeof fetch;
  try {
    for (const [list, expected] of [
      ["first", true],
      ["second", false],
      ["first", true],
    ]) {
      const script = `set $std:tokenlist "https://example.com/${list}"\nset $a @bool(@token(DAI) == ${first})\nprint $a`;
      await workspace.prewarm(script);
      const hover = await workspace.getHoverInfo(script, { line: 3, col: 7 });
      expect(hover?.contents[0]).to.equal(`**Variable** $a = ${expected}`);
    }
  } finally {
    globalThis.fetch = real;
  }
});

it("resolves an imported alias again when it names another helper", async () => {
  const tag = createEvml();
  tag.use({ name: "more", load: async () => ({ default: Std }) });
  const workspace = tag.workspace();
  for (const [name, expected] of [
    ["num", "64"],
    ["bytes", "0x40"],
  ]) {
    const script = `load more [@${name}>@calcValue]\nset $a @calcValue(64)\nprint $a`;
    await workspace.prewarm(script);
    const hover = await workspace.getHoverInfo(script, { line: 3, col: 7 });
    expect(hover?.contents[0]).to.equal(`**Variable** $a = ${expected}`);
  }
});

it("warms helpers with variables as of the call and includes options", async () => {
  const { calls, resolveHelper } = makeSpy();
  await walk(
    "set $a first\nprint @spy($a) --label @spy(option)\nset $a last",
    resolveHelper,
  );
  expect(calls.map((c) => String(c.args[0]))).to.deep.equal([
    "first",
    "option",
  ]);
});

it("does not execute helper names in import lists", async () => {
  const { calls, resolveHelper } = makeSpy();
  await walk("load more [@spy]", resolveHelper);
  expect(calls).to.be.empty;
});

it("does not show the previous script's variable values while the edit waits for prewarm", async () => {
  const workspace = createEvml().workspace();
  await workspace.prewarm("set $a 100\nprint $a");
  const hover = await workspace.getHoverInfo("set $a 200\nprint $a", {
    line: 2,
    col: 7,
  });
  expect(hover?.contents.join(" ") ?? "").not.to.include("100");
});

it("keeps local module definitions qualified in the keyword list", async () => {
  const workspace = createEvml().workspace();
  const result = await workspace.getKeywords(`def module helpers (
  def @mine! [] number 1
  def move [] (
    print 1
  )
)
def @double! [] number 2`);
  expect(result.commands).to.include("helpers:move");
  expect(result.commands).not.to.include("move");
  expect(result.helpers).to.include.members([
    "@helpers:mine",
    "@helpers:mine!",
    "@double!",
    "@double",
  ]);
  expect(result.helpers).not.to.include("@mine!");
});

it("does not cache an in-flight lookup that returns after a flush", async () => {
  const workspace = createEvml().workspace();
  const real = globalThis.fetch;
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = `0x${"1".repeat(40)}`;
  const second = `0x${"2".repeat(40)}`;
  let calls = 0;
  globalThis.fetch = (async () => {
    const address = ++calls === 1 ? first : second;
    start();
    await gate;
    return Response.json({ tokens: [{ chainId: 1, symbol: "DAI", address }] });
  }) as unknown as typeof fetch;
  try {
    const script = `set $a @bool(@token(DAI) == ${first})\nprint $a`;
    const before = workspace.prewarm(script);
    await started;
    workspace.flushCache();
    release();
    await before;
    await workspace.prewarm(script);
    expect(calls).to.equal(2);
    const hover = await workspace.getHoverInfo(script, { line: 2, col: 7 });
    expect(hover?.contents[0]).to.equal("**Variable** $a = false");
  } finally {
    release();
    globalThis.fetch = real;
  }
});

it("never pins text while editing a script", async () => {
  const workspace = createEvml().workspace();
  const script = 'set $std:ipfsJwt "test"\nset $cid @ipfs("draft")\nprint $cid';
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return Response.json({ IpfsHash: "mock" });
  }) as typeof fetch;
  try {
    await workspace.prewarm(script);
    await workspace.getCompletions(script, { line: 3, col: 7 });
    await workspace.getHoverInfo(script, { line: 3, col: 8 });
    expect(calls).to.deep.equal([]);
  } finally {
    globalThis.fetch = real;
  }
});

it("keeps credentials out of preview values without disabling ordinary helpers", async () => {
  const script =
    'set $std:ipfsJwt "preview-test"\nset $copy $std:ipfsJwt\nset $n @num(1 + 2)\nprint $copy\nprint $n';
  const workspace = createEvml().workspace();
  await workspace.prewarm(script);
  const hover = (line: number) =>
    workspace.getHoverInfo(script, { line, col: 7 });
  expect((await hover(4))?.contents.join(" ")).not.to.contain("preview-test");
  expect((await hover(5))?.contents[0]).to.equal("**Variable** $n = 3");
});
