import type { CustomArgTypes } from "@evmcrispr/sdk";
import {
  chainArgType,
  ErrorException,
  fieldItem,
  isTagged,
} from "@evmcrispr/sdk";
import { isKnownSet, KNOWN_SET_DESCRIPTIONS, KNOWN_SETS } from "./known";

export const types: CustomArgTypes = {
  chain: chainArgType,
  "known-contracts": {
    validate(name, input) {
      const value =
        isTagged(input) && input.kind === "Text" ? input.value : input;
      if (typeof value !== "string" || !isKnownSet(value))
        throw new ErrorException(
          `${name} must be one of ${KNOWN_SETS.join(", ")}, got ${value}`,
        );
    },
    completions() {
      return KNOWN_SETS.map((set) => ({
        ...fieldItem(set),
        documentation: KNOWN_SET_DESCRIPTIONS[set],
      }));
    },
  },
};
