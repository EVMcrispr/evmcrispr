import "../../setup";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { concat, type Hex, keccak256, stringToHex, toHex } from "viem";
import { helpers } from "../../../src/_generated";

const EOA = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";

describeHelper(
  "@contracts:slot.erc7201",
  {
    module: "contracts",
    cases: [
      {
        // Reference value from the ERC-7201 specification.
        name: "should derive the spec example namespace",
        input: `@contracts:slot.erc7201("example.main")`,
        expected:
          "0x183a6125c38840424c4a85fa12bab2ab606c4b6d0e7cc73c0c06ba5300eab500",
      },
      {
        name: "should derive the OpenZeppelin Ownable namespace",
        input: `@contracts:slot.erc7201("openzeppelin.storage.Ownable")`,
        expected:
          "0x9016d09d72d40fdae2fd8ceac6b6234c7706214fd39c1cd1e609a0528c199300",
      },
    ],
    docCases: [
      {
        description: "Root slot of an ERC-7201 namespaced layout",
        code: `set $slot @contracts:slot.erc7201("openzeppelin.storage.Ownable")`,
      },
    ],
    sampleArgs: [`"example.main"`],
  },
  helpers["slot.erc7201"].argDefs,
);

/** The slot of a key, already encoded, in a mapping at slot 7. */
const slotOf = (key: Hex) => keccak256(concat([key, toHex(7, { size: 32 })]));

describeHelper(
  "@contracts:slot.mapping",
  {
    module: "contracts",
    cases: [
      {
        name: "should derive the slot for an address key",
        input: `@contracts:slot.mapping(3 ${EOA})`,
        expected:
          "0xd518f8ff6eaa7abb14a6db0c1202556d423ef0cd690ffdfe4285020916d2e502",
      },
      {
        name: "should derive the slot for an integer key",
        input: "@contracts:slot.mapping(0 42)",
        expected:
          "0x64d962e4eec2a0d2e4053fc69d3b480f61c5923c09e4bad52cdeec343ff95073",
      },
      {
        name: "should accept a bytes32 base slot",
        input: `@contracts:slot.mapping(0x0000000000000000000000000000000000000000000000000000000000000000 42)`,
        expected:
          "0x64d962e4eec2a0d2e4053fc69d3b480f61c5923c09e4bad52cdeec343ff95073",
      },
      {
        name: "should take short hex for a number",
        input: "@contracts:slot.mapping(7 0x1234)",
        expected: slotOf(toHex(0x1234, { size: 32 })),
      },
    ],
    docCases: [
      {
        description: "Slot of balanceOf[account] for a mapping at slot 3",
        code: `set $slot @contracts:slot.mapping(3 0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6)`,
      },
    ],
    errorCases: [
      {
        name: "should reject a non-integer key",
        input: "@contracts:slot.mapping(0 1.5)",
        error: "key must be an integer",
      },
      {
        name: "should reject a key of more than 256 bits",
        input: "@contracts:slot.mapping(0 @num(2 ^ 256))",
        error: "does not fit uint256",
      },
      {
        name: "should send a string key to slot.mapping.string",
        input: `@contracts:slot.mapping(1 "hello")`,
        error: "the key is a string: use @contracts:slot.mapping.string",
      },
    ],
    sampleArgs: ["0", "42"],
  },
  helpers["slot.mapping"].argDefs,
);

describeHelper(
  "@contracts:slot.mapping.string",
  {
    module: "contracts",
    cases: [
      {
        name: "should derive the slot for a string key",
        input: `@contracts:slot.mapping.string(7 "hello")`,
        expected: slotOf(stringToHex("hello")),
      },
      {
        name: "should hash the characters of a key that reads as hex",
        input: `@contracts:slot.mapping.string(7 "0x1234")`,
        expected: slotOf(stringToHex("0x1234")),
      },
    ],
    docCases: [
      {
        description:
          "Slot of records[name] for a mapping(string => ...) at slot 7",
        code: `set $slot @contracts:slot.mapping.string(7 "alice")`,
      },
    ],
    sampleArgs: ["0", '"hello"'],
  },
  helpers["slot.mapping.string"].argDefs,
);

describeHelper(
  "@contracts:slot.array",
  {
    module: "contracts",
    cases: [
      {
        name: "should derive the slot of the first element",
        input: "@contracts:slot.array(2 0)",
        expected:
          "0x405787fa12a823e0f2b7631cc41b3ba8828b3321ca811111fa75cd3aa3bb5ace",
      },
      {
        name: "should offset by the element index",
        input: "@contracts:slot.array(2 5)",
        expected:
          "0x405787fa12a823e0f2b7631cc41b3ba8828b3321ca811111fa75cd3aa3bb5ad3",
      },
    ],
    docCases: [
      {
        description: "Slot of the first element of a dynamic array at slot 2",
        code: `set $slot @contracts:slot.array(2 0)`,
      },
    ],
    errorCases: [
      {
        name: "should reject a negative index",
        input: "@contracts:slot.array(2 @num(0 - 5))",
        error: "non-negative integer",
      },
      {
        name: "should reject an index of more than 256 bits",
        input: "@contracts:slot.array(2 @num(2 ^ 256))",
        error: "does not fit uint256",
      },
      {
        name: "should reject a fractional index",
        input: "@contracts:slot.array(2 1.5)",
        error: "takes a whole number",
      },
    ],
    sampleArgs: ["2", "0"],
  },
  helpers["slot.array"].argDefs,
);
