import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { BindingsSpace, Num } from "@evmcrispr/sdk";

it("keeps all bindings intact when a nested destructure fails", async () => {
  const interpreter = new Interpreter(createEvml().registry, {
    account: "0x0000000000000000000000000000000000000001",
  });
  await expect(
    interpreter.interpret("set $a 1\nset [$a [$b $c]] [2 [3]]"),
  ).rejects.toThrow("out of bounds");
  expect(interpreter.getBinding("$a", BindingsSpace.USER)).toEqual(Num(1));
  expect(interpreter.getBinding("$b", BindingsSpace.USER)).toBeUndefined();
});
