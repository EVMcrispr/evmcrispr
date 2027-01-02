import { bytes, defineHelper, ErrorException } from "@evmcrispr/sdk";
import { kindOf } from "@evmcrispr/sdk/onchain";
import type { Hex } from "viem";
import { stringToHex } from "viem";
import type Contracts from "..";
import { compileMappingSlot, mappingSlot } from "../utils/mappingSlot";

export default defineHelper({
  name: "slot.mapping.string",
  description:
    "Derive the storage slot of mapping[key] for a mapping with string keys declared at a base slot.",
  compileDescription:
    "The base slot must be a constant; the key may be live. Reading the slot needs an extsload-style getter.",
  returnType: "bytes32",
  args: [
    {
      name: "base",
      type: "bytes32",
      description: "Declared slot of the mapping",
    },
    {
      name: "key",
      type: "string",
      description: "Mapping key, whose characters are hashed as they are",
    },
  ],
  async run(_: Contracts, { base: { value: base }, key: { value: key } }) {
    return bytes(mappingSlot(stringToHex(String(key)), base as Hex));
  },
  compile: (ctx, node) =>
    compileMappingSlot(
      ctx,
      "slot.mapping.string",
      node.args[0],
      node.args[1],
      (key) => stringToHex(String(key)),
      (key) => {
        if (kindOf(key) !== "String")
          throw new ErrorException(
            "@slot.mapping.string! the key is not a string: use @contracts:slot.mapping!",
          );
        return key.param;
      },
    ),
});
