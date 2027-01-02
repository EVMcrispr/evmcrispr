import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import { liveArray } from "@evmcrispr/sdk/onchain";
import {
  arrayValuesParam,
  canonicalArgSpec,
  collectionReadParam,
  compileCollectionCallback,
  formatParamType,
  mapWordsParam,
  packedArrayOperand,
  typedArrayArg,
} from "@evmcrispr/sdk/onchain/compiler";
import type Lang from "..";
import { wordCallbackTemplate } from "../utils/wordCallback";

export default defineHelper({
  name: "map",
  description: "Transform each element of an array by applying a helper.",
  compileDescription:
    "Uses named callbacks that compose helpers and ABI calls, preserving argument and result types, including multiword values.",
  returnType: "array",
  args: [
    {
      name: "arr",
      type: "array",
      description: "Source array",
    },
    {
      name: "fn",
      type: "helper",
      description: "Transform helper applied to each element",
    },
  ],
  async run(_: Lang, { arr, fn }) {
    const results = [];
    for (const item of arr) {
      results.push(await fn(item));
    }
    return results;
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@map! expects (call transform), e.g. @map!($vault::!{caps()(uint256[])} @dbl!) with def @dbl! [x!: number] number @calc!($x! * 2)",
      );
    }
    const array = await typedArrayArg(ctx, node.args[0], "map!");
    const { callbackSpec, output, operand } = await compileCollectionCallback(
      ctx,
      node.args[1],
      [array.element],
      { wordTemplate: !!array.words },
    );
    const tpl = array.words
      ? wordCallbackTemplate(ctx, operand, [array.element], output)
      : undefined;
    if (!tpl) {
      const values = arrayValuesParam(ctx, array);
      const result = collectionReadParam(ctx, "mapValues", [
        { kind: "value", value: formatParamType(array.element) },
        { kind: "value", value: formatParamType(output) },
        canonicalArgSpec(ctx, { type: "bytes[]" }, values),
        callbackSpec,
      ]);
      return packedArrayOperand(ctx, result, output, { validated: true });
    }
    return liveArray(
      mapWordsParam(
        ctx,
        array.words!,
        tpl.target,
        tpl.template,
        tpl.elemOffsets,
      ),
      {
        element: output,
        transport: "words",
      },
      {
        mapOf: {
          words: array.words!,
          target: tpl.target,
          template: tpl.template,
          elemOffsets: tpl.elemOffsets,
        },
      },
    );
  },
});
