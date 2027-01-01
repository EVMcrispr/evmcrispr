import "../../setup";
import { Num } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { helpers } from "../../../src/_generated";

describeHelper(
  "@at",
  {
    module: "lang [@at]",
    cases: [
      {
        name: "should return element at index in array",
        input: `@at([10 20 30] 1)`,
        validate(result) {
          expect(result).to.be.instanceOf(Num);
          expect(result.eq(Num(20n))).to.be.true;
        },
      },
      {
        name: "should return first element at index 0",
        input: `@at(["a" "b" "c"] 0)`,
        expected: "a",
      },
      {
        name: "should support negative indices in array",
        input: `@at([10 20 30] -1)`,
        validate(result) {
          expect(result.eq(Num(30n))).to.be.true;
        },
      },
    ],
    docCases: [
      {
        description: "Access first element",
        code: `load lang [@at]\nset $arr [10 20 30]\nset $first @at($arr 0)`,
        preamble: "",
      },
      {
        description: "Access last element (negative index)",
        code: `load lang [@at]\nset $arr [10 20 30]\nset $last @at($arr -1)`,
        preamble: "",
      },
    ],
    errorCases: [
      {
        name: "rejects fractional indexes",
        input: `@at([1 2] 0.5)`,
        error: "takes a whole number",
      },
      {
        name: "rejects indexes outside int256",
        input: `@at([1 2] ${1n << 255n})`,
        error: "int256",
      },
      {
        name: "should fail on out-of-bounds index",
        input: `@at([1 2] 5)`,
        error: "out of bounds",
      },
      {
        name: "should fail on negative out-of-bounds",
        input: `@at([1] -3)`,
        error: "out of bounds",
      },
    ],
    sampleArgs: [`[1]`, `0`],
  },
  helpers.at.argDefs,
);
