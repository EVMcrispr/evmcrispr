import { getChainNativeCurrency, resolveToken } from "@evmcrispr/module-std";
import { defineHelper, ErrorException, isNum, Num } from "@evmcrispr/sdk";
import {
  compileOperand,
  isLiveArg,
  materializeWord,
  OP_SELECTORS,
  opReadParam,
  opSelector,
  rawParam,
  readTarget,
  targetCallParam,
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
    "Scales against a live `decimals()` read rather than a build-time constant.",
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
    const decimalsOf = () =>
      targetCallParam(ctx, token, toFunctionSelector("function decimals()"));
    if (isLiveArg(ctx, node.args[1])) {
      // A live amount is a whole number of tokens read when the assertion
      // runs: base units are mul(amount, exp(10, decimals)).
      const live = await compileOperand(ctx, node.args[1]);
      if (live.kind !== "const") {
        if (live.cat !== "Uint") {
          throw new ErrorException(
            `@amount! live amount must resolve to an unsigned integer, got a ${live.cat} value`,
          );
        }
        if (token === zeroAddress) {
          const chain = await ctx.module.getChain();
          const { decimals } = getChainNativeCurrency(chain);
          return {
            kind: "call",
            param: wordOpParam(
              ctx,
              "mul",
              false,
              materializeWord(ctx, live),
              rawParam(toWord(10n ** BigInt(decimals))),
            ),
            cat: "Uint",
          };
        }
        const scale = opReadParam(ctx, opSelector("exp"), [
          rawParam(toWord(10n)),
          decimalsOf(),
        ]);
        return {
          kind: "call",
          param: wordOpParam(
            ctx,
            "mul",
            false,
            materializeWord(ctx, live),
            scale,
          ),
          cat: "Uint",
        };
      }
    }
    const value = await ctx.interpreters.interpretNode(node.args[1]);
    if (!isNum(value) || Num(value).lt(Num(0n))) {
      throw new ErrorException(
        `@amount! amount must be a non-negative decimal number, got ${value}`,
      );
    }
    const amount = Num(value);
    if (token === zeroAddress) {
      // The native token's decimals are a chain constant: fold fully.
      const chain = await ctx.module.getChain();
      const { decimals } = getChainNativeCurrency(chain);
      return {
        kind: "const",
        cat: "Uint",
        value: toBaseUnits(amount, decimals),
      };
    }
    // Base units are amount * 10^decimals against the LIVE decimals read;
    // a fraction multiplies first and divides once, dropping the remainder.
    const scale = opReadParam(ctx, opSelector("exp"), [
      rawParam(toWord(10n)),
      decimalsOf(),
    ]);
    return {
      kind: "call",
      param: amount.isInteger()
        ? wordOpParam(ctx, "mul", false, rawParam(toWord(amount.num)), scale)
        : opReadParam(ctx, OP_SELECTORS.mulDiv, [
            rawParam(toWord(amount.num)),
            scale,
            rawParam(toWord(amount.den)),
            rawParam(toWord(0n)),
          ]),
      cat: "Uint",
    };
  },
});
