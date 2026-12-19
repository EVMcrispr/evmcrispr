import type {
  EnclosingNodeParser,
  PrimaryExpressionNode,
} from "@evmcrispr/sdk/host";
import { choice, recursiveParser } from "arcsecond";

import {
  addressParser,
  booleanParser,
  heredocParser,
  hexadecimalParser,
  numberParser,
  stringParser,
} from "./literals";

export const primaryParser: EnclosingNodeParser<PrimaryExpressionNode> = (
  enclosingParsers = [],
) =>
  recursiveParser(() =>
    choice([
      addressParser(enclosingParsers),
      hexadecimalParser(enclosingParsers),
      booleanParser(enclosingParsers),
      numberParser(enclosingParsers),
      stringParser(enclosingParsers),
      heredocParser(enclosingParsers),
    ]),
  );

export * from "./identifiers";

export * from "./literals";
