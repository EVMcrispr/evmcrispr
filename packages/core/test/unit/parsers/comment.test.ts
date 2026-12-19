import { describe, expect, it } from "bun:test";
import { at, type Case, runCases } from "@evmcrispr/test-utils/evml";
import { parseScript, scriptParser } from "../../../src";

describe("Parsers - comment", () => {
  it("should parse a comment correctly", () => {
    const c: Case = [
      `
        # a comment here
        load aragonos [connect]

        # another one here
        set $var1 1e18

        # one at the end
      `,
      {
        type: "Program",
        body: [
          {
            type: "CommandExpression",
            name: "load",
            args: [
              { type: "Bareword", value: "aragonos", loc: at(3, 13, 21) },
              {
                type: "ArrayExpression",
                elements: [
                  { type: "Bareword", value: "connect", loc: at(3, 23, 30) },
                ],
                loc: at(3, 22, 31),
              },
            ],
            opts: [],
            loc: at(3, 8, 31),
          },
          {
            type: "CommandExpression",
            name: "set",
            args: [
              {
                type: "VariableIdentifier",
                value: "$var1",
                loc: at(6, 12, 17),
              },
              {
                type: "NumberLiteral",
                value: "1",
                power: 18,
                loc: at(6, 18, 22),
              },
            ],
            opts: [],
            loc: at(6, 8, 22),
          },
        ],
      },
    ];

    runCases(c, scriptParser);
  });

  it("should parse an inline comment", () => {
    const c: Case = [
      `
          load aragonos [connect] # this is an inline comment
          set $var1 1e18 # another one
        `,
      {
        type: "Program",
        body: [
          {
            type: "CommandExpression",
            name: "load",
            args: [
              { type: "Bareword", value: "aragonos", loc: at(2, 15, 23) },
              {
                type: "ArrayExpression",
                elements: [
                  { type: "Bareword", value: "connect", loc: at(2, 25, 32) },
                ],
                loc: at(2, 24, 33),
              },
            ],
            opts: [],
            loc: at(2, 10, 33),
          },
          {
            type: "CommandExpression",
            name: "set",
            args: [
              {
                type: "VariableIdentifier",
                value: "$var1",
                loc: at(3, 14, 19),
              },
              {
                type: "NumberLiteral",
                value: "1",
                power: 18,
                loc: at(3, 20, 24),
              },
            ],
            opts: [],
            loc: at(3, 10, 24),
          },
        ],
      },
    ];

    runCases(c, scriptParser);
  });

  it("should parse a comment without space after #", () => {
    const c: Case = [
      `
        #no space here
        set $var1 1e18
      `,
      {
        type: "Program",
        body: [
          {
            type: "CommandExpression",
            name: "set",
            args: [
              {
                type: "VariableIdentifier",
                value: "$var1",
                loc: at(3, 12, 17),
              },
              {
                type: "NumberLiteral",
                value: "1",
                power: 18,
                loc: at(3, 18, 22),
              },
            ],
            opts: [],
            loc: at(3, 8, 22),
          },
        ],
      },
    ];

    runCases(c, scriptParser);
  });

  it("should parse a standalone # (end of line) as a comment", () => {
    const c: Case = [
      `
        #
        set $var1 1e18
      `,
      {
        type: "Program",
        body: [
          {
            type: "CommandExpression",
            name: "set",
            args: [
              {
                type: "VariableIdentifier",
                value: "$var1",
                loc: at(3, 12, 17),
              },
              {
                type: "NumberLiteral",
                value: "1",
                power: 18,
                loc: at(3, 18, 22),
              },
            ],
            opts: [],
            loc: at(3, 8, 22),
          },
        ],
      },
    ];

    runCases(c, scriptParser);
  });
  it("a comment after an assert changes nothing of what is parsed, at the top level or in a block", () => {
    const plain = [
      "assert @token:allowance!($weth $me $to) == 5",
      "batch (",
      "  assert @balance!(ETH $me) >= 5",
      ")",
    ];
    const commented = [
      `${plain[0]}  # base units of $weth`,
      plain[1],
      `${plain[2]}  # base units of ETH`,
      plain[3],
    ];
    const a = parseScript(plain.join("\n"));
    const b = parseScript(commented.join("\n"));
    expect(b.errors).toEqual([]);
    expect(JSON.stringify(b.ast.body)).toBe(JSON.stringify(a.ast.body));
  });
});
