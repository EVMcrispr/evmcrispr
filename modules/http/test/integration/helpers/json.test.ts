import "../../setup";
import { Num } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { helpers } from "../../../src/_generated";

const sampleJson =
  '{"name":"Alice","age":30,"tags":["a","b"],"nested":{"x":1}}';
const tokensJson =
  '{"tokens":[{"symbol":"DAI","address":"0x1"},{"symbol":"USDC","address":"0x2"},{"symbol":"WETH","address":"0x3"}]}';

describeHelper(
  "@json",
  {
    describeName: "Http > helpers > @json(data path)",
    module: "http [@json]",
    preamble: `set $data '${sampleJson}'`,
    docCases: [
      {
        description: "Parse JSON and extract a field",
        code: `load http [@json]\nset $data '{"name":"Alice","age":30}'\nset $name @json($data "name")\nprint $name`,
        preamble: "",
      },
      {
        description: "Nested path",
        code: `set $data '{"user":{"name":"Alice"}}'\nset $name @json($data "user.name")\nprint $name`,
        preamble: "load http [@json]",
      },
      {
        description: "Array access",
        code: `set $data '{"items":[10,20,30]}'\nset $second @json($data "items[1]")\nprint $second`,
        preamble: "load http [@json]",
      },
    ],
    cases: [
      {
        name: "should extract a string value",
        input: `@json($data "name")`,
        expected: "Alice",
      },
      {
        name: "should extract a number value",
        input: `@json($data "age")`,
        validate: (result) => expect(result).to.be.instanceOf(Num),
      },
      {
        name: "reads every digit written by json.format",
        input: `@json(@http:json.format("{amount: number}" [1234567890123456789012]) "amount")`,
        validate: (result) =>
          expect(result.eq(Num(1234567890123456789012n))).to.be.true,
      },
      {
        name: "retains decimal and exponent values through wildcards",
        input: `@json('[{"v":1.0000000000000000001},{"v":-1.23e-8},{"v":9E+22}]' "[*].v")`,
        validate: (result) => {
          expect(result[0].eq(Num("1.0000000000000000001"))).to.be.true;
          expect(result[1].eq(Num("-0.0000000123"))).to.be.true;
          expect(result[2].eq(Num(9n * 10n ** 22n))).to.be.true;
        },
      },
      {
        name: "preserves numbers in extracted objects without changing strings or keys",
        input: `@json('{"a":55,"row":{"v":[9007199254740993,"100","2e7"],"123":4}}' "row")`,
        expected: '{"123":4,"v":[9007199254740993,"100","2e7"]}',
      },
      {
        name: "keeps array lengths independent of the numbers in the array",
        input: `@json('[42,130,9,99]' "length")`,
        validate: (result) => expect(result.eq(Num(4n))).to.be.true,
      },
      {
        name: "should navigate nested objects",
        input: `@json($data "nested.x")`,
        validate: (result) => expect(result).to.be.instanceOf(Num),
      },
      {
        name: "should access array elements by index",
        input: `@json($data "tags[0]")`,
        expected: "a",
      },
      {
        name: "should access array elements with negative index",
        input: `@json($data "tags[-1]")`,
        expected: "b",
      },
      {
        name: "should return an array",
        input: `@json($data "tags")`,
        validate: (result) => {
          expect(result).to.be.an("array").with.lengthOf(2);
          expect(result[0]).to.equal("a");
          expect(result[1]).to.equal("b");
        },
      },
      {
        name: "should stringify an object value",
        input: `@json($data "nested")`,
        expected: '{"x":1}',
      },
      {
        name: "accepts a root array marker with chained and negative indices",
        input: `@json('[[{"name":"first"},{"name":"last"}]]' "$[0][-1].name")`,
        expected: "last",
      },
      {
        name: "accepts the root marker on its own",
        input: `@json('{"amount":1234567890123456789}' "$")`,
        expected: '{"amount":1234567890123456789}',
      },
      {
        name: "should handle leading bracket path",
        input: `@json('[10,20,30]' "[1]")`,
        validate: (result) => expect(result.eq(Num(20n))).to.be.true,
      },
      {
        name: "should handle boolean values",
        input: `@json('{"ok":true}' "ok")`,
        expected: true,
      },
      {
        name: "should handle null values",
        input: `@json('{"v":null}' "v")`,
        expected: "null",
      },
      {
        name: "should extract all values with [*]",
        input: `@json('${tokensJson}' "tokens[*].address")`,
        validate: (result) => {
          expect(result).to.be.an("array").with.lengthOf(3);
          expect(result[0]).to.equal("0x1");
          expect(result[1]).to.equal("0x2");
          expect(result[2]).to.equal("0x3");
        },
      },
      {
        name: "should extract all values with bare *",
        input: `@json('${tokensJson}' "tokens.*.symbol")`,
        validate: (result) => {
          expect(result).to.deep.equal(["DAI", "USDC", "WETH"]);
        },
      },
      {
        name: "should work with wildcard on a plain array",
        input: `@json('[[1,2],[3,4],[5,6]]' "[*][0]")`,
        validate: (result) => {
          expect(result).to.be.an("array").with.lengthOf(3);
          expect(result[0].eq(Num(1n))).to.be.true;
          expect(result[1].eq(Num(3n))).to.be.true;
          expect(result[2].eq(Num(5n))).to.be.true;
        },
      },
    ],
    errorCases: [
      {
        name: "rejects a missing wildcard field instead of returning null",
        input: `@json('[{"v":2},{}]' "[*].v")`,
        error: "undefined",
      },
      {
        name: "refuses an empty array index instead of choosing the first item",
        input: `@json('[2,8]' "[]")`,
        error: "invalid index",
      },
      {
        name: "rejects an excessive exponent",
        input: `@json('{"v":1e-999999999}' "v")`,
        error: "exponent",
      },
      {
        name: "should fail when wildcard is used on a non-array",
        input: `@json($data "name[*]")`,
        error: "wildcard",
      },
      {
        name: "should fail on invalid JSON",
        input: `@json("not json" "x")`,
        error: "invalid JSON",
      },
      {
        name: "should fail when path resolves to undefined",
        input: `@json($data "missing")`,
        error: "undefined",
      },
      {
        name: "should fail on unclosed bracket",
        input: `@json($data "tags[0")`,
        error: "unclosed bracket",
      },
    ],
    sampleArgs: [`'{"a":1}'`, `"a"`],
  },
  helpers.json.argDefs,
);

describeHelper(
  "@json.format",
  {
    describeName: "Http > helpers > @json.format(template values)",
    module: "http [@json.format]",
    docCases: [
      {
        description: "Build a JSON object from values",
        code: `load http [@json.format]\nset $body @json.format("{name, age}" ["Alice" 30])\nprint $body`,
        preamble: "",
      },
    ],
    cases: [
      {
        name: "should format a flat object",
        input: `@json.format("{name, age}" ["Alice" 30])`,
        expected: '{"name":"Alice","age":"30"}',
      },
      {
        name: "should write every digit of an amount",
        input: `@json.format("{amount, parts}" [1234567890123456789012 [1 [1234567890123456789]]])`,
        expected:
          '{"amount":"1234567890123456789012","parts":["1",["1234567890123456789"]]}',
      },
      {
        name: "writes quoted decimals more precise than the display format",
        input: `@json.format("{values}" [[@num(1 / 10 ^ 21) -1.0000000000000000001]])`,
        expected:
          '{"values":["0.000000000000000000001","-1.0000000000000000001"]}',
      },
      {
        name: "should format a nested object",
        input: `@json.format("{name, job: {title, company}}" ["Alice" ["Engineer" "Acme"]])`,
        expected:
          '{"name":"Alice","job":{"title":"Engineer","company":"Acme"}}',
      },
      {
        name: "should format deeply nested objects",
        input: `@json.format("{a: {b: {c}}}" [[["val"]]])`,
        expected: '{"a":{"b":{"c":"val"}}}',
      },
      {
        name: "should handle boolean string values as JSON booleans",
        input: `@json.format("{active}" [true])`,
        expected: '{"active":true}',
      },
      {
        name: "should write a plain number where the template asks for one",
        input: `@json.format("{name, age: number, amount}" ["Alice" 30 1000e18])`,
        expected: '{"name":"Alice","age":30,"amount":"1000000000000000000000"}',
      },
      {
        name: "should write plain numbers inside nested objects and arrays",
        input: `@json.format("{a: {ids:number , b}, c: number}" [[[1 [2 3]] 4] -5])`,
        expected: '{"a":{"ids":[1,[2,3]],"b":"4"},"c":-5}',
      },
      {
        name: "should keep every digit and decimal of a plain number",
        input: `@json.format("{a: number, b: number, c: number}" [1234567890123456789012 -1.5 @num(1 / 2 ^ 20)])`,
        expected:
          '{"a":1234567890123456789012,"b":-1.5,"c":0.00000095367431640625}',
      },
      {
        name: "should escape keys and text",
        input: `@json.format("{a}" ['say "hi"'])`,
        expected: '{"a":"say \\"hi\\""}',
      },
    ],
    errorCases: [
      {
        name: "refuses to truncate a repeating fraction inside a quoted array",
        input: `@json.format("{values}" [[@num(1 / 3)]])`,
        error: "decimals that never end",
      },
      {
        name: "does not silently overwrite a duplicate key",
        input: `@json.format("{amount, amount}" [1 2])`,
        error: "duplicate key",
      },
      {
        name: "does not discard a value inside a nested object",
        input: `@json.format("{a: {b}}" [[1 2]])`,
        error: "expected 1 value but got 2",
      },
      {
        name: "should fail when template is not wrapped in braces",
        input: `@json.format("name, age" ["a" "b"])`,
        error: "must be wrapped",
      },
      {
        name: "should fail when not enough values",
        input: `@json.format("{name, age}" ["only_one"])`,
        error: "expected 2 values but got 1",
      },
      {
        name: "should fail when nested value is not an array",
        input: `@json.format("{job: {title}}" ["not_array"])`,
        error: "must be an array",
      },
      {
        name: "should refuse text as a plain number",
        input: `@json.format("{age: number}" ["30"])`,
        error: "convert it with `@num(...)`",
      },
      {
        name: "should refuse a boolean as a plain number",
        input: `@json.format("{age: number}" [true])`,
        error: "must be a number, got true",
      },
      {
        name: "should refuse a plain number whose decimals never end",
        input: `@json.format("{part: number}" [@num(1 / 3)])`,
        error: "decimals that never end",
      },
      {
        name: "should refuse any other type in the template",
        input: `@json.format("{age: text}" [1])`,
        error: 'expected `number` or \'{\' after "age:", got "text"',
      },
    ],
    sampleArgs: [`"{name}"`, `["a"]`],
  },
  helpers["json.format"].argDefs,
);
