import type { CustomArgTypes } from "@evmcrispr/sdk";
import {
  chainArgType,
  chainIdForName,
  chainNames,
  ErrorException,
  fieldItem,
  isTagged,
} from "@evmcrispr/sdk";
import { ADAPTERS } from "./adapters/registry";
import { SUPPORTED_CHAINS } from "./addresses";

export const types: CustomArgTypes = {
  chain: {
    ...chainArgType,
    // Any chain is a valid answer; these are the ones some bridge serves.
    completions: () =>
      chainNames()
        .filter((name) =>
          SUPPORTED_CHAINS.includes(chainIdForName(name) as any),
        )
        .map(fieldItem),
  },

  "bridge-adapter": {
    validate(name, input) {
      const value =
        isTagged(input) && input.kind === "Text" ? input.value : input;
      if (typeof value !== "string" || !ADAPTERS[value.toLowerCase()]) {
        const known = Object.values(ADAPTERS)
          .map((a) => a.name)
          .join(", ");
        throw new ErrorException(
          `${name} must be one of ${known}, got ${value}`,
        );
      }
    },
    completions(ctx) {
      const adapters = Object.values(ADAPTERS).filter(
        (adapter) =>
          !ctx.chainId ||
          SUPPORTED_CHAINS.some((dst) =>
            adapter.supports(ctx.chainId as number, dst),
          ),
      );
      return adapters.map((a) => fieldItem(a.name));
    },
  },
};
