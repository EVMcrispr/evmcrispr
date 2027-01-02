import { describe, expect, it } from "bun:test";
import {
  assertionBrackets,
  assertionForm,
  type Node,
  NodeType,
} from "../../src";

const bare = (value: string) => ({ type: NodeType.Bareword, value }) as Node;
const text = (value: string) =>
  ({ type: NodeType.StringLiteral, value }) as Node;
const variable = (value: string) =>
  ({ type: NodeType.VariableIdentifier, value }) as Node;
const list = (...elements: Node[]) =>
  ({ type: NodeType.ArrayExpression, elements }) as unknown as Node;

/** A word in single quotes is one with quotes. */
const words = (source: string) =>
  source
    .split(" ")
    .filter(Boolean)
    .map((w) =>
      w.startsWith("'")
        ? text(w.slice(1, -1))
        : w.startsWith("$")
          ? variable(w)
          : bare(w),
    );
const show = (node: Node) =>
  node.type === NodeType.Bareword
    ? `${(node as { value?: string }).value}`
    : `<${(node as { value?: string }).value}>`;
const read = (source: string) => {
  const form = assertionForm(words(source));
  return "tokens" in form
    ? form.tokens.map(show).join(" ")
    : `${show(form.left)} | ${form.operator} | ${show(form.right)}`;
};

describe("the condition in the brackets of an assert", () => {
  it.each([
    ["$a == $b", "<$a> | == | <$b>"],
    ["$a '>=' $b", "<$a> | >= | <$b>"],
    ["== == '=='", "<==> | == | <==>"],
    ["not == 'not'", "<not> | == | <not>"],
    ["and != or", "<and> | != | <or>"],
    ["$a ~= $b", "<$a> | ~= | <$b>"],
    ["not == == '=='", "not <==> == <==>"],
    ["not $a", "not <$a>"],
    ["not not $a", "not not <$a>"],
    ["$a > 1 'and' not $b", "<$a> > 1 and not <$b>"],
    ["$a", "<$a>"],
  ])("reads [%s] by the place of each word", (source, expected) => {
    expect(read(source)).toBe(expected);
  });

  it("leaves a list as it is, whatever it holds", () => {
    const symbols = list(...words("< > ="));
    const form = assertionForm([symbols, bare("=="), symbols]);
    expect(form).toEqual({ left: symbols, operator: "==", right: symbols });
  });

  it.each([
    ["", "the brackets are empty"],
    ["$a $b", "hold a condition"],
    ["$a ==", "hold a condition"],
    ["$a + 1 == $b", '"+" is arithmetic'],
    ["$a>1", "$a>1 reads as one name"],
    ["$a>1 and $b", "$a>1 reads as one name"],
    ["$a ~= 1 and $b", "~= goes alone"],
  ])("refuses [%s]", (source, error) => {
    expect(() => assertionForm(words(source))).toThrow(error);
  });

  it("tells the brackets from the side of a comparison", () => {
    const items = words("1 2");
    expect(assertionBrackets(list(...items))).toEqual(items);
    expect(assertionBrackets(list(...items), "a message")).toEqual(items);
    expect(assertionBrackets(list(...items), "==")).toBeUndefined();
    expect(assertionBrackets(variable("$a"))).toBeUndefined();
    expect(assertionBrackets(undefined)).toBeUndefined();
  });
});
