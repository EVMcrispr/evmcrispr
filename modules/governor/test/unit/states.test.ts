import "../setup";
import { expect, it } from "bun:test";
import { createEvml } from "@evmcrispr/core";
import governor from "../../src";

it("compares the number that the ! form of a state gives", async () => {
  const evml = createEvml();
  evml.use({ name: "governor", load: async () => ({ default: governor }) });
  const said = async (condition: string) =>
    (
      await evml
        .workspace()
        .getFullDiagnostics(
          `load governor\nset $g 0x44fA8E6f47987339850636F88629646662444217\n${condition}`,
        )
    ).map((d) => d.code);
  const id = `0x${"11".repeat(32)}`;
  expect(await said("assert [@governor:proposalState!($g 42) == 4]")).toEqual(
    [],
  );
  expect(
    await said(`assert [@governor:timelockOperationState!($g ${id}) == 2]`),
  ).toEqual([]);
  // The plain form is the name of the state.
  expect(
    await said("if @bool(@governor:proposalState($g 42) == 4) (\n  exit\n)"),
  ).toEqual(["type-mismatch"]);
});
