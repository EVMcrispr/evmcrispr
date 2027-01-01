import {
  bytes,
  defineHelper,
  ErrorException,
  ErrorInvalid,
  fieldItem,
  isHexString,
  isString,
} from "@evmcrispr/sdk";
import {
  concatParam,
  hashParamOf,
  isLiveArg,
  wordPartParam,
} from "@evmcrispr/sdk/onchain";
import {
  abiTypeOfCategory,
  compileTypedOperand,
  sha256Param,
  wordPreimageHint,
} from "@evmcrispr/sdk/onchain/compiler";
import { type Hex, keccak256, sha256, toHex } from "viem";
import type Std from "..";
import { packedWidth } from "../utils/abiParts";

const algorithms = { keccak256, sha256 };

function algorithmOf(name: unknown = "keccak256") {
  if (name === "keccak256" || name === "sha256") return name;
  throw new ErrorInvalid(
    `unknown hash algorithm "${name}"; expected keccak256 or sha256`,
  );
}

// Plain values carry the kind when their spelling would be ambiguous.
// Folded operands already have a category, even for hex-looking text.
function digest(
  value: unknown,
  algorithm: keyof typeof algorithms,
  bytes = isHexString(value),
): Hex {
  if (!isString(value))
    throw new ErrorInvalid(
      "@hash needs text or bytes. Choose an explicit encoding with @str, @abi.encode or @abi.encodePacked",
    );
  const input = String(value);
  if (bytes && input.length % 2 !== 0)
    throw new ErrorInvalid("@hash expects whole bytes");
  return algorithms[algorithm](bytes ? (input as Hex) : toHex(input));
}

export default defineHelper({
  name: "hash",
  inTitles: true,
  description:
    "Hash UTF-8 text or raw bytes with keccak256 (default) or sha256. An address contributes its 20 bytes.",
  compileDescription:
    "The ABI type determines the input. Strings and bytes use their payload, addresses and bytesN use their exact width. Encode numbers explicitly.",
  returnType: "bytes32",
  args: [
    {
      name: "text",
      type: ["string", "bytes"],
      description: "Text, bytes or an address to hash",
    },
    {
      name: "algorithm",
      type: "string",
      optional: true,
      description: "`keccak256` (default) or `sha256`",
    },
  ],
  completions: {
    algorithm: () => Object.keys(algorithms).map(fieldItem),
  },
  async run(_: Std, { text, algorithm: algorithmArg }) {
    const algorithm = algorithmArg?.value;

    return bytes(digest(text, algorithmOf(algorithm)));
  },
  compile: async (ctx, node) => {
    const [input, name] = node.args;
    if (!input || node.args.length > 2)
      throw new ErrorException(
        "@hash! expects a value and an optional algorithm",
      );
    if (isLiveArg(ctx, name))
      throw new ErrorException("@hash! requires a constant algorithm");
    const algorithm = algorithmOf(
      name && (await ctx.interpreters.interpretNode(name)),
    );
    const o = await compileTypedOperand(ctx, input);
    if (o.kind === "const")
      return {
        kind: "const",
        cat: "Bytes32",
        value: digest(o.value, algorithm, o.cat !== "String"),
      };

    const type = o.abiType?.type ?? abiTypeOfCategory(o.cat);
    let param = o.param;
    if (type === "address" || /^bytes\d+$/.test(type)) {
      // Remove ABI padding on the correct side before hashing.
      const { start, len } = packedWidth(type)!;
      param = concatParam(ctx, [
        { param: wordPartParam(ctx, param, start, len), size: Number(len) },
      ]);
    } else if (o.collection || (type !== "string" && type !== "bytes")) {
      const wrap = (call: string) =>
        `@hash!(${call}${algorithm === "sha256" ? " sha256" : ""})`;
      const actual = o.collection ? `${o.collection.element.type}[]` : type;
      throw new ErrorException(
        `@hash! needs a string or bytes value, got ${actual}. ${wordPreimageHint(actual, wrap)}`,
      );
    }
    return {
      kind: "call",
      param:
        algorithm === "sha256"
          ? sha256Param(ctx, param)
          : hashParamOf(ctx, param),
      cat: "Bytes32",
      abiType: { type: "bytes32" },
    };
  },
});
