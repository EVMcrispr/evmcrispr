import type { CustomArgTypes } from "@evmcrispr/sdk";
import { chainArgType, fieldItem } from "@evmcrispr/sdk";
import { fuseNames, parseFuse } from "./fuses";

export const types: CustomArgTypes = {
  fuse: {
    validate(_, value) {
      parseFuse(String(value));
    },
    completions() {
      return fuseNames().map(fieldItem);
    },
  },
  chain: chainArgType,
};
