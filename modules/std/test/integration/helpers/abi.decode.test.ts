import "../../setup";
import { expect } from "@evmcrispr/test-utils";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { helpers } from "../../../src/_generated";

describeHelper(
  "@abi.decode",
  {
    cases: [
      {
        name: "should decode a single uint256",
        input:
          "@abi.decode(uint256 0x0000000000000000000000000000000000000000000000000000000000000064)",
        validate: (result) => {
          expect(result).to.be.an("array");
          expect(result).to.have.lengthOf(1);
          expect(result[0]).to.equal(100n);
        },
      },
      {
        name: "should decode uint256 and address",
        input:
          '@abi.decode("uint256,address" 0x000000000000000000000000000000000000000000000000000000000000002a00000000000000000000000044fa8e6f47987339850636f88629646662444217)',
        validate: (result) => {
          expect(result).to.be.an("array");
          expect(result).to.have.lengthOf(2);
          expect(result[0]).to.equal(42n);
          expect(result[1].toLowerCase()).to.equal(
            "0x44fa8e6f47987339850636f88629646662444217",
          );
        },
      },
      {
        name: "should allow data after the last value, and negative numbers",
        input:
          '@abi.decode("int8" 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff0000000000000000000000000000000000000000000000000000000000000009)',
        validate: (result) => {
          expect(result.map(Number)).to.deep.equal([-1]);
        },
      },
    ],
    docCases: [
      {
        description: "Decode a single uint256",
        code: `set $values @abi.decode("uint256" 0x0000000000000000000000000000000000000000000000000000000000000064)\nprint $values`,
      },
      {
        description: "Decode multiple types",
        code: `set $values @abi.decode("uint256,address" 0x000000000000000000000000000000000000000000000000000000000000002a00000000000000000000000044fa8e6f47987339850636f88629646662444217)\nprint $values`,
      },
    ],
    errorCases: [
      {
        name: "should fail with an invalid type list",
        input: "@abi.decode(notAType 0x00)",
        error: "invalid type list",
      },
      {
        name: "should refuse an address with bytes before it",
        input:
          '@abi.decode("address" 0x0101010101010101010101010101010101010101010101010101010101010101)',
        error: "is not of type address",
      },
      {
        name: "should refuse a number its type does not hold",
        input:
          '@abi.decode("uint8" 0x000000000000000000000000000000000000000000000000000000000000012c)',
        error: "is not of type uint8",
      },
      {
        name: "should refuse a signed number its type does not hold",
        input:
          '@abi.decode("int8" 0x0000000000000000000000000000000000000000000000000000000000000080)',
        error: "is not of type int8",
      },
      {
        name: "should refuse a boolean that is neither",
        input:
          '@abi.decode("bool" 0x0000000000000000000000000000000000000000000000000000000000000002)',
        error: "failed to decode",
      },
      {
        name: "should refuse a string that is not text",
        input:
          '@abi.decode("string" 0x00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000001ff00000000000000000000000000000000000000000000000000000000000000)',
        error: "the bytes of a string are not text",
      },
      {
        name: "should refuse a wrong item in a list of tuples",
        input:
          '@abi.decode("(uint8,bytes)[]" 0x000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000000)',
        error: "is not of type uint8",
      },
      {
        name: "should refuse data that ends too early",
        input:
          '@abi.decode("address,string[],bool" 0x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000)',
        error: "failed to decode",
      },
    ],
    sampleArgs: [
      '"uint256"',
      "0x0000000000000000000000000000000000000000000000000000000000000001",
      "[$]",
    ],
  },
  helpers["abi.decode"].argDefs,
);
