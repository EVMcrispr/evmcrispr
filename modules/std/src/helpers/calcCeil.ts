import { defineHelper } from "@evmcrispr/sdk";
import type Std from "..";
import { checkedArithmetic } from "./_expr";

const arithmetic = checkedArithmetic("ceil");

export default defineHelper<Std>({
  name: "calcCeil",
  inTitles: true,
  description:
    "Evaluate checked 256-bit integer arithmetic; root division rounds ceil.",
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
