import type { CustomArgTypes } from "@evmcrispr/sdk";
import {
  ErrorException,
  isTagged,
  readConfigValue,
  tokenSymbolCompletions,
} from "@evmcrispr/sdk";
import { SUPERFLUID_TOKENLIST_URL } from "./addresses";
import type { SuperTokenEntry } from "./utils/supertoken";

export const types: CustomArgTypes = {
  supertoken: {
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
      return tokenSymbolCompletions<SuperTokenEntry>(ctx, {
        cacheKey: `superfluid:tokenlist:symbols:${ctx.chainId}`,
        url: String(
          readConfigValue(ctx.bindings, "superfluid", "tokenlist") ??
            SUPERFLUID_TOKENLIST_URL,
        ),
        accepts: (token) => token.extensions?.superTokenInfo !== undefined,
      });
    },
  },
};
