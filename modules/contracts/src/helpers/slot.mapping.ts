import {
  coerceArgType,
  defineHelper,
  ErrorException,
  isHexString,
  Num,
} from "@evmcrispr/sdk";
import { wordPartParam } from "@evmcrispr/sdk/onchain";
import type { Hex } from "viem";
import { pad, toHex } from "viem";
import type Contracts from "..";
import { compileMappingSlot, mappingSlot } from "../utils/mappingSlot";

/** Encode a mapping key the way Solidity's storage layout does: value types
 *  are left-padded to 32 bytes. A string has a helper of its own. */
function encodeKey(key: unknown): Hex {
  if (key instanceof Num) {
    if (!key.isInteger()) throw new ErrorException("key must be an integer");
    return coerceArgType(key, "bytes32") as Hex;
  }
  if (typeof key === "bigint") return coerceArgType(key, "bytes32") as Hex;
  if (typeof key === "boolean") {
    return toHex(key ? 1n : 0n, { size: 32 });
  }
  if (typeof key === "string" && isHexString(key)) {
    // Hex up to 32 bytes is a value-type key (address, bytes32, uintN);
    // longer hex is a bytes-type key and hashes raw. A shorter bytes key
    // cannot be told from a number, and is padded like one.
    return key.length > 66 ? (key as Hex) : pad(key as Hex, { size: 32 });
  }
  if (typeof key === "string")
    throw new ErrorException(
      "the key is a string: use @contracts:slot.mapping.string",
    );
  throw new ErrorException("Cannot encode mapping key");
}

export default defineHelper<Contracts>({
  name: "slot.mapping",
  description:
    "Derive the storage slot of mapping[key] for a mapping declared at a base slot: keccak256(h(key) . base).",
  compileDescription:
    "The base slot must be a constant; the key may be a live word. Reading the slot needs an extsload-style getter.",
  returnType: "bytes32",
  args: [
    {
      name: "base",
      type: "bytes32",
      description: "Declared slot of the mapping",
    },
    {
      name: "key",
      type: "any",
      description: "Mapping key, of any type but string",
    },
  ],
  async run(_, { base, key }) {
    return mappingSlot(encodeKey(key), base as Hex);
  },
  // A live word key is ABI left-padded like encodeKey pads value types
  // (two's-complement words match asUintN). A live string or bytes key is
  // refused: off-chain its type is not known, and one that reads as short
  // hex would be padded there and hashed as it is here.
  compile: (ctx, node) =>
    compileMappingSlot(
      ctx,
      "slot.mapping",
      node.args[0],
      node.args[1],
      encodeKey,
      (key) => {
        if (key.cat === "String")
          throw new ErrorException(
            "@slot.mapping! the key is a string: use @contracts:slot.mapping.string!",
          );
        if (key.cat === "Bytes")
          throw new ErrorException(
            "@slot.mapping! cannot take a live key of type bytes",
          );
        return { param: wordPartParam(ctx, key.param), size: 32 };
      },
    ),
});
