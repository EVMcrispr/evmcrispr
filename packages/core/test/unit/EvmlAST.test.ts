import { beforeEach, describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import { at } from "@evmcrispr/test-utils/evml";
import { DAO, DAO2, DAO3 } from "../../../../modules/aragonos/test/fixtures";
import type { EvmlAST } from "../../src/EvmlAST";
import { parseScript } from "../../src/parsers/script";

describe("EvmlAST", () => {
  const script = `
    load aragonos
    load giveth

    aragonos:connect ${DAO.kernel} (
      set $dao1Variable agent
      connect ${DAO2.kernel} (
        set $dao2Variable vault
        install vault:new
      )
    )

    aragonos:connect ${DAO3} (
      revoke voting token-manager MINT_ROLE
    )

    set $globalScopeVariable "test"
  `;
  let ast: EvmlAST;

  beforeEach(() => {
    ast = parseScript(script).ast;
  });

  describe("when fetching a command at a specific line", () => {
    it("should fetch it correctly", () => {
      expect(ast.getCommandAtLine(9)).to.eql({
        type: "CommandExpression",
        name: "install",
        args: [{ type: "Bareword", value: "vault:new", loc: at(9, 16, 25) }],
        opts: [],
        loc: at(9, 8, 25),
      });
    });

    it("should return nothing when given a line higher than the maximum script line", () => {
      expect(ast.getCommandAtLine(30)).to.be.undefined;
    });

    it("should return nothing when given an empty line", () => {
      expect(ast.getCommandAtLine(4)).to.be.undefined;
    });

    it("should return nothing when given a line without a command", () => {
      expect(ast.getCommandAtLine(10)).to.be.undefined;
    });
  });

  describe("when fetching commands until a specific line", () => {
    it("should fetch them correctly", () => {
      expect(ast.getCommandsUntilLine(12)).to.eql([
        {
          type: "CommandExpression",
          name: "load",
          args: [{ type: "Bareword", value: "aragonos", loc: at(2, 9, 17) }],
          opts: [],
          loc: at(2, 4, 17),
        },
        {
          type: "CommandExpression",
          name: "load",
          args: [{ type: "Bareword", value: "giveth", loc: at(3, 9, 15) }],
          opts: [],
          loc: at(3, 4, 15),
        },
        {
          type: "CommandExpression",
          module: "aragonos",
          name: "connect",
          args: [
            {
              type: "AddressLiteral",
              value: "0x1fc7e8d8e4bbbef77a4d035aec189373b52125a8",
              loc: at(5, 21, 63),
            },
            {
              type: "BlockExpression",
              body: [
                {
                  type: "CommandExpression",
                  name: "set",
                  args: [
                    {
                      type: "VariableIdentifier",
                      value: "$dao1Variable",
                      loc: at(6, 10, 23),
                    },
                    { type: "Bareword", value: "agent", loc: at(6, 24, 29) },
                  ],
                  opts: [],
                  loc: at(6, 6, 29),
                },
                {
                  type: "CommandExpression",
                  name: "connect",
                  args: [
                    {
                      type: "AddressLiteral",
                      value: "0x8ccbeab14b5ac4a431fffc39f4bec4089020a155",
                      loc: at(7, 14, 56),
                    },
                    {
                      type: "BlockExpression",
                      body: [
                        {
                          type: "CommandExpression",
                          name: "set",
                          args: [
                            {
                              type: "VariableIdentifier",
                              value: "$dao2Variable",
                              loc: at(8, 12, 25),
                            },
                            {
                              type: "Bareword",
                              value: "vault",
                              loc: at(8, 26, 31),
                            },
                          ],
                          opts: [],
                          loc: at(8, 8, 31),
                        },
                        {
                          type: "CommandExpression",
                          name: "install",
                          args: [
                            {
                              type: "Bareword",
                              value: "vault:new",
                              loc: at(9, 16, 25),
                            },
                          ],
                          opts: [],
                          loc: at(9, 8, 25),
                        },
                      ],
                      loc: at(7, 57, 7, 10),
                    },
                  ],
                  opts: [],
                  loc: at(7, 6, 7, 10),
                },
              ],
              loc: at(5, 64, 5, 11),
            },
          ],
          opts: [],
          loc: at(5, 4, 5, 11),
        },
      ]);
    });
    describe("when given a set of global scope command names", () => {
      it("should fetch them correctly", () => {
        expect(ast.getCommandsUntilLine(9, ["load", "set"])).to.eql([
          {
            type: "CommandExpression",
            name: "load",
            args: [{ type: "Bareword", value: "aragonos", loc: at(2, 9, 17) }],
            opts: [],
            loc: at(2, 4, 17),
          },
          {
            type: "CommandExpression",
            name: "load",
            args: [{ type: "Bareword", value: "giveth", loc: at(3, 9, 15) }],
            opts: [],
            loc: at(3, 4, 15),
          },
          {
            type: "CommandExpression",
            module: "aragonos",
            name: "connect",
            args: [
              {
                type: "AddressLiteral",
                value: "0x1fc7e8d8e4bbbef77a4d035aec189373b52125a8",
                loc: at(5, 21, 63),
              },
              {
                type: "BlockExpression",
                body: [
                  {
                    type: "CommandExpression",
                    name: "set",
                    args: [
                      {
                        type: "VariableIdentifier",
                        value: "$dao1Variable",
                        loc: at(6, 10, 23),
                      },
                      { type: "Bareword", value: "agent", loc: at(6, 24, 29) },
                    ],
                    opts: [],
                    loc: at(6, 6, 29),
                  },
                  {
                    type: "CommandExpression",
                    name: "connect",
                    args: [
                      {
                        type: "AddressLiteral",
                        value: "0x8ccbeab14b5ac4a431fffc39f4bec4089020a155",
                        loc: at(7, 14, 56),
                      },
                      {
                        type: "BlockExpression",
                        body: [
                          {
                            type: "CommandExpression",
                            name: "set",
                            args: [
                              {
                                type: "VariableIdentifier",
                                value: "$dao2Variable",
                                loc: at(8, 12, 25),
                              },
                              {
                                type: "Bareword",
                                value: "vault",
                                loc: at(8, 26, 31),
                              },
                            ],
                            opts: [],
                            loc: at(8, 8, 31),
                          },
                          {
                            type: "CommandExpression",
                            name: "install",
                            args: [
                              {
                                type: "Bareword",
                                value: "vault:new",
                                loc: at(9, 16, 25),
                              },
                            ],
                            opts: [],
                            loc: at(9, 8, 25),
                          },
                        ],
                        loc: at(7, 57, 7, 10),
                      },
                    ],
                    opts: [],
                    loc: at(7, 6, 7, 10),
                  },
                ],
                loc: at(5, 64, 5, 11),
              },
            ],
            opts: [],
            loc: at(5, 4, 5, 11),
          },
          {
            type: "CommandExpression",
            name: "set",
            args: [
              {
                type: "VariableIdentifier",
                value: "$dao1Variable",
                loc: at(6, 10, 23),
              },
              { type: "Bareword", value: "agent", loc: at(6, 24, 29) },
            ],
            opts: [],
            loc: at(6, 6, 29),
          },
          {
            type: "CommandExpression",
            name: "connect",
            args: [
              {
                type: "AddressLiteral",
                value: "0x8ccbeab14b5ac4a431fffc39f4bec4089020a155",
                loc: at(7, 14, 56),
              },
              {
                type: "BlockExpression",
                body: [
                  {
                    type: "CommandExpression",
                    name: "set",
                    args: [
                      {
                        type: "VariableIdentifier",
                        value: "$dao2Variable",
                        loc: at(8, 12, 25),
                      },
                      { type: "Bareword", value: "vault", loc: at(8, 26, 31) },
                    ],
                    opts: [],
                    loc: at(8, 8, 31),
                  },
                  {
                    type: "CommandExpression",
                    name: "install",
                    args: [
                      {
                        type: "Bareword",
                        value: "vault:new",
                        loc: at(9, 16, 25),
                      },
                    ],
                    opts: [],
                    loc: at(9, 8, 25),
                  },
                ],
                loc: at(7, 57, 7, 10),
              },
            ],
            opts: [],
            loc: at(7, 6, 7, 10),
          },
          {
            type: "CommandExpression",
            name: "set",
            args: [
              {
                type: "VariableIdentifier",
                value: "$dao2Variable",
                loc: at(8, 12, 25),
              },
              { type: "Bareword", value: "vault", loc: at(8, 26, 31) },
            ],
            opts: [],
            loc: at(8, 8, 31),
          },
          {
            type: "CommandExpression",
            name: "install",
            args: [
              { type: "Bareword", value: "vault:new", loc: at(9, 16, 25) },
            ],
            opts: [],
            loc: at(9, 8, 25),
          },
        ]);
      });

      it("should fetch them correctly when giving a line higher than the maximum script line", () => {
        expect(ast.getCommandsUntilLine(200, ["load", "set"])).to.eql([
          {
            type: "CommandExpression",
            name: "load",
            args: [{ type: "Bareword", value: "aragonos", loc: at(2, 9, 17) }],
            opts: [],
            loc: at(2, 4, 17),
          },
          {
            type: "CommandExpression",
            name: "load",
            args: [{ type: "Bareword", value: "giveth", loc: at(3, 9, 15) }],
            opts: [],
            loc: at(3, 4, 15),
          },
          {
            type: "CommandExpression",
            module: "aragonos",
            name: "connect",
            args: [
              {
                type: "AddressLiteral",
                value: "0x1fc7e8d8e4bbbef77a4d035aec189373b52125a8",
                loc: at(5, 21, 63),
              },
              {
                type: "BlockExpression",
                body: [
                  {
                    type: "CommandExpression",
                    name: "set",
                    args: [
                      {
                        type: "VariableIdentifier",
                        value: "$dao1Variable",
                        loc: at(6, 10, 23),
                      },
                      { type: "Bareword", value: "agent", loc: at(6, 24, 29) },
                    ],
                    opts: [],
                    loc: at(6, 6, 29),
                  },
                  {
                    type: "CommandExpression",
                    name: "connect",
                    args: [
                      {
                        type: "AddressLiteral",
                        value: "0x8ccbeab14b5ac4a431fffc39f4bec4089020a155",
                        loc: at(7, 14, 56),
                      },
                      {
                        type: "BlockExpression",
                        body: [
                          {
                            type: "CommandExpression",
                            name: "set",
                            args: [
                              {
                                type: "VariableIdentifier",
                                value: "$dao2Variable",
                                loc: at(8, 12, 25),
                              },
                              {
                                type: "Bareword",
                                value: "vault",
                                loc: at(8, 26, 31),
                              },
                            ],
                            opts: [],
                            loc: at(8, 8, 31),
                          },
                          {
                            type: "CommandExpression",
                            name: "install",
                            args: [
                              {
                                type: "Bareword",
                                value: "vault:new",
                                loc: at(9, 16, 25),
                              },
                            ],
                            opts: [],
                            loc: at(9, 8, 25),
                          },
                        ],
                        loc: at(7, 57, 7, 10),
                      },
                    ],
                    opts: [],
                    loc: at(7, 6, 7, 10),
                  },
                ],
                loc: at(5, 64, 5, 11),
              },
            ],
            opts: [],
            loc: at(5, 4, 5, 11),
          },
          {
            type: "CommandExpression",
            name: "set",
            args: [
              {
                type: "VariableIdentifier",
                value: "$dao1Variable",
                loc: at(6, 10, 23),
              },
              { type: "Bareword", value: "agent", loc: at(6, 24, 29) },
            ],
            opts: [],
            loc: at(6, 6, 29),
          },
          {
            type: "CommandExpression",
            name: "set",
            args: [
              {
                type: "VariableIdentifier",
                value: "$dao2Variable",
                loc: at(8, 12, 25),
              },
              { type: "Bareword", value: "vault", loc: at(8, 26, 31) },
            ],
            opts: [],
            loc: at(8, 8, 31),
          },
          {
            type: "CommandExpression",
            module: "aragonos",
            name: "connect",
            args: [
              {
                type: "ArrayExpression",
                elements: [
                  { type: "Bareword", value: "object", loc: at(13, 22, 28) },
                  { type: "Bareword", value: "Object", loc: at(13, 29, 35) },
                ],
                loc: at(13, 21, 36),
              },
              {
                type: "BlockExpression",
                body: [
                  {
                    type: "CommandExpression",
                    name: "revoke",
                    args: [
                      {
                        type: "Bareword",
                        value: "voting",
                        loc: at(14, 13, 19),
                      },
                      {
                        type: "Bareword",
                        value: "token-manager",
                        loc: at(14, 20, 33),
                      },
                      {
                        type: "Bareword",
                        value: "MINT_ROLE",
                        loc: at(14, 34, 43),
                      },
                    ],
                    opts: [],
                    loc: at(14, 6, 43),
                  },
                ],
                loc: at(13, 37, 5, 15),
              },
            ],
            opts: [],
            loc: at(13, 4, 5, 15),
          },
          {
            type: "CommandExpression",
            name: "set",
            args: [
              {
                type: "VariableIdentifier",
                value: "$globalScopeVariable",
                loc: at(17, 8, 28),
              },
              { type: "StringLiteral", value: "test", loc: at(17, 29, 35) },
            ],
            opts: [],
            loc: at(17, 4, 35),
          },
        ]);
      });
    });
  });
});
