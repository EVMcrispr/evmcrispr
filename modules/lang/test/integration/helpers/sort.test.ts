import "../../setup";
import { Num } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { helpers } from "../../../src/_generated";

describeHelper(
  "@sort",
  {
    module: "lang [@map @sort @str.split]",
    preamble: `
def @cmpAsc "$a: number $b: number -> number" @num($a - $b)
def @cmpDesc "$a: number $b: number -> number" @num($b - $a)
def @tiny "$a: number $b: number -> number" @num(($a - $b) / 1e400)
def @less "$a: number $b: number -> bool" @bool($a < $b)
`,
    cases: [
      {
        name: "keeps ties in their original order when sorting descending",
        input: `@sort([1 "1" 2] desc)`,
        validate(result) {
          expect(result.map(String)).to.deep.equal(["2", "1", "1"]);
          expect(result[1]).to.be.instanceOf(Num);
          expect(result[2]).not.to.be.instanceOf(Num);
        },
      },
      {
        name: "uses the sign of a comparator too small to represent as a double",
        input: `@sort([3 1 2] @tiny)`,
        validate(result) {
          expect(result.map(String)).to.deep.equal(["1", "2", "3"]);
        },
      },
      {
        name: "should order numbers written as text once converted",
        input: `@sort(@map(@str.split("10,1.9,1.2" ",") @num))`,
        validate(result) {
          expect(result.map(String)).to.deep.equal(["1.2", "1.9", "10"]);
        },
      },
      {
        name: "should sort numbers ascending with a comparator",
        input: `@sort([3 1 2] @cmpAsc)`,
        validate(result) {
          expect(result).to.be.an("array").with.lengthOf(3);
          expect(result[0]).to.be.instanceOf(Num);
          expect(result.map((n: Num) => n.toNumber())).to.deep.equal([1, 2, 3]);
        },
      },
      {
        name: "should sort numbers descending with a reversed comparator",
        input: `@sort([3 1 2] @cmpDesc)`,
        validate(result) {
          expect(result.map((n: Num) => n.toNumber())).to.deep.equal([3, 2, 1]);
        },
      },
      {
        name: "should compare each pair with its own values in a longer list",
        input: `@sort([5 3 8 1 9 2 7] @cmpAsc)`,
        validate(result) {
          expect(result.map((n: Num) => n.toNumber())).to.deep.equal([
            1, 2, 3, 5, 7, 8, 9,
          ]);
        },
      },
      {
        name: "should return empty array for empty input",
        input: `@sort([] @cmpAsc)`,
        validate(result) {
          expect(result).to.be.an("array").with.lengthOf(0);
        },
      },
      {
        name: "should return single-element array unchanged",
        input: `@sort([42] @cmpAsc)`,
        validate(result) {
          expect(result).to.be.an("array").with.lengthOf(1);
        },
      },
    ],
    docCases: [
      {
        description: "Sort numbers written as text",
        code: `load lang [@map @sort @str.split]\nset $prices @sort(@map(@str.split("10,1.9,1.2" ",") @num))`,
        preamble: "",
      },
      {
        description: "Sort ascending",
        code: `load lang [@sort]\ndef @cmpAsc "$a: number $b: number -> number" @num($a - $b)\nset $nums [3 1 4 1 5]\nset $sorted @sort($nums @cmpAsc)`,
        preamble: "",
      },
    ],
    errorCases: [
      {
        name: "refuses a boolean comparator",
        input: `@sort([1 2] @less)`,
        error: "comparator must return a number",
      },
      {
        name: "should fail on an order that is neither a direction nor a helper",
        input: `@sort([1 2] "notAHelper")`,
        error: "must be `asc`, `desc`, or a comparator helper",
      },
    ],
    skipArgLengthCheck: true,
  },
  helpers.sort.argDefs,
);
