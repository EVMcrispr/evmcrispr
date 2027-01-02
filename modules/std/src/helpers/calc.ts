import { defineHelper } from "@evmcrispr/sdk";
import type Std from "..";
import { checkedArithmetic } from "./_expr";

const arithmetic = checkedArithmetic("trunc");

export default defineHelper<Std>({
  name: "calc",
  inTitles: true,
  description:
    "Evaluate whole-number arithmetic as Solidity does: 256 bits, checked for overflow, with // for truncating division.",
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
