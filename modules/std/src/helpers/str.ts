import {
  defineHelper,
  ErrorInvalid,
  text as evmlText,
  fieldItem,
  isHexString,
  isString,
} from "@evmcrispr/sdk";
import { fromHex } from "viem";
import type Std from "..";

export default defineHelper({
  name: "str",
  inTitles: true,
  description:
    "Convert a value to its string representation, or decode hex bytes as UTF-8.",
  returnType: "string",
  args: [
    { name: "value", type: "any", description: "Input value" },
    {
      name: "encoding",
      type: "string",
      optional: true,
      description: "`utf8` to decode hex bytes as a UTF-8 string",
    },
  ],
  completions: { encoding: () => ["utf8"].map(fieldItem) },
  async run(_: Std, { value, encoding: encodingArg }) {
    const encoding = encodingArg?.value;

    const text = String(value);
    if (encoding === "utf8") {
      if (!isString(value) || !isHexString(text) || text.length % 2 !== 0)
        throw new ErrorInvalid(
          "@str with utf8 expects whole hex bytes starting with 0x",
        );
      return evmlText(fromHex(text as `0x${string}`, "string"));
    }
    return evmlText(text);
  },
});
