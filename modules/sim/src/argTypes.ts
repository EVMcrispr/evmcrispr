import type { CustomArgTypes } from "@evmcrispr/sdk";
import {
  chainArgType,
  ErrorException,
  fieldItem,
  isTagged,
} from "@evmcrispr/sdk";

export const SIMULATION_MODES = [
  "anvil",
  "hardhat",
  "tenderly",
  "tenderly-multichain",
  "ethereumjs",
  "revm",
  "rpc",
] as const;

export const types: CustomArgTypes = {
  chain: chainArgType,
  "simulation-mode": {
    validate(name, input) {
      const value =
        isTagged(input) && input.kind === "Text" ? input.value : input;
      if (
        typeof value !== "string" ||
        !SIMULATION_MODES.includes(value as any)
      ) {
        throw new ErrorException(
          `${name} must be one of ${SIMULATION_MODES.join(", ")}, got ${value}`,
        );
      }
    },
    completions() {
      return SIMULATION_MODES.map((m) => fieldItem(m));
    },
  },
};
