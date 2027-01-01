import {
  defineHelper,
  ErrorException,
  markSignedInteger,
  Num,
} from "@evmcrispr/sdk";
import {
  compileOperand,
  isRuntimeValue,
  kindOf,
  liveRead,
  materializeWord,
} from "@evmcrispr/sdk/onchain";
import {
  type ArgSpec,
  buildCall,
  opCallParam,
  scaleOf,
} from "@evmcrispr/sdk/onchain/compiler";
import { type AbiFunction, parseAbiItem, stringToHex } from "viem";
import type Lang from "..";
import { decimalRounding, decimalSignedness, parseDecimal } from "./_decimal";

export default defineHelper({
  name: "num.parse",
  inTitles: true,
  description:
    "Parse ordinary decimal notation into base units with explicit rounding and signedness.",
  compileDescription:
    "Parse live decimal strings; precision must be 0–77. Rounding and signedness are constant options.",
  returnType: "number",
  args: [
    {
      name: "value",
      type: ["string", "number"],
      fractional: true,
      description: "Input decimal string",
    },
    {
      name: "decimals",
      type: "number",
      description: "Decimal precision (0–77)",
    },
    {
      name: "rounding",
      type: "string",
      optional: true,
      description: "trunc (default), floor, or ceil",
    },
    {
      name: "signedness",
      type: "string",
      optional: true,
      description: "signed (default) or unsigned",
    },
  ],
  async run(
    _: Lang,
    { value, decimals, rounding: roundingArg, signedness: signednessArg },
  ) {
    const rounding = roundingArg?.value;
    const signedness = signednessArg?.value;

    const result = Num(parseDecimal(value, decimals, rounding, signedness));
    return decimalSignedness(signedness) ? markSignedInteger(result) : result;
  },
  compile: async (ctx, node) => {
    if (node.args.length < 2 || node.args.length > 4)
      throw new ErrorException(
        "@num.parse! expects (value decimals rounding? signedness?)",
      );
    const rounding = decimalRounding(
      node.args[2]
        ? await ctx.interpreters.interpretNode(node.args[2])
        : undefined,
    );
    const signed = decimalSignedness(
      node.args[3]
        ? await ctx.interpreters.interpretNode(node.args[3])
        : undefined,
    );
    const value = await compileOperand(ctx, node.args[0]);
    const precision = await compileOperand(ctx, node.args[1]);
    if (kindOf(precision) !== "Uint" || scaleOf(precision))
      throw new ErrorException("Decimal precision must be an unsigned integer");
    const specs: ArgSpec[] = [];
    if (!isRuntimeValue(value))
      specs.push({ kind: "value", value: stringToHex(String(value)) });
    else {
      if (kindOf(value) !== "String" && kindOf(value) !== "Bytes")
        throw new ErrorException(
          "@num.parse! live input must be a string or bytes",
        );
      specs.push({ kind: "dyn", param: value.param });
    }
    specs.push(
      { kind: "word", param: materializeWord(ctx, precision) },
      { kind: "value", value: Num(rounding) },
    );
    const fn = parseAbiItem(
      `function ${signed ? "parseUnits" : "parseUnitsUnsigned"}(bytes,uint256,uint8) pure returns (${signed ? "int256" : "uint256"})`,
    ) as AbiFunction;
    const call = buildCall(ctx, fn, specs);
    return liveRead(opCallParam(ctx, call), signed ? "int256" : "uint256");
  },
});
