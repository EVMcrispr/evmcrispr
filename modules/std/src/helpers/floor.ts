import { defineHelper } from "@evmcrispr/sdk";
import type Std from "..";
import { roundedExact } from "./_expr";

export default defineHelper<Std>({
  name: "floor",
  inTitles: true,
  description:
    "Evaluate arithmetic exactly, like @num, and round the result toward negative infinity, to a 256-bit integer.",
  returnType: "number",
  args: [
    {
      name: "tokens",
      type: "any",
      rest: true,
      description: "Arithmetic expression (e.g. `$a + $b * 2`)",
    },
  ],
  run: roundedExact("floor"),
});
