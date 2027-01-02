import { defineHelper } from "@evmcrispr/sdk";
import type Std from "..";
import { checkedArithmetic } from "./_expr";

const arithmetic = checkedArithmetic("floor");

export default defineHelper<Std>({
  name: "calcFloor",
  inTitles: true,
  description:
    "Evaluate checked 256-bit integer arithmetic; root division rounds floor.",
  compileDescription: "The same checked arithmetic evaluated on-chain.",
  returnType: "number",
  args: [
    {
      name: "tokens",
      type: "any",
      rest: true,
      description: "Integer arithmetic expression",
    },
  ],
  run: arithmetic.run,
  compile: arithmetic.compile,
});
