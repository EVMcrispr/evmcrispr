import { describe, it } from "bun:test";
import type { ArrayExpressionNode } from "@evmcrispr/sdk";
import type { NodeParserState } from "@evmcrispr/sdk/host";
import { expect } from "@evmcrispr/test-utils";
import { at, type Case, runCases } from "@evmcrispr/test-utils/evml";
import type { Err } from "arcsecond";
import { withData } from "arcsecond";
import { arrayExpressionParser } from "../../../src/parsers/array";
import { createParserState } from "../../../src/parsers/utils";

describe("Parsers - array", () => {
  it("should parse an array correctly", () => {
    const cases: Case[] = [
      [
        '[    1 "a text string"    3    ]',
        {
          type: "ArrayExpression",
          elements: [
            { type: "NumberLiteral", value: "1", loc: at(1, 5, 6) },
            {
              type: "StringLiteral",
              value: "a text string",
              loc: at(1, 7, 22),
            },
            { type: "NumberLiteral", value: "3", loc: at(1, 26, 27) },
          ],
          loc: at(1, 0, 32),
        },
        "Invalid array match",
      ],
      [
        '[145e18y @token(DAI) false ["a string" anIdentifier [1 2 [aDeepDeepIdentifier.open]] $variable] $fDAIx::host()]',
        {
          type: "ArrayExpression",
          elements: [
            {
              type: "NumberLiteral",
              value: "145",
              power: 18,
              timeUnit: "y",
              loc: at(1, 1, 8),
            },
            {
              type: "HelperFunctionExpression",
              name: "token",
              args: [{ type: "Bareword", value: "DAI", loc: at(1, 16, 19) }],
              loc: at(1, 9, 20),
            },
            { type: "BoolLiteral", value: false, loc: at(1, 21, 26) },
            {
              type: "ArrayExpression",
              elements: [
                {
                  type: "StringLiteral",
                  value: "a string",
                  loc: at(1, 28, 38),
                },
                { type: "Bareword", value: "anIdentifier", loc: at(1, 39, 51) },
                {
                  type: "ArrayExpression",
                  elements: [
                    { type: "NumberLiteral", value: "1", loc: at(1, 53, 54) },
                    { type: "NumberLiteral", value: "2", loc: at(1, 55, 56) },
                    {
                      type: "ArrayExpression",
                      elements: [
                        {
                          type: "Bareword",
                          value: "aDeepDeepIdentifier.open",
                          loc: at(1, 58, 82),
                        },
                      ],
                      loc: at(1, 57, 83),
                    },
                  ],
                  loc: at(1, 52, 84),
                },
                {
                  type: "VariableIdentifier",
                  value: "$variable",
                  loc: at(1, 85, 94),
                },
              ],
              loc: at(1, 27, 95),
            },
            {
              type: "CallExpression",
              target: {
                type: "VariableIdentifier",
                value: "$fDAIx",
                loc: at(1, 96, 102),
              },
              method: "host",
              args: [],
              loc: at(1, 96, 110),
            },
          ],
          loc: at(1, 0, 111),
        },
        "Invalid nested array match",
      ],
    ];

    runCases(cases, arrayExpressionParser);
  });

  it("should fail when parsing an array without closing bracket", () => {
    const res = withData<ArrayExpressionNode, string, NodeParserState>(
      arrayExpressionParser,
    )(createParserState()).run('[12e14w "asdas"');

    expect(res.isError).to.be.true;
    expect((res as Err<string, any>).error).to.equals(
      `ArrayParserError(1:15): Expected "]" to close the array, got end of input.`,
    );
  });

  it("should parse an array whose elements span multiple lines", () => {
    const cases: Case[] = [
      [
        `[\n  1\n  2\n  3\n]`,
        {
          type: "ArrayExpression",
          elements: [
            { type: "NumberLiteral", value: "1", loc: at(2, 2, 3) },
            { type: "NumberLiteral", value: "2", loc: at(3, 2, 3) },
            { type: "NumberLiteral", value: "3", loc: at(4, 2, 3) },
          ],
          loc: at(1, 0, 1, 5),
        },
        "Invalid multiline array match",
      ],
    ];

    runCases(cases, arrayExpressionParser);
  });
});
