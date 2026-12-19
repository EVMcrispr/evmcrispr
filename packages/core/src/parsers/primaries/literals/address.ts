import { NodeType } from "@evmcrispr/sdk";
import type {
  AddressLiteralNode,
  EnclosingNodeParser,
} from "@evmcrispr/sdk/host";
import { buildParserError, regex } from "@evmcrispr/sdk/host";
import { sequenceOf } from "arcsecond";
import {
  createNodeLocation,
  enclosingLookaheadParser,
  locate,
} from "../../utils";

export const ADDRESS_PARSER_ERROR = "AddressParserError";

export const addressParser: EnclosingNodeParser<AddressLiteralNode> = (
  enclosingParsers = [],
) =>
  locate<AddressLiteralNode>(
    sequenceOf([
      regex(/^0x[a-fA-F0-9]{40}/),
      enclosingLookaheadParser(enclosingParsers),
    ]).errorMap((err) =>
      buildParserError(
        err,
        ADDRESS_PARSER_ERROR,
        'Expected an address: "0x" followed by 40 hex characters',
      ),
    ),
    ({ data, index, result: [initialContext, [value]] }) => ({
      type: NodeType.AddressLiteral,
      value: value as AddressLiteralNode["value"],
      loc: createNodeLocation(initialContext, {
        line: data.line,
        index,
        offset: data.offset,
      }),
    }),
  );
