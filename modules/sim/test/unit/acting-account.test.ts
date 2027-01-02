import "../setup";
import { describe, expect, it } from "bun:test";
import type { BlockExpressionNode } from "@evmcrispr/sdk";
import { evml, parseScript } from "@evmcrispr/test-utils/evml";
import { collectSwitchTargets } from "../../src/lib/forks";

const WHO = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const diagnostics = async (script: string) =>
  (await evml.script(script).validate()).diagnostics;

describe("Sim > analysis of the acting account", () => {
  it("plans the same networks as the script's switches", () => {
    const { ast } = parseScript(`sim:fork (
      switch 1e2
      switch 100.0000000000000001
      switch 9007199254740993
      set $network optimism
      if true (
        switch $network
        switch gnosis
      )
      other:switch base
    )`);
    const block = ast.body[0].args[0] as BlockExpressionNode;
    expect(collectSwitchTargets(block.body)).toEqual([100, 10]);
  });

  it("warns on sim:fork --from and says to write --as", async () => {
    const found = (
      await diagnostics(`load sim\nsim:fork --from ${WHO} (\n  print 1\n)`)
    ).find((d) => d.code === "deprecated-option");
    expect(found?.severity).toBe("warning");
    expect(found?.message).toBe(
      '--from is deprecated for "sim:fork". Write `sim:fork --as <address>` instead.',
    );
  });

  it("accepts sim:fork --as and --on", async () => {
    expect(
      await diagnostics(
        `load sim\nsim:fork --as ${WHO} --on gnosis --block-number 123 (\n  print 1\n)`,
      ),
    ).toEqual([]);
  });

  it("accepts a bare switch anywhere inside a fork", async () => {
    expect(
      await diagnostics(
        `load sim\nsim:fork (\n  switch gnosis\n  if true (\n    switch --as ${WHO}\n  )\n)`,
      ),
    ).toEqual([]);
  });
});
