import { getChainNativeCurrency, resolveToken } from "@evmcrispr/module-std";
import { defineHelper, ErrorException, isNum, Num } from "@evmcrispr/sdk";
import {
  compileOperand,
  constraint,
  constrainWord,
  firstWordParam,
  type InputParam,
  isLiveArg,
  isRuntimeValue,
  kindOf,
  liveRead,
  materializeWord,
  OP_SELECTORS,
  opReadParam,
  opSelector,
  rawParam,
  readTarget,
  targetCallParam,
  tokenRead,
  toWord,
  wordOpParam,
} from "@evmcrispr/sdk/onchain";
import { parseAbiItem, toFunctionSelector, zeroAddress } from "viem";
import type Token from "..";

/** Base units are whole: what is left over after them is dropped. */
const toBaseUnits = (amount: Num, decimals: number): Num =>
  Num.fromBigInt(amount.mul(Num(10n ** BigInt(decimals))).truncBigInt());

export default defineHelper({
  name: "amount",
  inTitles: true,
  description:
    "Convert a human-readable token amount to its base unit (applying decimals).",
  compileDescription:
    "Uses the input’s decimal scale and a live `decimals()` read, dropping any fraction of a base unit after conversion.",
  returnType: "number",
  args: [
    {
      name: "tokenSymbolOrAddress",
      type: "token-symbol",
      description: "Token symbol (e.g. `DAI`) or address",
    },
    {
      name: "amount",
      type: "number",
      fractional: true,
      description: "Human-readable amount",
    },
  ],
  async run(
    module: Token,
    { tokenSymbolOrAddress: tokenSymbolOrAddressArg, amount },
  ) {
    const tokenSymbolOrAddress = String(tokenSymbolOrAddressArg);

    const tokenAddr = await resolveToken(module, tokenSymbolOrAddress);

    if (tokenAddr === zeroAddress) {
      const chain = await module.getChain();
      const { decimals } = getChainNativeCurrency(chain);
      return toBaseUnits(Num(amount), decimals);
    }

    const client = await module.getClient();
    const decimals = await client.readContract({
      address: tokenAddr,
      abi: [parseAbiItem("function decimals() view returns (uint8)")],
      functionName: "decimals",
    });
    return toBaseUnits(Num(amount), decimals);
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@amount! expects (token amount), e.g. @amount!(DAI 1.5)",
      );
    }
    const token = await readTarget(ctx, "amount!", node.args[0], (value) =>
      resolveToken(ctx.module, String(value)),
    );
    const input = isLiveArg(ctx, node.args[1])
      ? await compileOperand(ctx, node.args[1])
      : await ctx.interpreters.interpretNode(node.args[1]);
    const native =
      token === zeroAddress
        ? getChainNativeCurrency(await ctx.module.getChain()).decimals
        : undefined;
    let numerator: InputParam;
    let denominator: bigint;
    if (isRuntimeValue(input)) {
      if (kindOf(input) !== "Uint")
        throw new ErrorException(
          `@amount! live amount must resolve to an unsigned integer, got a ${kindOf(input)} value`,
        );
      numerator = materializeWord(ctx, input);
      denominator = 10n ** BigInt(input.scale ?? 0);
    } else {
      if (!isNum(input) || Num(input).lt(Num(0n)))
        throw new ErrorException(
          `@amount! amount must be a non-negative decimal number, got ${input}`,
        );
      const amount = Num(input);
      if (native !== undefined) return toBaseUnits(amount, native);
      numerator = rawParam(toWord(amount.num));
      denominator = amount.den;
    }
    // A power of ten fits in one word through 10^77. Cut the reply before
    // using it as an argument, even if the contract returns trailing words.
    const decimals = async () => {
      const read = targetCallParam(
        ctx,
        token,
        toFunctionSelector("function decimals()"),
      );
      if (typeof token === "string") return firstWordParam(ctx, read);
      const currency = getChainNativeCurrency(await ctx.module.getChain());
      return tokenRead(
        ctx,
        token,
        rawParam(toWord(BigInt(currency.decimals))),
        read,
      ).param;
    };
    const scale =
      native !== undefined
        ? rawParam(toWord(10n ** BigInt(native)))
        : opReadParam(ctx, opSelector("exp"), [
            rawParam(toWord(10n)),
            constrainWord(ctx, await decimals(), constraint("Lte", 77n)),
          ]);
    return liveRead(
      denominator === 1n
        ? wordOpParam(ctx, "mul", false, numerator, scale)
        : opReadParam(ctx, OP_SELECTORS.mulDiv, [
            numerator,
            scale,
            rawParam(toWord(denominator)),
            rawParam(toWord(0n)),
          ]),
      "uint256",
    );
  },
});
