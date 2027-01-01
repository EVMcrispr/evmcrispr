import {
  bytes,
  defineHelper,
  ErrorException,
  bytes as evmlBytes,
  isHexString,
} from "@evmcrispr/sdk";
import type { Scalar } from "@evmcrispr/sdk/onchain";
import {
  compileOperand,
  constBigInt,
  isRuntimeValue,
  kindOf,
  liveRead,
  materializeWord,
  rawParam,
  toWord,
  wordOpParam,
} from "@evmcrispr/sdk/onchain";
import { toHex } from "viem";
import type Lang from "..";

const UINT256_MAX = 2n ** 256n - 1n;

export default defineHelper({
  name: "bytes.not",
  description: "Bitwise NOT of a bytes value (256-bit complement).",
  returnType: "bytes",
  args: [{ name: "value", type: "bytes", description: "Input value" }],
  async run(_: Lang, { value: { value } }) {
    if (typeof value !== "string" || !isHexString(value)) {
      throw new ErrorException("@bytes.not expects a hex bytes value");
    }
    return evmlBytes(toHex(UINT256_MAX ^ BigInt(value)));
  },
  compile: async (ctx, node): Promise<Scalar> => {
    const o = await compileOperand(ctx, node.args[0]);
    if (
      isRuntimeValue(o) &&
      (kindOf(o) === "String" || kindOf(o) === "Bytes")
    ) {
      throw new ErrorException(
        "@bytes.not! complements a single word — a dynamic bytes value has no fixed width to complement",
      );
    }
    if (!["Bytes32", "Bytes", "Address"].includes(kindOf(o)))
      throw new ErrorException("@bytes.not! expects a hex bytes value");
    // There is no NOT opcode in the operator set, and none is needed:
    // complementing is xor against the all-ones word.
    const all = rawParam(toWord(UINT256_MAX));
    if (!isRuntimeValue(o)) {
      return bytes(toHex(UINT256_MAX ^ constBigInt(o), { size: 32 }));
    }
    return liveRead(
      wordOpParam(ctx, "bitXor", false, materializeWord(ctx, o), all),
      "bytes32",
    );
  },
});
