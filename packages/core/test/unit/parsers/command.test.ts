import { describe, it } from "bun:test";
import {
  at,
  type Case,
  runCases,
  runErrorCase,
} from "@evmcrispr/test-utils/evml";
import {
  COMMAND_PARSER_ERROR,
  commandExpressionParser,
  commandOptParser,
} from "../../../src/parsers/command";

describe("Parsers - command expression", () => {
  it("should parse a command correctly", () => {
    const cases: Case[] = [
      [
        'my-command @ipfs("upload this to ipfs") contract::getData("param1" false an-identifier @me) anotherIdentifier.open',
        {
          type: "CommandExpression",
          name: "my-command",
          args: [
            {
              type: "HelperFunctionExpression",
              name: "ipfs",
              args: [
                {
                  type: "StringLiteral",
                  value: "upload this to ipfs",
                  loc: at(1, 17, 38),
                },
              ],
              loc: at(1, 11, 39),
            },
            {
              type: "CallExpression",
              target: {
                type: "Bareword",
                value: "contract",
                loc: at(1, 40, 48),
              },
              method: "getData",
              args: [
                { type: "StringLiteral", value: "param1", loc: at(1, 58, 66) },
                { type: "BoolLiteral", value: false, loc: at(1, 67, 72) },
                {
                  type: "Bareword",
                  value: "an-identifier",
                  loc: at(1, 73, 86),
                },
                {
                  type: "HelperFunctionExpression",
                  name: "me",
                  args: [],
                  loc: at(1, 87, 90),
                },
              ],
              loc: at(1, 40, 91),
            },
            {
              type: "Bareword",
              value: "anotherIdentifier.open",
              loc: at(1, 92, 114),
            },
          ],
          opts: [],
          loc: at(1, 0, 114),
        },
      ],
      [
        "load superfluid",
        {
          type: "CommandExpression",
          name: "load",
          args: [{ type: "Bareword", value: "superfluid", loc: at(1, 5, 15) }],
          opts: [],
          loc: at(1, 0, 15),
        },
        "invalid `load` command match",
      ],
      [
        "load aragonos [connect grant>grantPerm]",
        {
          type: "CommandExpression",
          name: "load",
          args: [
            { type: "Bareword", value: "aragonos", loc: at(1, 5, 13) },
            {
              type: "ArrayExpression",
              elements: [
                { type: "Bareword", value: "connect", loc: at(1, 15, 22) },
                {
                  type: "Bareword",
                  value: "grant>grantPerm",
                  loc: at(1, 23, 38),
                },
              ],
              loc: at(1, 14, 39),
            },
          ],
          opts: [],
          loc: at(1, 0, 39),
        },
        "invalid `load` command with import list match",
      ],
      [
        `switch gnosis`,
        {
          type: "CommandExpression",
          name: "switch",
          args: [{ type: "Bareword", value: "gnosis", loc: at(1, 7, 13) }],
          opts: [],
          loc: at(1, 0, 13),
        },
        "invalid `switch` command match",
      ],
      [
        `set $new-variable 'a variable'`,
        {
          type: "CommandExpression",
          name: "set",
          args: [
            {
              type: "VariableIdentifier",
              value: "$new-variable",
              loc: at(1, 4, 17),
            },
            { type: "StringLiteral", value: "a variable", loc: at(1, 18, 30) },
          ],
          opts: [],
          loc: at(1, 0, 30),
        },
        "invalid `set` command match",
      ],
      [
        `mod:no-arg-command`,
        {
          type: "CommandExpression",
          module: "mod",
          name: "no-arg-command",
          args: [],
          opts: [],
          loc: at(1, 0, 18),
        },
        "invalid command without args match",
      ],
    ];

    runCases(cases, commandExpressionParser);
  });

  it("should parse a command with opt args correctly", async () => {
    const c: Case = [
      'example-command myArg1 125.23e18 @aHelper(contract::getSomething() false) "text" --option1 optionValue --something-else @token(DAI) --anotherOne 1e18',
      {
        type: "CommandExpression",
        name: "example-command",
        args: [
          { type: "Bareword", value: "myArg1", loc: at(1, 16, 22) },
          {
            type: "NumberLiteral",
            value: "125.23",
            power: 18,
            loc: at(1, 23, 32),
          },
          {
            type: "HelperFunctionExpression",
            name: "aHelper",
            args: [
              {
                type: "CallExpression",
                target: {
                  type: "Bareword",
                  value: "contract",
                  loc: at(1, 42, 50),
                },
                method: "getSomething",
                args: [],
                loc: at(1, 42, 66),
              },
              { type: "BoolLiteral", value: false, loc: at(1, 67, 72) },
            ],
            loc: at(1, 33, 73),
          },
          { type: "StringLiteral", value: "text", loc: at(1, 74, 80) },
        ],
        opts: [
          {
            type: "CommandOpt",
            name: "option1",
            value: {
              type: "Bareword",
              value: "optionValue",
              loc: at(1, 91, 102),
            },
            loc: at(1, 81, 102),
          },
          {
            type: "CommandOpt",
            name: "something-else",
            value: {
              type: "HelperFunctionExpression",
              name: "token",
              args: [{ type: "Bareword", value: "DAI", loc: at(1, 127, 130) }],
              loc: at(1, 120, 131),
            },
            loc: at(1, 103, 131),
          },
          {
            type: "CommandOpt",
            name: "anotherOne",
            value: {
              type: "NumberLiteral",
              value: "1",
              power: 18,
              loc: at(1, 145, 149),
            },
            loc: at(1, 132, 149),
          },
        ],
        loc: at(1, 0, 149),
      },
    ];

    runCases(c, commandExpressionParser);
  });

  it("should parse a command with in-between opt args", () => {
    const c: Case = [
      `exec 0x9C33eaCc2F50E39940D3AfaF2c7B8246B681A374 --inBetween a::getInfo() 1e18 --another-one @token.balance(GIV @me) @token(DAI "see") (
          inside-command @me --t "testing" 25e16
          another-ne token-manager:0 superfluid.open:3 --default true
        ) --lastOne false`,
      {
        type: "CommandExpression",
        name: "exec",
        args: [
          {
            type: "AddressLiteral",
            value: "0x9C33eaCc2F50E39940D3AfaF2c7B8246B681A374",
            loc: at(1, 5, 47),
          },
          { type: "NumberLiteral", value: "1", power: 18, loc: at(1, 73, 77) },
          {
            type: "HelperFunctionExpression",
            name: "token",
            args: [
              { type: "Bareword", value: "DAI", loc: at(1, 123, 126) },
              { type: "StringLiteral", value: "see", loc: at(1, 127, 132) },
            ],
            loc: at(1, 116, 133),
          },
          {
            type: "BlockExpression",
            body: [
              {
                type: "CommandExpression",
                name: "inside-command",
                args: [
                  {
                    type: "HelperFunctionExpression",
                    name: "me",
                    args: [],
                    loc: at(2, 25, 28),
                  },
                  {
                    type: "NumberLiteral",
                    value: "25",
                    power: 16,
                    loc: at(2, 43, 48),
                  },
                ],
                opts: [
                  {
                    type: "CommandOpt",
                    name: "t",
                    value: {
                      type: "StringLiteral",
                      value: "testing",
                      loc: at(2, 33, 42),
                    },
                    loc: at(2, 29, 42),
                  },
                ],
                loc: at(2, 10, 48),
              },
              {
                type: "CommandExpression",
                name: "another-ne",
                args: [
                  {
                    type: "Bareword",
                    value: "token-manager:0",
                    loc: at(3, 21, 36),
                  },
                  {
                    type: "Bareword",
                    value: "superfluid.open:3",
                    loc: at(3, 37, 54),
                  },
                ],
                opts: [
                  {
                    type: "CommandOpt",
                    name: "default",
                    value: {
                      type: "BoolLiteral",
                      value: true,
                      loc: at(3, 65, 69),
                    },
                    loc: at(3, 55, 69),
                  },
                ],
                loc: at(3, 10, 69),
              },
            ],
            loc: at(1, 134, 9, 4),
          },
        ],
        opts: [
          {
            type: "CommandOpt",
            name: "inBetween",
            value: {
              type: "CallExpression",
              target: { type: "Bareword", value: "a", loc: at(1, 60, 61) },
              method: "getInfo",
              args: [],
              loc: at(1, 60, 72),
            },
            loc: at(1, 48, 72),
          },
          {
            type: "CommandOpt",
            name: "another-one",
            value: {
              type: "HelperFunctionExpression",
              name: "token.balance",
              args: [
                { type: "Bareword", value: "GIV", loc: at(1, 107, 110) },
                {
                  type: "HelperFunctionExpression",
                  name: "me",
                  args: [],
                  loc: at(1, 111, 114),
                },
              ],
              loc: at(1, 92, 115),
            },
            loc: at(1, 78, 115),
          },
          {
            type: "CommandOpt",
            name: "lastOne",
            value: { type: "BoolLiteral", value: false, loc: at(4, 20, 25) },
            loc: at(4, 10, 25),
          },
        ],
        loc: at(1, 0, 25, 4),
      },
    ];

    runCases(c, commandExpressionParser);
  });

  it("should parse a command with trailing whitespaces", () => {
    const command = `install wrapper-hooked-token-manager 0x83E57888cd55C3ea1cfbf0114C963564d81e318d false 0`;

    const cases: Case[] = [
      [
        `${command}    `,
        {
          type: "CommandExpression",
          name: "install",
          args: [
            {
              type: "Bareword",
              value: "wrapper-hooked-token-manager",
              loc: at(1, 8, 36),
            },
            {
              type: "AddressLiteral",
              value: "0x83E57888cd55C3ea1cfbf0114C963564d81e318d",
              loc: at(1, 37, 79),
            },
            { type: "BoolLiteral", value: false, loc: at(1, 80, 85) },
            { type: "NumberLiteral", value: "0", loc: at(1, 86, 87) },
          ],
          opts: [],
          loc: at(1, 0, 87),
        },
        "invalid command match with right whitespaces",
      ],
      [
        `   ${command}`,
        {
          type: "CommandExpression",
          name: "install",
          args: [
            {
              type: "Bareword",
              value: "wrapper-hooked-token-manager",
              loc: at(1, 11, 39),
            },
            {
              type: "AddressLiteral",
              value: "0x83E57888cd55C3ea1cfbf0114C963564d81e318d",
              loc: at(1, 40, 82),
            },
            { type: "BoolLiteral", value: false, loc: at(1, 83, 88) },
            { type: "NumberLiteral", value: "0", loc: at(1, 89, 90) },
          ],
          opts: [],
          loc: at(1, 3, 90),
        },
        "invalid command match with left whitespaces",
      ],
      [
        `${command.slice(0, 7)}       ${command.slice(7, command.length)}`,
        {
          type: "CommandExpression",
          name: "install",
          args: [
            {
              type: "Bareword",
              value: "wrapper-hooked-token-manager",
              loc: at(1, 15, 43),
            },
            {
              type: "AddressLiteral",
              value: "0x83E57888cd55C3ea1cfbf0114C963564d81e318d",
              loc: at(1, 44, 86),
            },
            { type: "BoolLiteral", value: false, loc: at(1, 87, 92) },
            { type: "NumberLiteral", value: "0", loc: at(1, 93, 94) },
          ],
          opts: [],
          loc: at(1, 0, 94),
        },
        "invalid command match with in-between whitespaces",
      ],
    ];

    runCases(cases, commandExpressionParser);
  });

  it("should parse commands followed by block expressions", () => {
    const c: Case = [
      `forward token-manager voting agent (     
          set $agent $finance::vault()
          forward wrappable-token-manager.open disputable-voting.open agent (
            sf:batchcall (
              flow create @token(fDAIx) $agent 1e18mo     
            )     
          )
        )`,
      {
        type: "CommandExpression",
        name: "forward",
        args: [
          { type: "Bareword", value: "token-manager", loc: at(1, 8, 21) },
          { type: "Bareword", value: "voting", loc: at(1, 22, 28) },
          { type: "Bareword", value: "agent", loc: at(1, 29, 34) },
          {
            type: "BlockExpression",
            body: [
              {
                type: "CommandExpression",
                name: "set",
                args: [
                  {
                    type: "VariableIdentifier",
                    value: "$agent",
                    loc: at(2, 14, 20),
                  },
                  {
                    type: "CallExpression",
                    target: {
                      type: "VariableIdentifier",
                      value: "$finance",
                      loc: at(2, 21, 29),
                    },
                    method: "vault",
                    args: [],
                    loc: at(2, 21, 38),
                  },
                ],
                opts: [],
                loc: at(2, 10, 38),
              },
              {
                type: "CommandExpression",
                name: "forward",
                args: [
                  {
                    type: "Bareword",
                    value: "wrappable-token-manager.open",
                    loc: at(3, 18, 46),
                  },
                  {
                    type: "Bareword",
                    value: "disputable-voting.open",
                    loc: at(3, 47, 69),
                  },
                  { type: "Bareword", value: "agent", loc: at(3, 70, 75) },
                  {
                    type: "BlockExpression",
                    body: [
                      {
                        type: "CommandExpression",
                        module: "sf",
                        name: "batchcall",
                        args: [
                          {
                            type: "BlockExpression",
                            body: [
                              {
                                type: "CommandExpression",
                                name: "flow",
                                args: [
                                  {
                                    type: "Bareword",
                                    value: "create",
                                    loc: at(5, 19, 25),
                                  },
                                  {
                                    type: "HelperFunctionExpression",
                                    name: "token",
                                    args: [
                                      {
                                        type: "Bareword",
                                        value: "fDAIx",
                                        loc: at(5, 33, 38),
                                      },
                                    ],
                                    loc: at(5, 26, 39),
                                  },
                                  {
                                    type: "VariableIdentifier",
                                    value: "$agent",
                                    loc: at(5, 40, 46),
                                  },
                                  {
                                    type: "NumberLiteral",
                                    value: "1",
                                    power: 18,
                                    timeUnit: "mo",
                                    loc: at(5, 47, 53),
                                  },
                                ],
                                opts: [],
                                loc: at(5, 14, 53),
                              },
                            ],
                            loc: at(4, 25, 13, 6),
                          },
                        ],
                        opts: [],
                        loc: at(4, 12, 13, 6),
                      },
                    ],
                    loc: at(3, 76, 11, 7),
                  },
                ],
                opts: [],
                loc: at(3, 10, 11, 7),
              },
            ],
            loc: at(1, 35, 9, 8),
          },
        ],
        opts: [],
        loc: at(1, 0, 9, 8),
      },
    ];

    runCases(c, commandExpressionParser);
  });

  it("should fail when parsing an invalid module name", () => {
    runErrorCase(commandExpressionParser, "asda2345:asd", COMMAND_PARSER_ERROR);
  });

  it("should fail when parsing an incomplete command name", () => {
    runErrorCase(
      commandExpressionParser,
      "my-command:",
      COMMAND_PARSER_ERROR,
      'Expected a command name like "set" or "aragonos:connect" (letters and dashes, with an optional trailing !)',
    );
  });

  it("should fail when parsing an invalid command name", () => {
    runErrorCase(
      commandExpressionParser,
      "my-command:wer234",
      COMMAND_PARSER_ERROR,
      'Expected a command name like "set" or "aragonos:connect" (letters and dashes, with an optional trailing !)',
    );
  });

  it("should fail when parsing an invalid opt name", () => {
    runErrorCase(
      commandOptParser,
      "--asd$ asd",
      COMMAND_PARSER_ERROR,
      'Expected an option name after "--" (e.g. --gas-limit 2e6)',
    );
  });
});
