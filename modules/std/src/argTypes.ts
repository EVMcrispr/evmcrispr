import type { CompletionItem, CustomArgTypes } from "@evmcrispr/sdk";
import {
  BindingsSpace,
  chainArgType,
  ErrorException,
  isTagged,
  readConfigValue,
  tokenSymbolCompletions,
  viemChainById,
} from "@evmcrispr/sdk";

export { resolveChainId } from "@evmcrispr/sdk";

const { MODULE } = BindingsSpace;

export const tokenSymbolArgType: CustomArgTypes[string] = {
  validate(name, input) {
    const value =
      isTagged(input) && (input.kind === "Text" || input.kind === "Address")
        ? input.value
        : input;
    if (typeof value !== "string") {
      throw new ErrorException(`${name} must be a string, got ${value}`);
    }
  },
  async completions(ctx) {
    if (!ctx.chainId) return [];

    return tokenSymbolCompletions(ctx, {
      cacheKey: `tokenlist:symbols:${ctx.chainId}`,
      url: String(
        readConfigValue(ctx.bindings, "std", "tokenlist", {
          chainId: ctx.chainId,
        }) ?? `https://api.evmcrispr.com/tokenlist/${ctx.chainId}`,
      ),
      native: viemChainById(ctx.chainId)?.nativeCurrency ?? {
        symbol: "ETH",
        name: "Ether",
      },
    });
  },
};

export const types: CustomArgTypes = {
  chain: chainArgType,
  "token-symbol": tokenSymbolArgType,
  module: {
    validate(name, input) {
      const value =
        isTagged(input) && input.kind === "Text" ? input.value : input;
      if (typeof value !== "string") {
        throw new ErrorException(`${name} must be a string, got ${value}`);
      }
    },
    completions(ctx) {
      const json = ctx.bindings.getMetadata("__available_modules__");
      if (!json) return [];

      try {
        const available = JSON.parse(json) as {
          name: string;
          description?: string;
        }[];
        return available
          .filter(({ name }) => !ctx.bindings.hasBinding(name, MODULE))
          .map(
            ({ name, description }): CompletionItem => ({
              label: name,
              insertText: name,
              kind: "field",
              sortPriority: 1,
              documentation: description,
            }),
          );
      } catch {
        return [];
      }
    },
    async resolve(rawValue, ctx) {
      const moduleData = ctx.cache.getBindingValue(rawValue, MODULE);
      if (!moduleData) return [];

      return [{ type: MODULE, identifier: rawValue, value: moduleData }];
    },
  },
};
