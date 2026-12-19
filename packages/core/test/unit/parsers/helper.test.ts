import { describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import {
  at,
  runCases,
  runErrorCase,
  runParser,
} from "@evmcrispr/test-utils/evml";
import {
  HELPER_PARSER_ERROR,
  helperFunctionParser,
} from "../../../src/parsers/helper";

export const helperParserDescribe = () =>
  describe("Parsers - helper function", () => {
    it("should parse helpers correctly", () => {
      const cases: [string, any, string?][] = [
        [
          '@helperFunction(anotherToken::symbol() "this is a string param" 10e18)',
          {
            type: "HelperFunctionExpression",
            name: "helperFunction",
            args: [
              {
                type: "CallExpression",
                target: {
                  type: "Bareword",
                  value: "anotherToken",
                  loc: at(1, 16, 28),
                },
                method: "symbol",
                args: [],
                loc: at(1, 16, 38),
              },
              {
                type: "StringLiteral",
                value: "this is a string param",
                loc: at(1, 39, 63),
              },
              {
                type: "NumberLiteral",
                value: "10",
                power: 18,
                loc: at(1, 64, 69),
              },
            ],
            loc: at(1, 0, 70),
          },
          "invalid helper with call expression match",
        ],
        [
          `@token(WETH)`,
          {
            type: "HelperFunctionExpression",
            name: "token",
            args: [{ type: "Bareword", value: "WETH", loc: at(1, 7, 11) }],
            loc: at(1, 0, 12),
          },
          "invalid helper match",
        ],
        [
          `@now`,
          {
            type: "HelperFunctionExpression",
            name: "now",
            args: [],
            loc: at(1, 0, 4),
          },
          "invalid helper without args match",
        ],
        [
          `@token('DAI' @calc(34 @innerHelper(true)))`,
          {
            type: "HelperFunctionExpression",
            name: "token",
            args: [
              { type: "StringLiteral", value: "DAI", loc: at(1, 7, 12) },
              {
                type: "HelperFunctionExpression",
                name: "calc",
                args: [
                  { type: "NumberLiteral", value: "34", loc: at(1, 19, 21) },
                  {
                    type: "HelperFunctionExpression",
                    name: "innerHelper",
                    args: [
                      { type: "BoolLiteral", value: true, loc: at(1, 35, 39) },
                    ],
                    loc: at(1, 22, 40),
                  },
                ],
                loc: at(1, 13, 41),
              },
            ],
            loc: at(1, 0, 42),
          },
          "invalid nested helper match",
        ],
      ];

      runCases(cases, helperFunctionParser);
    });

    it("should fail when parsing a helper with an invalid name", () => {
      runErrorCase(
        helperFunctionParser,
        "@asd&$6",
        HELPER_PARSER_ERROR,
        'Expected a helper name after "@" (e.g. @token(DAI) or @me)',
      );
    });

    it("should fail when parsing a helper without a closing parenthesis", () => {
      runErrorCase(
        helperFunctionParser,
        "@helper(asda 1e18",
        HELPER_PARSER_ERROR,
      );
    });

    it("should fail when parsing a helper with empty arguments", () => {
      runErrorCase(
        helperFunctionParser,
        "@helper(arg1 1e18 )",
        HELPER_PARSER_ERROR,
      );
    });
  });

describe("Parsers - helper function (bang suffix)", () => {
  it("parses a bang-suffixed helper name", () => {
    const result = runParser(helperFunctionParser, "@balance!(WETH @me)");
    expect(result).to.deep.include({
      type: "HelperFunctionExpression",
      name: "balance!",
    });
    expect(result.args).to.have.lengthOf(2);
  });

  it("parses a bang-suffixed helper without arguments", () => {
    const result = runParser(helperFunctionParser, "@timestamp!");
    expect(result).to.deep.include({
      type: "HelperFunctionExpression",
      name: "timestamp!",
    });
    expect(result.args).to.have.lengthOf(0);
  });

  it("parses a module-qualified bang-suffixed helper", () => {
    const result = runParser(
      helperFunctionParser,
      "@assertions:balance!(ETH @me)",
    );
    expect(result).to.deep.include({ module: "assertions", name: "balance!" });
  });

  it("fails when the bang is not in trailing position", () => {
    runErrorCase(helperFunctionParser, "@bal!ance(1)", HELPER_PARSER_ERROR);
  });
});

describe("Parsers - helper function (module namespace)", () => {
  it("parses a module-qualified helper", () => {
    const result = runParser(helperFunctionParser, "@ens:addr(vitalik.eth)");
    expect(result).to.deep.include({
      type: "HelperFunctionExpression",
      module: "ens",
      name: "addr",
    });
    expect(result.args).to.have.lengthOf(1);
  });

  it("parses dotted local names under a namespace", () => {
    const result = runParser(helperFunctionParser, "@ens:fuses.decode(5)");
    expect(result).to.deep.include({ module: "ens", name: "fuses.decode" });
  });

  it("parses dashed module names", () => {
    const result = runParser(
      helperFunctionParser,
      "@access-control:hasRole(0x01)",
    );
    expect(result).to.deep.include({
      module: "access-control",
      name: "hasRole",
    });
  });

  it("keeps unqualified dotted names module-free", () => {
    const result = runParser(helperFunctionParser, "@token.amount(DAI 1)");
    expect(result.module).to.equal(undefined);
    expect(result.name).to.equal("token.amount");
  });

  it("parses an import rename suffix", () => {
    const result = runParser(helperFunctionParser, "@rentPrice>@price");
    expect(result).to.deep.include({ name: "rentPrice", rename: "price" });
    expect(result.args).to.have.lengthOf(0);
  });

  it("fails on a rename without the @ prefix", () => {
    runErrorCase(helperFunctionParser, "@addr>myAddr", HELPER_PARSER_ERROR);
  });
});

describe("Parsers - helper function (multiline)", () => {
  it("should parse a helper whose args span multiple lines", () => {
    const script = `@helper(
  arg1
  "two
  lines"
  42
)`;
    const result = runParser(helperFunctionParser, script);
    expect(result).to.deep.include({
      type: "HelperFunctionExpression",
      name: "helper",
    });
    expect(result.args).to.have.lengthOf(3);
    expect(result.args[0]).to.deep.include({ type: "Bareword", value: "arg1" });
    expect(result.args[0].loc).to.eql(at(2, 2, 6));
    expect(result.args[1]).to.deep.include({
      type: "StringLiteral",
      value: "two\n  lines",
    });
    expect(result.args[1].loc).to.eql(at(3, 2, 8, 4));
    expect(result.args[2]).to.deep.include({
      type: "NumberLiteral",
      value: "42",
    });
    expect(result.args[2].loc).to.eql(at(5, 2, 4));
    expect(result.loc).to.eql(at(1, 0, 1, 6));
  });

  it("should parse a helper with newlines around the parens", () => {
    const result = runParser(helperFunctionParser, `@h(\n  arg1\n  arg2\n)`);
    expect(result.name).to.equal("h");
    expect(result.args.map((a: any) => a.value)).to.eql(["arg1", "arg2"]);
  });
});

describe("Parsers - helper function (bang rename)", () => {
  it("parses an import rename with trailing bangs", () => {
    const result = runParser(helperFunctionParser, "@min!>@smallest!");
    expect(result).to.deep.include({ name: "min!", rename: "smallest!" });
    expect(result.args).to.have.lengthOf(0);
  });
});
