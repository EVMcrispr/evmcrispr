import "../setup";
import { describe, it } from "bun:test";
import { expect, getTransports } from "@evmcrispr/test-utils";
import { TestContext } from "@evmcrispr/test-utils/evml";
import type { Transport } from "viem";
import { gnosis } from "viem/chains";
import { evml, Module, type ModuleContext } from "../../src";

describe("Core > hover", () => {
  const ctx = new TestContext();

  describe("over std command names", () => {
    it("should return hover info for 'set'", async () => {
      const script = "set $x 1";
      const result = await ctx.hover(script, { line: 1, col: 1 });
      expect(result).to.not.be.null;
      expect(result!.contents.join("\n")).to.include("set");
    });

    it("should return hover info for 'load'", async () => {
      const script = "load aragonos";
      const result = await ctx.hover(script, { line: 1, col: 0 });
      expect(result).to.not.be.null;
      expect(result!.contents.join("\n")).to.include("load");
    });
  });

  describe("over helpers", () => {
    it("should return hover info for @me", async () => {
      const script = "set $x @me";
      const result = await ctx.hover(script, { line: 1, col: 7 });
      expect(result).to.not.be.null;
      expect(result!.contents.join("\n")).to.include("@me");
    });

    it("should return hover info for @token", async () => {
      const script = "set $x @token(DAI)";
      const result = await ctx.hover(script, { line: 1, col: 7 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("@token");
      expect(c).to.include("address");
    });
  });

  describe("over variables", () => {
    it("should return hover info for $variable", async () => {
      const script = "set $myVar 42\nset $other $myVar";
      const result = await ctx.hover(script, { line: 2, col: 11 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("$myVar");
      expect(c).to.include("**Variable**");
    });

    it("should return variable hover even without a prior set definition", async () => {
      const script = "set $other $unknown";
      const result = await ctx.hover(script, { line: 1, col: 11 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("$unknown");
      expect(c).to.include("**Variable**");
    });

    it("describes the command parameter the variable fills", async () => {
      const script =
        'set $target 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d\nexec $target "transfer(address,uint256)" @me 1';
      const col = script.split("\n")[1].indexOf("$target") + 1;
      const result = await ctx.hover(script, { line: 2, col });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("**Variable**");
      expect(c).to.include(
        "**Parameter** `contractAddress: address` of `exec`",
      );
      expect(c).to.include("Target contract address");
    });

    it("does not attach a parameter card to a variable nested inside a helper call", async () => {
      const script =
        'set $sym "DAI"\nexec @token($sym) "transfer(address,uint256)" @me 1';
      const col = script.split("\n")[1].indexOf("$sym") + 1;
      const result = await ctx.hover(script, { line: 2, col });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("**Variable**");
      expect(c).to.not.include("contractAddress");
    });
  });

  describe("over named args", () => {
    it("describes the helper parameter a named arg fills", async () => {
      const script = "set $x @date(now offset:+1d)";
      const col = script.indexOf("offset") + 2;
      const result = await ctx.hover(script, { line: 1, col });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("**Parameter** `offset: string` of `@date`");
      expect(c).to.include("Time offset");
    });

    it("does not treat a qualified command head as a named arg", async () => {
      const script = "load sim\nsim:fork ()";
      const result = await ctx.hover(script, { line: 2, col: 1 });
      const c = result?.contents.join("\n") ?? "";
      expect(c).to.not.include("**Parameter**");
    });
  });

  describe("over command options", () => {
    it("includes the option description in the hover", async () => {
      const script =
        'exec 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d "transfer(address,uint256)" @me 1 --value 0';
      const col = script.indexOf("--value") + 3;
      const result = await ctx.hover(script, { line: 1, col });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("**Option** `--value: number` of `exec`");
      expect(c).to.include("ETH to send with the call (in wei)");
    });
  });

  describe("over address literals", () => {
    it("should return EOA-style hover info for a 0x address literal", async () => {
      // Hover lands on the address literal in the script.
      const script = "set $x 0x000000000000000000000000000000000000aaaa";
      const result = await ctx.hover(script, { line: 1, col: 8 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("EOA");
      expect(c).to.include(
        "0x000000000000000000000000000000000000aAaa".toLowerCase(),
      );
    });

    it("should return Contract-style hover info for a deployed contract on the active chain", async () => {
      // WXDAI on Gnosis — the test fork chain.
      const script = "set $x 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 1, col: 8 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("**Contract**");
      expect(c).to.include("Code size:");
    });
  });

  describe("over address-returning helpers", () => {
    it("should still render the @ens(...) signature card without an address card when no cache entry exists", async () => {
      const script = "set $x @ens(vitalik.eth)";
      const result = await ctx.hover(script, { line: 1, col: 8 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      // Always: helper signature.
      expect(c).to.include("@ens");
      expect(c).to.include("address");
      // The address card should NOT appear: hover is a pure cache reader and
      // cannot resolve helpers itself.
      expect(c).to.not.include("**EOA**");
      expect(c).to.not.include("**Contract**");
    });

    it("appends the address card under @token(...) after prewarm", async () => {
      const script = "set $x @token(DAI)";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 1, col: 8 });
      expect(result).to.not.be.null;
      // The address card lives in its own section so Monaco draws a clear
      // divider line between the signature and the address details.
      expect(result!.contents.length).to.be.greaterThan(1);
      const c = result!.contents.join("\n");
      expect(c).to.include("@token");
      expect(c).to.match(/\*\*EOA\*\*|\*\*Contract\*\*/);
    });

    it("seeds variable bindings for any command with a `type: variable` argDef", async () => {
      // Regression: previously the prewarm walker only visited
      // `load`/`set`/`switch` commands, so variables created by
      // commands like `deploy`, `new-dao`, `new-token`, `install`,
      // `sign` and `for` were never seeded — hovering them returned
      // null. The walker now visits every command and trusts each
      // command's own argDefs to decide what to bind, so any
      // `type: "variable"` argDef on any command participates in
      // prewarm automatically.
      const script = 'sign "hello" => [$sig]\nprint $sig';
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 2, col: 8 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("**Variable**");
      expect(c).to.include("$sig");
      // Placeholder bindings (value === name) shouldn't render as
      // `$sig = $sig` — that's noise.
      expect(c).to.not.include("= $sig");
    });

    it("seeds variable bindings for event-capture slots", async () => {
      // The `-> Withdrawn(uint, address) [$amount $to]` syntax
      // attaches an `EventCaptureNode` to a command. The walker has to
      // descend into `c.eventCaptures` and seed each slot as a USER
      // placeholder so hover finds `$amount` even though no command
      // argDef declares it.
      const script =
        "exec $contract withdraw() -> Withdrawn(uint,address) [$amount $to]\nprint $amount";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 2, col: 8 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("**Variable**");
      expect(c).to.include("$amount");
      expect(c).to.not.include("= $amount");
    });

    it("seeds variable bindings for error-capture slots and bool flags", async () => {
      // `-!> Err(uint) [$shortfall]` (required) and `-?!> Err $e`
      // (optional, boolean) both produce USER bindings the walker
      // must seed so hover finds them. We exercise both shapes in one
      // script — the boolVar variant goes through a different code
      // path than the destructure-slot variant.
      const script = [
        "exec $contract transfer(uint) 100 -!> InsufficientBalance(uint) [$shortfall]",
        "exec $contract approve(address,uint) $spender 1 -?!> Unauthorized() $authErr",
        "print $shortfall",
        "print $authErr",
      ].join("\n");
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const shortfall = await evm.getHoverInfo(script, { line: 3, col: 8 });
      const authErr = await evm.getHoverInfo(script, { line: 4, col: 8 });
      expect(shortfall).to.not.be.null;
      expect(shortfall!.contents.join("\n")).to.include("$shortfall");
      expect(authErr).to.not.be.null;
      expect(authErr!.contents.join("\n")).to.include("$authErr");
    });

    it("seeds capture slots and flags under every capture arrow", async () => {
      // Seeding is a property of the clause, not of its timing: all four
      // arrows bind their destructure slot and their bool flag.
      for (const arrow of ["=!>", "=?!>", "-!>", "-?!>"]) {
        const script = [
          `exec $contract transfer(uint) 100 ${arrow} Boom(uint) [$slot]`,
          `exec $contract approve(address,uint) $spender 1 ${arrow} $flag`,
          "print $slot",
          "print $flag",
        ].join("\n");
        const evm = ctx.createWorkspace();
        await evm.prewarm(script);
        const slot = await evm.getHoverInfo(script, { line: 3, col: 8 });
        const flag = await evm.getHoverInfo(script, { line: 4, col: 8 });
        expect(slot, `${arrow} slot`).to.not.be.null;
        expect(slot!.contents.join("\n")).to.include("$slot");
        expect(flag, `${arrow} flag`).to.not.be.null;
        expect(flag!.contents.join("\n")).to.include("$flag");
      }
    });

    it("appends the address card under @token(...) when used as a direct arg to a non-binding command", async () => {
      // Regression: previously the prewarm walker only visited
      // `load`/`set`/`switch` commands, so helpers used as direct args to
      // commands like `print` never reached the helper cache and hover
      // could not surface their address card.
      const script = "print @token(DAI)";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 1, col: 8 });
      expect(result).to.not.be.null;
      expect(result!.contents.length).to.be.greaterThan(1);
      const c = result!.contents.join("\n");
      expect(c).to.include("@token");
      expect(c).to.match(/\*\*EOA\*\*|\*\*Contract\*\*/);
    });
  });

  describe("with `switch` mid-script", () => {
    it("evaluates `set` rhs against the chain active at that line, not the final chain", async () => {
      // Regression: prewarm previously did a single pre-pass to find the
      // *final* effective chain, then resolved every `set` rhs against it.
      // After `switch mainnet; set $x @chainProbe(); switch optimism`, that
      // bound `$x` to the optimism value instead of the mainnet one.
      class ChainProbeModule extends Module {
        constructor(context: ModuleContext, alias?: string) {
          super(
            {
              name: "chainprobe",
              commands: {},
              helpers: {
                chainProbe: async (module) => String(await module.getChainId()),
              },
              helperReturnTypes: { chainProbe: "string" },
              helperHasArgs: { chainProbe: false },
              helperArgDefs: { chainProbe: [] },
              helperDescriptions: {
                chainProbe: "Return the active chain id as a string.",
              },
              configs: alias,
            },
            context,
          );
        }
      }

      evml.use({
        name: "chainprobe",
        load: async () => ({ default: ChainProbeModule }),
      });

      const evm = ctx.createWorkspace();
      const script = [
        "load chainprobe [@chainProbe]",
        "switch 1",
        "set $a @chainProbe()",
        "switch 100",
        "set $b @chainProbe()",
        "print $a",
        "print $b",
      ].join("\n");
      await evm.prewarm(script);

      const aCard = await evm.getHoverInfo(script, { line: 6, col: 7 });
      expect(aCard).to.not.be.null;
      const aText = aCard!.contents.join("\n");
      expect(aText).to.include("$a");
      expect(aText).to.include("= 1");
      expect(aText).to.not.include("= 100");

      const bCard = await evm.getHoverInfo(script, { line: 7, col: 7 });
      expect(bCard).to.not.be.null;
      const bText = bCard!.contents.join("\n");
      expect(bText).to.include("$b");
      expect(bText).to.include("= 100");
    });

    it("looks up `@token(SYMBOL)` against the chain active at the `set`", async () => {
      // The same shape as the user-reported bug: `set $mainnetWeth
      // @token(WETH)` after `switch mainnet`, then a `switch optimism`
      // later in the script. The variable should keep the chain-1
      // resolution. The mocked tokenlist has DAI on chain 4 and chain
      // 100 with different addresses — exactly the contrast we need.
      const script = [
        "switch 4",
        "set $rinkebyDai @token(DAI)",
        "switch 100",
        "set $gnosisDai @token(DAI)",
        "print $rinkebyDai",
      ].join("\n");
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);

      const result = await evm.getHoverInfo(script, { line: 5, col: 8 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n").toLowerCase();
      // chain 4 DAI from the mock tokenlist
      expect(c).to.include(
        "0xc7ad46e0b8a400bb3c915120d284aafba8fc4735".toLowerCase(),
      );
      // Must NOT have leaked the chain 100 DAI address
      expect(c).to.not.include(
        "0x44fa8e6f47987339850636f88629646662444217".toLowerCase(),
      );
    });
  });

  describe("over variables with prewarmed values", () => {
    it("does not let an older slow prewarm overwrite newer hover bindings", async () => {
      let resolveOldStarted!: () => void;
      let releaseOld!: () => void;
      const oldStarted = new Promise<void>((resolve) => {
        resolveOldStarted = resolve;
      });
      const oldGate = new Promise<void>((resolve) => {
        releaseOld = resolve;
      });

      class PrewarmRaceModule extends Module {
        constructor(context: ModuleContext, alias?: string) {
          super(
            {
              name: "prewarmrace",
              commands: {},
              helpers: {
                raceValue: async (_module, h, interpreters) => {
                  const value = String(
                    await interpreters.interpretNode(h.args[0]),
                  );
                  if (value === "old") {
                    resolveOldStarted();
                    await oldGate;
                  }
                  return value;
                },
              },
              helperReturnTypes: { raceValue: "string" },
              helperHasArgs: { raceValue: true },
              helperArgDefs: { raceValue: [{ name: "value", type: "string" }] },
              helperDescriptions: {
                raceValue: "Return a controllable test value.",
              },
              configs: alias,
            },
            context,
          );
        }
      }

      evml.use({
        name: "prewarmrace",
        load: async () => ({ default: PrewarmRaceModule }),
      });

      const evm = ctx.createWorkspace();
      const oldScript = "load prewarmrace [@raceValue]\nset $x @raceValue(old)";
      const newScript = "load prewarmrace [@raceValue]\nset $x @raceValue(new)";

      const oldPrewarm = evm.prewarm(oldScript);
      await oldStarted;
      await evm.prewarm(newScript);
      releaseOld();
      await oldPrewarm;

      const result = await evm.getHoverInfo(newScript, { line: 2, col: 5 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("= new");
      expect(c).to.not.include("= old");
    });

    it("renders the variable's resolved value after prewarm", async () => {
      const script = "set $myVar 42\nset $other $myVar";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 2, col: 12 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("$myVar");
      expect(c).to.include("**Variable**");
      expect(c).to.include("= 42");
    });

    it("renders @num(1 + 4) as the precomputed value after prewarm", async () => {
      const script = "set $a @num(1 + 4)\nset $b $a";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 2, col: 8 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("$a");
      expect(c).to.include("= 5");
    });

    it("evaluates nested @num arithmetic during prewarm", async () => {
      // Nested arithmetic (operator precedence) — proves the unified
      // interpreter handles helper invocations whose own args are themselves
      // helper invocations during prewarm.
      const script = "set $x @num(@num(1 + 4) * 2)\nset $y $x";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 2, col: 8 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("$x");
      expect(c).to.include("= 10");
    });

    it("evaluates ArrayExpression rhs during prewarm", async () => {
      // The unified interpreter resolves ArrayExpression nodes too, so the
      // hover card shows the array contents rather than the unresolved AST.
      const script = "set $x [1 2 3]\nset $y $x";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 2, col: 8 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("$x");
      // Each element from the resolved array should appear in the value line
      // (rendered as the array's `.toString()`, e.g. `1,2,3`).
      expect(c).to.match(/=\s+1.*2.*3/);
      // Must NOT be the placeholder `= $x` from when the walker couldn't
      // resolve the rhs.
      expect(c).to.not.include("= $x");
    });

    it("destructures helper results into individual variables", async () => {
      // `@block()` returns `[number, timestamp]`. The destructure pattern
      // should bind `$c` to the block number after prewarm so hover shows
      // the actual value rather than the literal string `$c`.
      const script = "set [$c] @block()\nprint $c";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 2, col: 7 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("$c");
      expect(c).to.include("**Variable**");
      // The binding must NOT be the placeholder `= $c` from the old
      // walker's seed-with-own-name behaviour.
      expect(c).to.not.include("= $c");
      // Block number on the test fork is some bigint — assert we render
      // a numeric `=` line.
      expect(c).to.match(/=\s+\d+/);
    });

    it("appends the address card to a variable that resolves to an address", async () => {
      const script =
        "set $dao 0x000000000000000000000000000000000000aaaa\nset $other $dao";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 2, col: 12 });
      expect(result).to.not.be.null;
      // Same as helpers: address card is its own section.
      expect(result!.contents.length).to.be.greaterThan(1);
      const c = result!.contents.join("\n");
      expect(c).to.include("$dao");
      expect(c).to.include("0x000000000000000000000000000000000000aaaa");
      expect(c).to.match(/\*\*EOA\*\*|\*\*Contract\*\*/);
    });

    it("redefining a variable shows the NEW value at the second `set`", async () => {
      const script = "set $x 1\nset $x 2";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 2, col: 5 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("$x");
      expect(c).to.include("= 2");
      expect(c).to.not.include("= 1");
    });

    it("redefining a variable shows the OLD value at the first `set`", async () => {
      const script = "set $x 1\nset $x 2";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      const result = await evm.getHoverInfo(script, { line: 1, col: 5 });
      expect(result).to.not.be.null;
      const c = result!.contents.join("\n");
      expect(c).to.include("$x");
      expect(c).to.include("= 1");
      expect(c).to.not.include("= 2");
    });

    it("renders the per-line value when the variable is used after each `set`", async () => {
      const script = "set $x 1\nset $y $x\nset $x 2\nset $z $x";
      const evm = ctx.createWorkspace();
      await evm.prewarm(script);
      // Hover the `$x` reference on line 2 — should still be 1.
      const earlier = await evm.getHoverInfo(script, { line: 2, col: 8 });
      expect(earlier).to.not.be.null;
      expect(earlier!.contents.join("\n")).to.include("= 1");
      // Hover the `$x` reference on line 4 — should now be 2.
      const later = await evm.getHoverInfo(script, { line: 4, col: 8 });
      expect(later).to.not.be.null;
      expect(later!.contents.join("\n")).to.include("= 2");
    });
  });

  describe("edge cases", () => {
    it("should return null for whitespace", async () => {
      const script = "set $x 1";
      const result = await ctx.hover(script, { line: 1, col: 50 });
      expect(result).to.be.null;
    });

    it("should return null for empty lines", async () => {
      const script = "set $x 1\n\nset $y 2";
      const result = await ctx.hover(script, { line: 2, col: 0 });
      expect(result).to.be.null;
    });

    it("should return null for lines beyond the script", async () => {
      const script = "set $x 1";
      const result = await ctx.hover(script, { line: 10, col: 0 });
      expect(result).to.be.null;
    });
  });

  describe("over config variables", () => {
    it("renders the declaration card with the default", async () => {
      const script = "set $std:tokenlist https://tokens.honeyswap.org";
      const result = await ctx.hover(script, { line: 1, col: 8 });
      expect(result).to.not.be.null;
      const text = result!.contents.join("\n");
      expect(text).to.include("**Config**");
      expect(text).to.include("$std:tokenlist");
      expect(text).to.include("Tokenlist URL");
    });

    it("shows the default when the config is unset", async () => {
      const script = "print $std:tokenlist";
      const result = await ctx.hover(script, { line: 1, col: 10 });
      expect(result).to.not.be.null;
      const text = result!.contents.join("\n");
      expect(text).to.include("Default:");
      expect(text).to.include("api.evmcrispr.com/tokenlist/{chainId}");
    });
  });

  describe("over declared errors", () => {
    /** Column of the first occurrence of `token` on the given line. */
    const colOf = (script: string, line: number, token: string) =>
      script.split("\n")[line - 1].indexOf(token) + 1;

    it("lists a command's declared errors on its card", async () => {
      const script = "load coretest\ncoretest:risky";
      const result = await ctx.hover(script, { line: 2, col: 2 });
      expect(result).to.not.be.null;
      const text = result!.contents.join("\n");
      expect(text).to.include("**Errors**");
      expect(text).to.include("BelowMinimum(uint256)");
      expect(text).to.include(
        "A part is worth less than the minimum order value",
      );
      expect(text).to.include("SameToken()");
      // Declarations are refusals: the card points at the refusal arrows.
      expect(text).to.include("=!>");
      expect(text).to.include("=?!>");
      expect(text).to.not.include("-!>");
    });

    it("lists a helper's declared errors on its card", async () => {
      const script = "load coretest\nprint @coretest:hfail()";
      const result = await ctx.hover(script, {
        line: 2,
        col: colOf(script, 2, "@coretest:hfail"),
      });
      expect(result).to.not.be.null;
      const text = result!.contents.join("\n");
      expect(text).to.include("**Errors**");
      expect(text).to.include("NoExplorer(uint256)");
      expect(text).to.include("The chain has no supported explorer");
      expect(text).to.include("=!>");
      expect(text).to.not.include("-!>");
    });

    it("leaves a card without declarations unchanged", async () => {
      const result = await ctx.hover("set $x 1", { line: 1, col: 1 });
      expect(result).to.not.be.null;
      expect(result!.contents.join("\n")).to.not.include("**Errors**");
    });

    it("describes a captured name declared by the command", async () => {
      const script = "load coretest\ncoretest:risky =!> BelowMinimum [$min]";
      const result = await ctx.hover(script, {
        line: 2,
        col: colOf(script, 2, "BelowMinimum"),
      });
      expect(result).to.not.be.null;
      const text = result!.contents.join("\n");
      expect(text).to.include("**Error**");
      expect(text).to.include("BelowMinimum(uint256)");
      expect(text).to.include("coretest:risky");
      expect(text).to.include(
        "A part is worth less than the minimum order value",
      );
      // Field table
      expect(text).to.include("minimum");
      expect(text).to.include("uint256");
    });

    it("describes a captured name declared by a helper, under either refusal arrow", async () => {
      for (const arrow of ["=!>", "=?!>"]) {
        const script = `load coretest\ncoretest:risky @coretest:hfail() ${arrow} NoExplorer`;
        const result = await ctx.hover(script, {
          line: 2,
          col: colOf(script, 2, "NoExplorer"),
        });
        expect(result, `no card after ${arrow}`).to.not.be.null;
        const text = result!.contents.join("\n");
        expect(text).to.include("NoExplorer(uint256)");
        expect(text).to.include("@coretest:hfail");
        expect(text).to.include("chain");
      }
    });

    it("shows every declaration of an ambiguous captured name", async () => {
      const script =
        "load coretest\ncoretest:risky @coretest:hfail() =!> Shared";
      const result = await ctx.hover(script, {
        line: 2,
        col: colOf(script, 2, "=!> Shared") + 4,
      });
      expect(result).to.not.be.null;
      const text = result!.contents.join("\n");
      expect(text).to.include("Shared(uint256)");
      expect(text).to.include("Shared()");
    });

    it("asks nothing of the network, cold or warm", async () => {
      // Count both routes a hover could take out: `fetch` (the ABI and
      // explorer endpoints, and viem's http transport) and the viem
      // transports the workspace was built with.
      let requests = 0;
      const transports: Record<number, Transport> = {};
      for (const [id, transport] of Object.entries(getTransports())) {
        transports[Number(id)] = ((config: never) => {
          const instance = (transport as Transport)(config);
          return {
            ...instance,
            request: async (args: never) => {
              requests++;
              return instance.request(args);
            },
          };
        }) as Transport;
      }
      const workspace = evml
        .with({ chainId: gnosis.id, transports })
        .workspace();
      const script =
        "load coretest\ncoretest:risky @coretest:hfail() =!> NoExplorer";
      const position = {
        line: 2,
        col: colOf(script, 2, "NoExplorer"),
      };

      const offline = async (label: string) => {
        const originalFetch = globalThis.fetch;
        let fetches = 0;
        requests = 0;
        globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
          fetches++;
          return originalFetch(...args);
        }) as typeof fetch;
        try {
          const result = await workspace.getHoverInfo(script, position);
          expect(result, label).to.not.be.null;
          expect(fetches, `${label}: hover fetched over HTTP`).to.equal(0);
          expect(requests, `${label}: hover made an RPC request`).to.equal(0);
        } finally {
          globalThis.fetch = originalFetch;
        }
      };

      await offline("cold cache");
      await offline("warm cache");
    });

    it("returns nothing for a name no declaration covers", async () => {
      const script = "load coretest\ncoretest:risky =!> Whatever";
      const result = await ctx.hover(script, {
        line: 2,
        col: colOf(script, 2, "Whatever"),
      });
      expect(result).to.be.null;
    });

    it("describes a Solidity builtin captured under either revert arrow", async () => {
      for (const arrow of ["-!>", "-?!>"]) {
        const script = `exec $contract transfer(uint) 100 ${arrow} Error(string) [$reason]`;
        const result = await ctx.hover(script, {
          line: 1,
          col: colOf(script, 1, "Error(string)"),
        });
        expect(result, `no builtin card after ${arrow}`).to.not.be.null;
        const text = result!.contents.join("\n");
        expect(text).to.include("**Error**");
        expect(text).to.include("Error(string)");
        expect(text).to.include(
          "The reason string of a failed `require` / `revert`",
        );
        expect(text).to.include("reason");
        expect(text).to.include("string");
      }
    });

    it("describes Panic captured under either revert arrow", async () => {
      for (const arrow of ["-!>", "-?!>"]) {
        const script = `exec $contract transfer(uint) 100 ${arrow} Panic(uint256)`;
        const result = await ctx.hover(script, {
          line: 1,
          col: colOf(script, 1, "Panic(uint256)"),
        });
        expect(result, `no Panic card after ${arrow}`).to.not.be.null;
        const text = result!.contents.join("\n");
        expect(text).to.include("Panic(uint256)");
        expect(text).to.include("panic code");
        expect(text).to.include("code");
      }
    });

    it("returns nothing for a contract or unknown name under a revert arrow", async () => {
      for (const clause of ["NotEnough(uint256,uint256)", "Whatever"]) {
        const script = `exec $contract transfer(uint) 100 -!> ${clause}`;
        const result = await ctx.hover(script, {
          line: 1,
          col: colOf(script, 1, clause),
        });
        expect(result, clause).to.be.null;
      }
    });

    it("returns nothing for a declared name under a revert arrow", async () => {
      // The analyzer already flags this as a refusal captured with the
      // wrong arrow; hover adds nothing.
      const script = "load coretest\ncoretest:risky -!> BelowMinimum";
      const result = await ctx.hover(script, {
        line: 2,
        col: colOf(script, 2, "BelowMinimum"),
      });
      expect(result).to.be.null;
    });
  });

  describe("over external module defs (load --from)", () => {
    it("fetches the module file and resolves its schema", async () => {
      // remoteModuleFixture in ../setup serves this CID via MSW.
      const script = `load extlib --from ipfs://QmCoreModuleFixture11111111111111111111111111
print @extlib:twice(2)`;
      const result = await ctx.hover(script, { line: 2, col: 12 });
      expect(result).to.not.be.null;
      expect(result!.contents.join("\n")).to.include("twice");
    });
  });
});
